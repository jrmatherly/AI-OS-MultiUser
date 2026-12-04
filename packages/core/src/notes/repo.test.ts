import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { DecryptError } from "../crypto/aead.js";
import { type Tx, withUser } from "../db/tx.js";
import { sealVerifier } from "../keys/user-keys.js";
import type { Actor } from "../policy/actor.js";
import type { Target } from "../policy/policy.js";
import {
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
  withOwnerTx,
} from "../testing/index.js";
import {
  createNote,
  deleteNote,
  ForbiddenError,
  getNote,
  getRevision,
  InvalidPathError,
  LockedError,
  listNotes,
  listRevisions,
  NotConfiguredError,
  type NoteView,
  NotFoundError,
  PathTakenError,
  StaleRevisionError,
  TooLargeError,
  updateNote,
} from "./repo.js";

// Alice is an editor in team t1, bob a member in team t2.
const seedAuth = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values
     ('alice', 'alice@example.com'), ('bob', 'bob@example.com')`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-alice', 'o1', 'alice', 'editor'), ('m-bob', 'o1', 'bob', 'member')`,
  `insert into auth.team (id, "organizationId", name) values
     ('t1', 'o1', 'Team 1'), ('t2', 'o1', 'Team 2')`,
  `insert into auth."teamMember" (id, "teamId", "userId") values
     ('tm-alice', 't1', 'alice'), ('tm-bob', 't2', 'bob')`,
];

const alice: Actor = {
  userId: "alice",
  sessionId: "s-alice",
  orgRole: "editor",
  teamIds: ["t1"],
};
const bob: Actor = {
  userId: "bob",
  sessionId: "s-bob",
  orgRole: "member",
  teamIds: ["t2"],
};
const org: Target = { scope: "org" };
const t1: Target = { scope: "team", teamId: "t1" };

forEachEngine(
  "note repository",
  (ctx) => {
    const as = <T>(a: Actor, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, a.userId, fn);
    const create = (target: Target, path: string, body = "text") =>
      as(alice, (trx) =>
        createNote(trx, alice, target, { path, title: path, body }),
      );

    // Alice and bob have key rows whose verifiers their keys open.
    const aliceDek = randomBytes(32);
    const bobDek = randomBytes(32);
    const mine: Target = { scope: "personal", ownerId: "alice" };
    const personal = (
      path: string,
      body = "text",
      tags?: string[],
    ): Promise<NoteView> =>
      as(alice, (trx) =>
        createNote(
          trx,
          alice,
          mine,
          { path, title: `T ${path}`, body, tags },
          aliceDek,
        ),
      );

    beforeAll(async () => {
      for (const [userId, dek] of [
        ["alice", aliceDek],
        ["bob", bobDek],
      ] as const) {
        const { verifier, verifierNonce } = await sealVerifier(dek);
        await asOwner(
          ctx.db,
          sql`
            insert into app.user_keys (user_id, wrapped_dek, kdf_salt, kdf_params, verifier, verifier_nonce)
            values (${userId}, decode('00', 'hex'), decode('00', 'hex'), '{}', ${verifier}, ${verifierNonce})`,
        );
      }
    });

    it("create, read, update, list revisions", async () => {
      const created = await as(alice, (trx) =>
        createNote(trx, alice, t1, {
          path: "plans/q1.md",
          title: "Q1",
          body: "one",
        }),
      );
      expect(created).toMatchObject({
        scope: "team",
        teamId: "t1",
        path: "plans/q1.md",
        title: "Q1",
        tags: [],
        body: "one",
        revision: 1,
      });
      expect(await as(alice, (trx) => getNote(trx, alice, created.id))).toEqual(
        created,
      );

      const updated = await as(alice, (trx) =>
        updateNote(trx, alice, created.id, {
          baseRevision: 1,
          title: "Q1 plan",
          body: "two",
        }),
      );
      expect(updated).toMatchObject({
        revision: 2,
        title: "Q1 plan",
        path: "plans/q1.md",
        body: "two",
      });
      const revisions = await as(alice, (trx) =>
        listRevisions(trx, alice, created.id),
      );
      expect(revisions.map((r) => [r.revision, r.authorId])).toEqual([
        [1, "alice"],
        [2, "alice"],
      ]);
      expect(
        (await as(alice, (trx) => getRevision(trx, alice, created.id, 1))).body,
      ).toBe("one");

      const listed = await as(alice, (trx) => listNotes(trx, alice, t1));
      const entry = listed.find((n) => n.id === created.id);
      expect(entry).toMatchObject({ revision: 2, title: "Q1 plan" });
      expect(entry).not.toHaveProperty("body");
    });

    it("a revision records the actor's client", async () => {
      const n = await create(t1, "client.md", "1");
      const client = "https://client.test/metadata.json";
      await as(alice, (trx) =>
        updateNote(trx, { ...alice, client }, n.id, {
          baseRevision: 1,
          body: "2",
        }),
      );
      const revisions = await as(alice, (trx) =>
        listRevisions(trx, alice, n.id),
      );
      expect(revisions.map((r) => r.client)).toEqual([undefined, client]);
      const stored = await asOwner(
        ctx.db,
        sql<{ via_client: string | null }>`
          select via_client from app.note_revisions where note_id = ${n.id} order by revision`,
      );
      expect(stored.rows).toEqual([
        { via_client: null },
        { via_client: client },
      ]);
    });

    it("a personal revision keeps the client that wrote it", async () => {
      const n = await as(alice, (trx) =>
        createNote(
          trx,
          { ...alice, client: "assistant" },
          mine,
          { path: "personal-client.md", title: "t", body: "b" },
          aliceDek,
        ),
      );
      const revisions = await as(alice, (trx) =>
        listRevisions(trx, alice, n.id, aliceDek),
      );
      expect(revisions.map((r) => r.client)).toEqual(["assistant"]);
    });

    it("a revision without a client stores null", async () => {
      const n = await create(t1, "no-client.md");
      const stored = await asOwner(
        ctx.db,
        sql<{ via_client: string | null }>`
          select via_client from app.note_revisions where note_id = ${n.id}`,
      );
      expect(stored.rows).toEqual([{ via_client: null }]);
      const [revision] = await as(alice, (trx) =>
        listRevisions(trx, alice, n.id),
      );
      expect(revision).not.toHaveProperty("client");
    });

    it("via_client cannot be changed afterwards", async () => {
      const n = await as(alice, (trx) =>
        createNote(
          trx,
          { ...alice, client: "https://client.test/a.json" },
          t1,
          {
            path: "fixed-client.md",
            title: "t",
            body: "b",
          },
        ),
      );
      for (const value of [sql`'https://other.test/b.json'`, sql`null`]) {
        await expect(
          asOwner(
            ctx.db,
            sql`update app.note_revisions set via_client = ${value} where note_id = ${n.id}`,
          ),
        ).rejects.toThrow(/cannot change/);
      }
    });

    it("a stale save is refused and returns the current note", async () => {
      const n = await create(t1, "stale.md", "1");
      await as(alice, (trx) =>
        updateNote(trx, alice, n.id, { baseRevision: 1, body: "2" }),
      );
      const e = await as(alice, (trx) =>
        updateNote(trx, alice, n.id, { baseRevision: 1, body: "3" }),
      ).catch((err: unknown) => err);
      expect(e).toBeInstanceOf(StaleRevisionError);
      expect((e as StaleRevisionError).current).toMatchObject({
        revision: 2,
        body: "2",
      });
    });

    it("a body over 1 MiB is refused", async () => {
      await expect(
        create(t1, "big-1.md", "a".repeat(1_048_577)),
      ).rejects.toBeInstanceOf(TooLargeError);
      // Two UTF-8 bytes per character: the limit counts bytes, not characters.
      await expect(
        create(t1, "big-2.md", "é".repeat(524_289)),
      ).rejects.toBeInstanceOf(TooLargeError);
      const ok = await create(t1, "big-3.md", "a".repeat(1_048_576));
      const n = await create(t1, "small.md", "é");
      const sizes = await as(alice, async (trx) => [
        ...(await listRevisions(trx, alice, ok.id)),
        ...(await listRevisions(trx, alice, n.id)),
      ]);
      expect(sizes.map((r) => r.size)).toEqual([1_048_576, 2]);
    });

    it("a member cannot write an org note but can read it", async () => {
      const n = await create(org, "handbook.md");
      await expect(
        as(bob, (trx) =>
          updateNote(trx, bob, n.id, { baseRevision: 1, body: "x" }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        as(bob, (trx) =>
          createNote(trx, bob, org, { path: "bob.md", title: "B", body: "" }),
        ),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        as(bob, (trx) => getNote(trx, bob, n.id)),
      ).resolves.toMatchObject({ id: n.id, revision: 1 });
    });

    it.each(["../x.md", "/abs.md", "a//b.md", "note.txt", "a\\b.md"])(
      "path is refused: %s",
      async (path) => {
        await expect(create(t1, path)).rejects.toBeInstanceOf(InvalidPathError);
      },
    );

    it("a path over 1024 UTF-8 bytes or with a NUL is refused", async () => {
      for (const path of [
        `${"a".repeat(1022)}.md`,
        // 514 characters, 1025 bytes.
        `${"é".repeat(511)}.md`,
        "a\u0000b.md",
      ]) {
        await expect(create(t1, path)).rejects.toBeInstanceOf(InvalidPathError);
      }
      await expect(create(t1, `${"a".repeat(1021)}.md`)).resolves.toMatchObject(
        { revision: 1 },
      );
    });

    it("an error on notes_path other than a unique violation is not PathTakenError", async () => {
      const n = await create(t1, "raise.md");
      // A trigger raising 54000 on notes_path, as an oversized index row does. It is rolled back with the transaction.
      const raising = <T>(fn: (trx: Tx) => Promise<T>) =>
        withOwnerTx(ctx.db, async (trx) => {
          await sql`
            create function app.test_raise_on_notes() returns trigger language plpgsql as $$
            begin
              raise exception 'index row too big' using errcode = '54000', constraint = 'notes_path';
            end $$`.execute(trx);
          await sql`
            create trigger raise_on_notes before insert or update on app.notes
            for each row execute function app.test_raise_on_notes()`.execute(
            trx,
          );
          return fn(trx);
        });
      for (const call of [
        (trx: Tx) =>
          createNote(trx, alice, t1, { path: "new.md", title: "N", body: "" }),
        (trx: Tx) =>
          updateNote(trx, alice, n.id, {
            baseRevision: 1,
            path: "moved.md",
            body: "",
          }),
      ]) {
        const e = await raising<unknown>(call).catch((err: unknown) => err);
        expect(e).not.toBeInstanceOf(PathTakenError);
        expect(e).toMatchObject({ code: "54000", constraint: "notes_path" });
      }
    });

    it("parallel saves on one base give one success and the rest stale", async () => {
      const n = await create(t1, "race.md", "0");
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) =>
          as(alice, (trx) =>
            updateNote(trx, alice, n.id, { baseRevision: 1, body: `${i}` }),
          ),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const refused = results.flatMap((r) =>
        r.status === "rejected" ? [r.reason as unknown] : [],
      );
      expect(refused).toHaveLength(4);
      for (const e of refused) {
        expect(e).toBeInstanceOf(StaleRevisionError);
        expect((e as StaleRevisionError).current.revision).toBe(2);
      }
    });

    it("two org notes cannot share a path", async () => {
      await create(org, "café.md");
      // The decomposed spelling normalizes to the first note's path.
      const e = await create(org, "café.md").catch((err: unknown) => err);
      expect(e).toBeInstanceOf(PathTakenError);
      expect((e as Error).message).not.toMatch(/notes_path|duplicate|unique/i);
    });

    it("a deleted note is gone from list, read and revisions", async () => {
      const n = await create(t1, "gone.md");
      await as(alice, (trx) => deleteNote(trx, alice, n.id));
      const listed = await as(alice, (trx) => listNotes(trx, alice, t1));
      expect(listed.map((x) => x.id)).not.toContain(n.id);
      for (const call of [
        (trx: Tx) => getNote(trx, alice, n.id),
        (trx: Tx) => listRevisions(trx, alice, n.id),
        (trx: Tx) => getRevision(trx, alice, n.id, 1),
        (trx: Tx) =>
          updateNote(trx, alice, n.id, { baseRevision: 1, body: "" }),
        (trx: Tx) => deleteNote(trx, alice, n.id),
      ]) {
        await expect(as<unknown>(alice, call)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      }
      // Its revisions stay, and its path is free again.
      const kept = await asOwner(
        ctx.db,
        sql<{ n: number }>`
          select count(*)::int as n from app.note_revisions where note_id = ${n.id}`,
      );
      expect(kept.rows).toEqual([{ n: 1 }]);
      await expect(create(t1, "gone.md")).resolves.toMatchObject({
        revision: 1,
      });
    });

    describe("personal space", () => {
      const stored = async (id: string) =>
        (
          await asOwner(
            ctx.db,
            sql<{
              path: string | null;
              title: string | null;
              search: string | null;
              body: string | null;
              ciphertext: Uint8Array;
              size: number;
            }>`
              select n.path, n.title, n.search::text as search, r.body, r.ciphertext, r.size
              from app.notes n join app.note_revisions r on r.note_id = n.id
              where n.id = ${id} order by r.revision`,
          )
        ).rows;

      it("a personal note round-trips path, title, tags and body, and stores none of them", async () => {
        const created = await personal("diary/one.md", "first words", [
          "a",
          "b",
        ]);
        expect(created).toMatchObject({
          scope: "personal",
          path: "diary/one.md",
          title: "T diary/one.md",
          tags: ["a", "b"],
          body: "first words",
          revision: 1,
        });
        expect(created).not.toHaveProperty("teamId");
        const read = (fn: (trx: Tx) => Promise<unknown>) => as(alice, fn);
        expect(
          await read((trx) => getNote(trx, alice, created.id, aliceDek)),
        ).toEqual(created);

        const updated = await as(alice, (trx) =>
          updateNote(
            trx,
            alice,
            created.id,
            { baseRevision: 1, title: "Renamed", body: "second words" },
            aliceDek,
          ),
        );
        // Omitted fields are the base revision's.
        expect(updated).toMatchObject({
          revision: 2,
          path: "diary/one.md",
          title: "Renamed",
          tags: ["a", "b"],
          body: "second words",
        });
        const listed = (
          await as(alice, (trx) => listNotes(trx, alice, mine, aliceDek))
        ).find((n) => n.id === created.id);
        expect(listed).toEqual({
          id: created.id,
          scope: "personal",
          path: "diary/one.md",
          title: "Renamed",
          tags: ["a", "b"],
          revision: 2,
          updatedAt: updated.updatedAt,
        });
        expect(
          (await read((trx) =>
            getRevision(trx, alice, created.id, 1, aliceDek),
          )) as { body: string },
        ).toMatchObject({ revision: 1, body: "first words" });

        const rows = await stored(created.id);
        expect(
          rows.map(({ path, title, search, body }) => [
            path,
            title,
            search,
            body,
          ]),
        ).toEqual([
          [null, null, null, null],
          [null, null, null, null],
        ]);
        for (const r of rows) {
          expect(Buffer.from(r.ciphertext).toString("latin1")).not.toMatch(
            /words|diary|Renamed/,
          );
        }
        // The stored size is the ciphertext's.
        const sizes = await read((trx) =>
          listRevisions(trx, alice, created.id, aliceDek),
        );
        expect((sizes as { size: number }[]).map((r) => r.size)).toEqual(
          rows.map((r) => r.ciphertext.length),
        );
      });

      it("without the key an id is not found, and a list or create is locked or not configured", async () => {
        const n = await personal("locked.md");
        for (const call of [
          (trx: Tx) => getNote(trx, alice, n.id),
          (trx: Tx) =>
            updateNote(trx, alice, n.id, { baseRevision: 1, body: "x" }),
          (trx: Tx) => deleteNote(trx, alice, n.id),
          (trx: Tx) => listRevisions(trx, alice, n.id),
          (trx: Tx) => getRevision(trx, alice, n.id, 1),
        ]) {
          await expect(as<unknown>(alice, call)).rejects.toBeInstanceOf(
            NotFoundError,
          );
        }
        await expect(
          as(alice, (trx) => listNotes(trx, alice, mine)),
        ).rejects.toBeInstanceOf(LockedError);
        await expect(
          as(alice, (trx) =>
            createNote(trx, alice, mine, {
              path: "new.md",
              title: "N",
              body: "",
            }),
          ),
        ).rejects.toBeInstanceOf(LockedError);
        // Cy has no key row.
        const cy: Actor = { ...bob, userId: "cy", sessionId: "s-cy" };
        await expect(
          as(cy, (trx) =>
            listNotes(trx, cy, { scope: "personal", ownerId: "cy" }),
          ),
        ).rejects.toBeInstanceOf(NotConfiguredError);
      });

      it("a create or save under a key the key row does not verify is LockedError and writes nothing", async () => {
        const n = await personal("verified.md", "kept");
        const stale = randomBytes(32);
        await expect(
          as(alice, (trx) =>
            createNote(
              trx,
              alice,
              mine,
              { path: "unverified.md", title: "U", body: "" },
              stale,
            ),
          ),
        ).rejects.toBeInstanceOf(LockedError);
        await expect(
          as(alice, (trx) =>
            updateNote(trx, alice, n.id, { baseRevision: 1, body: "x" }, stale),
          ),
        ).rejects.toBeInstanceOf(LockedError);
        expect(
          await as(alice, (trx) => getNote(trx, alice, n.id, aliceDek)),
        ).toMatchObject({ body: "kept", revision: 1 });
        const paths = (
          await as(alice, (trx) => listNotes(trx, alice, mine, aliceDek))
        ).map((s) => s.path);
        expect(paths).not.toContain("unverified.md");
      });

      it("a stale personal save is refused and returns the current note, decrypted", async () => {
        const n = await personal("stale-p.md", "1", ["t"]);
        const save = (body: string) =>
          as(alice, (trx) =>
            updateNote(trx, alice, n.id, { baseRevision: 1, body }, aliceDek),
          );
        await save("2");
        const e = await save("3").catch((err: unknown) => err);
        expect(e).toBeInstanceOf(StaleRevisionError);
        expect((e as StaleRevisionError).current).toMatchObject({
          revision: 2,
          path: "stale-p.md",
          tags: ["t"],
          body: "2",
        });
      });

      // In bob's space: every later create in alice's would open this note again.
      it("the 1 MiB limit is on the plaintext body", async () => {
        const big = (path: string, body: string) =>
          as(bob, (trx) =>
            createNote(
              trx,
              bob,
              { scope: "personal", ownerId: "bob" },
              { path, title: "Big", body },
              bobDek,
            ),
          );
        await expect(
          big("big-p1.md", "a".repeat(1_048_577)),
        ).rejects.toBeInstanceOf(TooLargeError);
        const ok = await big("big-p2.md", "a".repeat(1_048_576));
        const [r] = await as(bob, (trx) =>
          listRevisions(trx, bob, ok.id, bobDek),
        );
        expect(r?.size).toBeGreaterThan(1_048_576);
      });

      it("personal paths follow the path rules and are unique per owner", async () => {
        await expect(personal("../out.md")).rejects.toBeInstanceOf(
          InvalidPathError,
        );
        const a = await personal("same.md");
        const b = await personal("other.md");
        await expect(personal("same.md")).rejects.toBeInstanceOf(
          PathTakenError,
        );
        // The decomposed spelling is the same path once normalized.
        await expect(personal("cafe\u0301.md")).resolves.toMatchObject({
          revision: 1,
        });
        await expect(personal("café.md")).rejects.toBeInstanceOf(
          PathTakenError,
        );
        const rename = (path: string) =>
          as(alice, (trx) =>
            updateNote(
              trx,
              alice,
              b.id,
              { baseRevision: 1, path, body: "" },
              aliceDek,
            ),
          );
        await expect(rename("same.md")).rejects.toBeInstanceOf(PathTakenError);
        await expect(rename("../x.md")).rejects.toBeInstanceOf(
          InvalidPathError,
        );
        await as(alice, (trx) => deleteNote(trx, alice, a.id, aliceDek));
        await expect(rename("same.md")).resolves.toMatchObject({
          path: "same.md",
          revision: 2,
        });
        // Another owner's space is separate.
        await expect(
          as(bob, (trx) =>
            createNote(
              trx,
              bob,
              { scope: "personal", ownerId: "bob" },
              { path: "same.md", title: "B", body: "" },
              bobDek,
            ),
          ),
        ).resolves.toMatchObject({ path: "same.md" });
      });

      it("parallel personal creates on one path give one note", async () => {
        const results = await Promise.allSettled(
          Array.from({ length: 4 }, () => personal("race-p.md")),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        for (const r of results) {
          if (r.status === "rejected")
            expect(r.reason).toBeInstanceOf(PathTakenError);
        }
      });

      it("a personal note read under another key fails to decrypt, never reading as empty", async () => {
        const n = await personal("wrong-key.md");
        await expect(
          as(alice, (trx) => getNote(trx, alice, n.id, bobDek)),
        ).rejects.toBeInstanceOf(DecryptError);
      });
    });

    describe("policy alone", () => {
      // aios_owner bypasses row-level security, so only decide stands between
      // bob and these notes.
      const owner = <T>(fn: (trx: Tx) => Promise<T>) => withOwnerTx(ctx.db, fn);
      let t1Note: string;
      let orgNote: string;
      let alicePersonal: string;

      beforeAll(async () => {
        t1Note = (await create(t1, "policy-t1.md")).id;
        orgNote = (await create(org, "policy-org.md")).id;
        alicePersonal = (await personal("policy-personal.md")).id;
      });

      it("the owner connection bypasses row-level security", async () => {
        const rows = await owner((trx) =>
          trx
            .selectFrom("app.notes")
            .select("id")
            .where("id", "in", [t1Note, alicePersonal])
            .execute(),
        );
        expect(rows).toHaveLength(2);
      });

      // Bob holds a key of his own, so the personal note's path runs to its
      // decryption and only decide can stop him.
      const byId: [string, (trx: Tx, id: string) => Promise<unknown>][] = [
        ["getNote", (trx, id) => getNote(trx, bob, id, bobDek)],
        ["listRevisions", (trx, id) => listRevisions(trx, bob, id, bobDek)],
        ["getRevision", (trx, id) => getRevision(trx, bob, id, 1, bobDek)],
        [
          "updateNote",
          (trx, id) =>
            updateNote(trx, bob, id, { baseRevision: 1, body: "x" }, bobDek),
        ],
        ["deleteNote", (trx, id) => deleteNote(trx, bob, id, bobDek)],
      ];
      it.each(byId)(
        "%s on another team's note and another user's personal note is NotFoundError",
        async (_, call) => {
          for (const id of [t1Note, alicePersonal]) {
            await expect(owner((trx) => call(trx, id))).rejects.toBeInstanceOf(
              NotFoundError,
            );
          }
        },
      );

      it("listNotes and createNote in another team or another user's personal space are NotFoundError", async () => {
        for (const target of [t1, mine]) {
          await expect(
            owner((trx) => listNotes(trx, bob, target, bobDek)),
          ).rejects.toBeInstanceOf(NotFoundError);
          await expect(
            owner((trx) =>
              createNote(
                trx,
                bob,
                target,
                { path: "by-bob.md", title: "X", body: "" },
                bobDek,
              ),
            ),
          ).rejects.toBeInstanceOf(NotFoundError);
        }
      });

      it("a member's createNote, updateNote and deleteNote in org scope are ForbiddenError", async () => {
        for (const call of [
          (trx: Tx) =>
            createNote(trx, bob, org, {
              path: "by-bob.md",
              title: "X",
              body: "",
            }),
          (trx: Tx) =>
            updateNote(trx, bob, orgNote, { baseRevision: 1, body: "x" }),
          (trx: Tx) => deleteNote(trx, bob, orgNote),
        ]) {
          await expect(owner<unknown>(call)).rejects.toBeInstanceOf(
            ForbiddenError,
          );
        }
      });
    });
  },
  { authMigrations: seedAuth },
);

import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { type Tx, withUser } from "../db/tx.js";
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
  listNotes,
  listRevisions,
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

    // Personal notes carry ciphertext, so the owner writes them directly.
    const personalNote = async (ownerId: string) => {
      const id = randomUUID();
      await asOwner(
        ctx.db,
        sql`
          insert into app.notes (id, scope, owner_id, tier, head_revision)
          values (${id}, 'personal', ${ownerId}, 'standard', 1)`,
      );
      await asOwner(
        ctx.db,
        sql`
          insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
          values (${id}, 1, ${ownerId}, decode('00', 'hex'), decode(repeat('01', 12), 'hex'), 1)`,
      );
      return id;
    };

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

    it("a personal target or note is not found, even for its owner", async () => {
      const mine = await personalNote("alice");
      const personal: Target = { scope: "personal", ownerId: "alice" };
      for (const call of [
        (trx: Tx) => getNote(trx, alice, mine),
        (trx: Tx) => listNotes(trx, alice, personal),
        (trx: Tx) =>
          createNote(trx, alice, personal, {
            path: "p.md",
            title: "P",
            body: "",
          }),
      ]) {
        await expect(as<unknown>(alice, call)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      }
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
        alicePersonal = await personalNote("alice");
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

      const byId: [string, (trx: Tx, id: string) => Promise<unknown>][] = [
        ["getNote", (trx, id) => getNote(trx, bob, id)],
        ["listRevisions", (trx, id) => listRevisions(trx, bob, id)],
        ["getRevision", (trx, id) => getRevision(trx, bob, id, 1)],
        [
          "updateNote",
          (trx, id) => updateNote(trx, bob, id, { baseRevision: 1, body: "x" }),
        ],
        ["deleteNote", (trx, id) => deleteNote(trx, bob, id)],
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

      it("listNotes and createNote in another team are NotFoundError", async () => {
        await expect(
          owner((trx) => listNotes(trx, bob, t1)),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(
          owner((trx) =>
            createNote(trx, bob, t1, {
              path: "in-t1.md",
              title: "X",
              body: "",
            }),
          ),
        ).rejects.toBeInstanceOf(NotFoundError);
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

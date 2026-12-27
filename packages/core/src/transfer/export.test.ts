import { randomBytes } from "node:crypto";
import { strToU8, unzipSync } from "fflate";
import { beforeAll, expect, it, vi } from "vitest";
import { type Tx, withUser } from "../db/tx.js";
import { sealVerifier, WrongKeyError } from "../keys/user-keys.js";
import { turnFolderOn } from "../notes/folder.js";
import {
  createNote,
  deleteNote,
  ForbiddenError,
  getNote,
  LockedError,
  listNotes,
  moveNote,
  NotFoundError,
  type PathCache,
  updateNote,
} from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import type { Target } from "../policy/policy.js";
import {
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import { ExportTooLargeError, exportScope } from "./export.js";
import { type ImportEntry, planImport, readZip, runImport } from "./import.js";

const opened = vi.hoisted(() => ({ count: 0 }));
vi.mock("../crypto/aead.js", async (original) => {
  const aead = await original<typeof import("../crypto/aead.js")>();
  return {
    ...aead,
    openNote: (...args: Parameters<typeof aead.openNote>) => {
      opened.count += 1;
      return aead.openNote(...args);
    },
  };
});

const MiB = 1024 * 1024;
const TEAMS = ["t1", "t2", "t3", "tb", "tc", "tn", "ts"];

// Alice is an editor in every team but t2, bob a member in t2.
const seedAuth = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values
     ('alice', 'alice@example.com'), ('bob', 'bob@example.com')`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-alice', 'o1', 'alice', 'editor'), ('m-bob', 'o1', 'bob', 'member')`,
  `insert into auth.team (id, "organizationId", name) values
     ${TEAMS.map((t) => `('${t}', 'o1', '${t}')`).join(", ")}`,
  `insert into auth."teamMember" (id, "teamId", "userId") values
     ${TEAMS.filter((t) => t !== "t2")
       .map((t) => `('tm-alice-${t}', '${t}', 'alice')`)
       .join(", ")}, ('tm-bob', 't2', 'bob')`,
];

const alice: Actor = {
  userId: "alice",
  sessionId: "s-alice",
  orgRole: "editor",
  teamIds: TEAMS.filter((t) => t !== "t2"),
};
const bob: Actor = {
  userId: "bob",
  sessionId: "s-bob",
  orgRole: "member",
  teamIds: ["t2"],
};
const team = (teamId: string): Target => ({ scope: "team", teamId });
const mine: Target = { scope: "personal", ownerId: "alice" };

const file = (path: string, text: string): ImportEntry => ({
  path,
  bytes: strToU8(text),
});

/** The zip's files as text, by path. */
const filesOf = (zip: Uint8Array) =>
  Object.fromEntries(
    Object.entries(unzipSync(zip)).map(([p, b]) => [
      p,
      Buffer.from(b).toString(),
    ]),
  );

forEachEngine(
  "import and export",
  (ctx) => {
    const as = <T>(a: Actor, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, a.userId, fn);
    const importInto = (
      a: Actor,
      target: Target,
      entries: ImportEntry[],
      dek?: Buffer,
    ) => as(a, (trx) => runImport(trx, a, target, planImport(entries), dek));
    const exportOf = (a: Actor, target: Target, dek?: Buffer) =>
      as(a, (trx) => exportScope(trx, a, target, dek));
    const contents = async (target: Target) =>
      Promise.all(
        (await as(alice, (trx) => listNotes(trx, alice, target, dek))).map(
          async (s) => {
            const n = await as(alice, (trx) => getNote(trx, alice, s.id, dek));
            return { path: n.path, title: n.title, body: n.body };
          },
        ),
      );

    const dek = randomBytes(32);
    beforeAll(async () => {
      const { verifier, verifierNonce } = await sealVerifier(dek);
      await asOwner(
        ctx.db,
        sql`
          insert into app.user_keys (user_id, wrapped_dek, kdf_salt, kdf_params, verifier, verifier_nonce)
          values ('alice', decode('00', 'hex'), decode('00', 'hex'), '{}', ${verifier}, ${verifierNonce})`,
      );
    });

    it("an import into team t1 creates notes there and nowhere else", async () => {
      const paths = ["only/a.md", "only/sub/b.md"];
      expect(
        await importInto(
          alice,
          team("t1"),
          paths.map((p) => file(p, "# A")),
        ),
      ).toEqual({ created: 2, revised: 0, refused: [] });
      const rows = await asOwner(
        ctx.db,
        sql<{ scope: string; team_id: string | null }>`
          select scope, team_id from app.notes where path like 'only/%'`,
      );
      expect(rows.rows).toEqual([
        { scope: "team", team_id: "t1" },
        { scope: "team", team_id: "t1" },
      ]);
    });

    it("importing an existing path adds a revision", async () => {
      await importInto(alice, team("t1"), [file("again.md", "one")]);
      expect(
        await importInto(alice, team("t1"), [file("again.md", "two")]),
      ).toEqual({ created: 0, revised: 1, refused: [] });
      const note = (await contents(team("t1"))).find(
        (n) => n.path === "again.md",
      );
      expect(note?.body).toBe("two");
    });

    it("a deleted note's path takes a new note, not the old one back", async () => {
      const old = await as(alice, (trx) =>
        createNote(trx, alice, team("t1"), {
          path: "gone.md",
          title: "gone",
          body: "old",
        }),
      );
      await as(alice, (trx) => deleteNote(trx, alice, old.id));
      expect(
        await importInto(alice, team("t1"), [file("gone.md", "new")]),
      ).toEqual({ created: 1, revised: 0, refused: [] });
      await expect(
        as(alice, (trx) => getNote(trx, alice, old.id)),
      ).rejects.toThrow(NotFoundError);
    });

    it("everything planImport accepts saves", async () => {
      const entries = [
        file("big.md", "x".repeat(MiB)),
        file("long.md", `# ${"h".repeat(1200)}`),
        file(`${"d/".repeat(16)}deep.md`, "deep"),
        file("café.md", "nfc"),
      ];
      expect(planImport(entries).rejected).toEqual([]);
      expect(await importInto(alice, team("t3"), entries)).toEqual({
        created: 4,
        revised: 0,
        refused: [],
      });
    });

    it("a member importing into the org scope is forbidden, another team's is not found", async () => {
      await expect(
        importInto(bob, { scope: "org" }, [file("x.md", "x")]),
      ).rejects.toThrow(ForbiddenError);
      await expect(
        importInto(bob, team("t1"), [file("x.md", "x")]),
      ).rejects.toThrow(NotFoundError);
      await expect(exportOf(bob, team("t1"))).rejects.toThrow(NotFoundError);
    });

    it("an export round-trips through an import", async () => {
      const source = team("t1");
      await importInto(alice, source, [
        file("trip/one.md", "# One\n\nbody"),
        file("trip/two.md", "no heading"),
      ]);
      const { zip } = await exportOf(alice, source);
      const back = await readZip(new Blob([zip]).stream());
      const target: Target = { scope: "org" };
      await importInto(alice, target, back);
      const strip = (ns: { path: string; title: string; body: string }[]) =>
        ns
          .filter((n) => n.path.startsWith("trip/"))
          .sort((a, b) => (a.path < b.path ? -1 : 1));
      expect(strip(await contents(target))).toEqual(
        strip(await contents(source)),
      );
    });

    it("a title the import would not derive goes out as front matter", async () => {
      const n = await as(alice, (trx) =>
        createNote(trx, alice, team("t3"), {
          path: "custom.md",
          title: 'Say "hi"',
          body: "# Heading",
        }),
      );
      const files = filesOf((await exportOf(alice, team("t3"))).zip);
      expect(files[n.path]).toBe('---\ntitle: "Say "hi""\n---\n# Heading');
      expect(
        planImport([file(n.path, files[n.path] as string)]).accepted[0]?.title,
      ).toBe('Say "hi"');
    });

    it("an export holds the head revision of live notes only", async () => {
      const kept = await as(alice, (trx) =>
        createNote(trx, alice, team("tc"), {
          path: "kept.md",
          title: "kept",
          body: "first",
        }),
      );
      await as(alice, (trx) =>
        updateNote(trx, alice, kept.id, { baseRevision: 1, body: "second" }),
      );
      const gone = await as(alice, (trx) =>
        createNote(trx, alice, team("tc"), {
          path: "gone.md",
          title: "gone",
          body: "x",
        }),
      );
      await as(alice, (trx) => deleteNote(trx, alice, gone.id));
      const out = await exportOf(alice, team("tc"));
      expect(out.count).toBe(1);
      expect(filesOf(out.zip)).toEqual({ "kept.md": "second" });
      // The first local header's method: 0 is stored, not compressed.
      expect([out.zip[8], out.zip[9]]).toEqual([0, 0]);
    });

    it("an export past 5,000 notes or 50 MiB is refused", async () => {
      const seed = (teamId: string, n: number, bytes: number, name = "n") =>
        asOwner(
          ctx.db,
          sql`
            with n as (
              insert into app.notes (scope, team_id, path, title, head_revision)
              select 'team', ${teamId}, ${name} || g || '.md', 'n', 1 from generate_series(1, ${n}::int) g
              returning id)
            insert into app.note_revisions (note_id, revision, author_id, body, size)
            select id, 1, 'alice', repeat('x', ${bytes}::int), ${bytes}::int from n`,
        );
      await seed("ts", 50, MiB);
      expect((await exportOf(alice, team("ts"))).count).toBe(50);
      await seed("ts", 1, 1, "more");
      await expect(exportOf(alice, team("ts"))).rejects.toThrow(
        ExportTooLargeError,
      );
      await seed("tn", 5001, 1);
      await expect(exportOf(alice, team("tn"))).rejects.toThrow(
        ExportTooLargeError,
      );
    }, 30_000);

    it("a personal import opens each head once per batch, and each revised note's base", async () => {
      for (const p of ["p/a.md", "p/b.md", "p/c.md"]) {
        await as(alice, (trx) =>
          createNote(trx, alice, mine, { path: p, title: p, body: "old" }, dek),
        );
      }
      const heads = (await as(alice, (trx) => listNotes(trx, alice, mine, dek)))
        .length;
      opened.count = 0;
      const result = await importInto(
        alice,
        mine,
        ["p/a.md", "p/b.md", "p/new1.md", "p/new2.md"].map((p) =>
          file(p, "new"),
        ),
        dek,
      );
      expect(result).toEqual({ created: 2, revised: 2, refused: [] });
      // Every head listed once, then the base of each of the two revised notes.
      expect(opened.count).toBe(heads + 2);
    });

    it("a personal import across batches opens only the heads that are new or moved", async () => {
      const paths: PathCache = new Map();
      const batch = (names: string[]) =>
        as(alice, (trx) =>
          runImport(
            trx,
            alice,
            mine,
            planImport(names.map((p) => file(p, "v"))),
            dek,
            paths,
          ),
        );
      await batch(["q/a.md", "q/b.md", "q/c.md"]);
      opened.count = 0;
      expect(await batch(["q/a.md", "q/d.md"])).toEqual({
        created: 1,
        revised: 1,
        refused: [],
      });
      // q/a.md's base for its revision. No head was opened again.
      expect(opened.count).toBe(1);

      // Between batches another save moves q/b.md and a delete removes q/c.md.
      const byPath = new Map(
        (await as(alice, (trx) => listNotes(trx, alice, mine, dek))).map(
          (n) => [n.path, n],
        ),
      );
      const b = byPath.get("q/b.md");
      const c = byPath.get("q/c.md");
      if (b === undefined || c === undefined) throw new Error("not saved");
      await as(alice, (trx) =>
        updateNote(
          trx,
          alice,
          b.id,
          { baseRevision: b.revision, path: "q/b2.md", body: "moved" },
          dek,
        ),
      );
      await as(alice, (trx) => deleteNote(trx, alice, c.id, dek));
      opened.count = 0;
      expect(await batch(["q/b.md", "q/b2.md", "q/c.md"])).toEqual({
        created: 2,
        revised: 1,
        refused: [],
      });
      // q/b.md's moved head, then its base for the revision at q/b2.md.
      expect(opened.count).toBe(2);
      const body = await as(alice, (trx) => getNote(trx, alice, b.id, dek));
      expect([body.path, body.body]).toEqual(["q/b2.md", "v"]);
    });

    it("a path cache reused after its batch rolled back saves each path to the note there", async () => {
      const paths: PathCache = new Map();
      const batch = (trx: Tx, names: string[]) =>
        runImport(
          trx,
          alice,
          mine,
          planImport(names.map((p) => file(p, `at ${p}`))),
          dek,
          paths,
        );
      await as(alice, (trx) => batch(trx, ["r/p.md"]));
      const [x] = (
        await as(alice, (trx) => listNotes(trx, alice, mine, dek))
      ).filter((n) => n.path === "r/p.md");
      if (x === undefined) throw new Error("not saved");
      // Revises x to revision 2 and rolls back, leaving that revision in the cache.
      await expect(
        as(alice, async (trx) => {
          await batch(trx, ["r/p.md"]);
          throw new Error("roll back");
        }),
      ).rejects.toThrow("roll back");
      // Another writer saves x's revision 2 at a different path.
      await as(alice, (trx) =>
        updateNote(
          trx,
          alice,
          x.id,
          { baseRevision: 1, path: "r/q.md", body: "moved" },
          dek,
        ),
      );
      expect(
        await as(alice, (trx) => batch(trx, ["r/p.md", "r/q.md"])),
      ).toEqual({ created: 1, revised: 1, refused: [] });
      const live = (
        await as(alice, (trx) => listNotes(trx, alice, mine, dek))
      ).filter((n) => n.path.startsWith("r/"));
      expect(live.map((n) => n.path).sort()).toEqual(["r/p.md", "r/q.md"]);
      const moved = await as(alice, (trx) => getNote(trx, alice, x.id, dek));
      expect([moved.path, moved.body]).toEqual(["r/q.md", "at r/q.md"]);
    });

    it("an import refuses a folder note's path, saves the rest and changes no folder note", async () => {
      const names = ["s/in.md", "s/later.md", "s/out.md"];
      await as(alice, (trx) =>
        turnFolderOn(trx, randomBytes(32), "alice", dek),
      );
      const made = new Map<string, string>();
      for (const path of names) {
        const { id } = await as(alice, (trx) =>
          createNote(trx, alice, mine, { path, title: path, body: "old" }, dek),
        );
        made.set(path, id);
      }
      const idOf = (path: string) => String(made.get(path));
      const moveIn = (path: string) =>
        as(alice, (trx) => moveNote(trx, alice, idOf(path), "automation", dek));
      const read = (path: string) =>
        as(alice, (trx) => getNote(trx, alice, idOf(path), dek));
      const paths: PathCache = new Map();
      const batch = (files: string[]) =>
        as(alice, (trx) =>
          runImport(
            trx,
            alice,
            mine,
            planImport(files.map((p) => file(p, "new"))),
            dek,
            paths,
          ),
        );
      await moveIn("s/in.md");
      const inside = await read("s/in.md");
      expect(await batch([...names, "s/new.md"])).toEqual({
        created: 1,
        revised: 2,
        refused: ["s/in.md"],
      });
      expect(await read("s/in.md")).toEqual(inside);

      // Moved between two batches of one import.
      await moveIn("s/later.md");
      const later = await read("s/later.md");
      expect(await batch(["s/in.md", "s/later.md"])).toEqual({
        created: 0,
        revised: 0,
        refused: ["s/in.md", "s/later.md"],
      });
      expect(await read("s/later.md")).toEqual(later);
      const live = (
        await as(alice, (trx) => listNotes(trx, alice, mine, dek))
      ).filter((n) => n.path.startsWith("s/"));
      expect(live.map((n) => n.path)).toEqual([
        "s/in.md",
        "s/later.md",
        "s/new.md",
        "s/out.md",
      ]);
      const files = filesOf((await exportOf(alice, mine, dek)).zip);
      expect([files["s/in.md"], files["s/out.md"]]).toEqual([
        '---\ntitle: "s/in.md"\n---\nold',
        "new",
      ]);
    });

    it("an export of a scope holding a 1 MiB heading built to backtrack is quick", async () => {
      const body = `# a${" ".repeat(MiB - 5)}\u00a0`;
      await as(alice, (trx) =>
        createNote(trx, alice, team("tb"), {
          path: "slow.md",
          title: "a",
          body,
        }),
      );
      const started = performance.now();
      const { zip } = await exportOf(alice, team("tb"));
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(filesOf(zip)).toEqual({ "slow.md": body });
    });

    it("a personal import without the key is locked", async () => {
      await expect(
        importInto(alice, mine, [file("p/x.md", "x")]),
      ).rejects.toThrow(LockedError);
    });

    it("a personal export needs the key and returns the decrypted Markdown", async () => {
      await as(alice, (trx) =>
        createNote(
          trx,
          alice,
          mine,
          { path: "secret/s.md", title: "s", body: "plain text" },
          dek,
        ),
      );
      await expect(exportOf(alice, mine)).rejects.toThrow(WrongKeyError);
      await expect(exportOf(alice, mine, randomBytes(32))).rejects.toThrow(
        WrongKeyError,
      );
      const files = filesOf((await exportOf(alice, mine, dek)).zip);
      expect(files["secret/s.md"]).toBe("plain text");
    });
  },
  { authMigrations: seedAuth },
);

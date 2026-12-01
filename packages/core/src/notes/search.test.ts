import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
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
import { createNote, deleteNote, updateNote } from "./repo.js";
import { searchPersonal, searchShared } from "./search.js";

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

const START = "\u0002";
const STOP = "\u0003";

forEachEngine(
  "shared search",
  (ctx) => {
    const as = <T>(a: Actor, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, a.userId, fn);
    const create = (target: Target, body: string, title = "Untitled") =>
      as(alice, (trx) =>
        createNote(trx, alice, target, {
          path: `${randomUUID()}.md`,
          title,
          body,
        }),
      );
    const search = (a: Actor, q: string, limit?: number) =>
      as(a, (trx) => searchShared(trx, a, q, limit));
    const ids = async (a: Actor, q: string) =>
      (await search(a, q)).map((h) => h.id);

    it("finds a word in an org note body", async () => {
      const n = await create(org, "the quarterly zebracorn review", "Review");
      expect(await search(bob, "zebracorn")).toEqual([
        {
          id: n.id,
          scope: "org",
          path: n.path,
          title: "Review",
          snippet: `the quarterly ${START}zebracorn${STOP} review`,
        },
      ]);
    });

    it("does not return or quote another team's note", async () => {
      const n = await create(t1, "the t1 secret is okapiwhale");
      expect(await search(bob, "okapiwhale")).toEqual([]);
      expect(await ids(alice, "okapiwhale")).toEqual([n.id]);
    });

    it("the same word in an org note and a t1 note returns only the org note to bob", async () => {
      const o = await create(org, "shared lemurtide");
      const t = await create(t1, "team lemurtide");
      expect(await ids(bob, "lemurtide")).toEqual([o.id]);
      expect((await ids(alice, "lemurtide")).sort()).toEqual(
        [o.id, t.id].sort(),
      );
    });

    it("a team hit carries its team", async () => {
      const n = await create(t1, "team ibexmoon");
      expect(await search(alice, "ibexmoon")).toMatchObject([
        { id: n.id, scope: "team", teamId: "t1" },
      ]);
    });

    it("a word only in the title is found straight after create", async () => {
      const n = await create(org, "a plain body", "Pangolinhat");
      expect(await ids(bob, "pangolinhat")).toEqual([n.id]);
    });

    it("an updated note is found by its new text and not its old", async () => {
      const n = await create(org, "old tapirsong", "Gnuwhistle");
      await as(alice, (trx) =>
        updateNote(trx, alice, n.id, {
          baseRevision: 1,
          body: "new quokkadawn",
        }),
      );
      expect(await ids(bob, "tapirsong")).toEqual([]);
      expect(await search(bob, "quokkadawn")).toMatchObject([
        { id: n.id, snippet: `new ${START}quokkadawn${STOP}` },
      ]);
      // The update left the title out, so the stored title stays searchable.
      expect(await ids(bob, "gnuwhistle")).toEqual([n.id]);
      await as(alice, (trx) =>
        updateNote(trx, alice, n.id, {
          baseRevision: 2,
          title: "Yakfern",
          body: "new quokkadawn",
        }),
      );
      expect(await ids(bob, "gnuwhistle")).toEqual([]);
      expect(await ids(bob, "yakfern")).toEqual([n.id]);
    });

    it("a deleted note is not found", async () => {
      const n = await create(org, "doomed narwhalpie");
      expect(await ids(alice, "narwhalpie")).toEqual([n.id]);
      await as(alice, (trx) => deleteNote(trx, alice, n.id));
      expect(await ids(alice, "narwhalpie")).toEqual([]);
    });

    it("a blank or one-character query returns nothing", async () => {
      await create(org, "a b c x");
      for (const q of ["", "   ", "a", " x "]) {
        expect(await search(alice, q)).toEqual([]);
      }
    });

    it("a snippet contains no angle bracket", async () => {
      await create(
        org,
        "before <script>alert(1)</script> <b>marmotfig</b> <<after>>",
      );
      const [hit] = await search(alice, "marmotfig");
      expect(hit?.snippet).toContain(`${START}marmotfig${STOP}`);
      expect(hit?.snippet).not.toMatch(/[<>]/);
    });

    it("a marker stored in a body cannot forge emphasis", async () => {
      await create(org, `the ${START}forged${STOP} words near gibbonleaf`);
      const [hit] = await search(alice, "gibbonleaf");
      expect(hit?.snippet).toBe(
        `the forged words near ${START}gibbonleaf${STOP}`,
      );
    });

    it("a query that parses to nothing, or is too long, or holds a NUL returns nothing", async () => {
      await create(org, "or and the koalabeam");
      for (const q of ['"', "-", "- -", ":*", "'", "\\", "!!", "<->", '""']) {
        expect({ q, hits: await search(alice, q) }).toEqual({ q, hits: [] });
      }
      expect(await search(alice, `koalabeam ${"z".repeat(191)}`)).toEqual([]);
      expect(await search(alice, "koala\u0000beam")).toEqual([]);
      // Operators still work around a word.
      expect(await search(alice, "koalabeam -nothere")).toHaveLength(1);
    });

    it("a 1 MiB body of distinct short words saves, and only its first 100,000 characters are searched", async () => {
      // Indexed whole, these words make a tsvector over its 1 MiB limit.
      let body = "earlyrhino ";
      for (let i = 0; body.length < 1_048_000; i++)
        body += `${i.toString(36)} `;
      body += "laterhino";
      const n = await create(org, body);
      expect(await ids(alice, "earlyrhino")).toEqual([n.id]);
      expect(await ids(alice, "laterhino")).toEqual([]);
    }, 30_000);

    // Hyphenated pairs of distinct parts: each part is indexed alone and inside
    // its compound. 255 4-byte or 340 3-byte letters keep a compound under the
    // 2047-byte lexeme limit, so none is dropped.
    for (const [name, base, range, len] of [
      ["255 4-byte letters", 0x20000, 0xa6d0, 255],
      ["340 CJK letters", 0x4e00, 0x5000, 340],
      ["2 CJK letters", 0x4e00, 0x5000, 2],
    ] as const) {
      it(`a body of hyphenated words with parts of ${name} saves at 199,000 characters`, async () => {
        const cp = (i: number) => String.fromCodePoint(base + (i % range));
        const part = (k: number) => {
          let s = cp(k) + cp(Math.floor(k / range));
          for (let j = 2; j < len; j++) s += cp(k + j);
          return s;
        };
        let body = "";
        let chars = 0;
        for (let k = 0; chars < 199_000; k += 2) {
          body += `${part(k)}-${part(k + 1)} `;
          chars += 2 * len + 2;
        }
        expect(Buffer.byteLength(body)).toBeLessThan(1_048_576);
        await create(org, body);
      }, 30_000);
    }

    it("hits come best first, and limit defaults to 20 within 1 to 50", async () => {
      const once = await create(org, "crowbloom");
      const twice = await create(org, "crowbloom crowbloom");
      expect(await ids(alice, "crowbloom")).toEqual([twice.id, once.id]);

      await asOwner(
        ctx.db,
        sql`
          with n as (
            insert into app.notes (scope, path, title, head_revision, search)
            select 'org', 'many-' || g || '.md', 'Many', 1, to_tsvector('simple', 'manyheron')
            from generate_series(1, 52) g
            returning id)
          insert into app.note_revisions (note_id, revision, author_id, body, size)
          select id, 1, 'alice', 'manyheron', 9 from n`,
      );
      const count = async (limit?: number) =>
        (await search(alice, "manyheron", limit)).length;
      expect(await count()).toBe(20);
      expect(await count(0)).toBe(1);
      expect(await count(51)).toBe(50);
      expect(await count(Number.NaN)).toBe(20);
    });

    it("a team-only search returns a team match that org matches outrank", async () => {
      for (let i = 0; i < 3; i++) await create(org, "pumarift pumarift");
      const t = await create(t1, "pumarift");
      const top = (scopes?: ("org" | "team")[]) =>
        as(alice, (trx) => searchShared(trx, alice, "pumarift", 2, scopes));
      expect((await top()).map((h) => h.scope)).toEqual(["org", "org"]);
      expect((await top(["team"])).map((h) => h.id)).toEqual([t.id]);
      expect((await top(["org"])).map((h) => h.scope)).toEqual(["org", "org"]);
    });

    describe("policy alone", () => {
      // aios_owner bypasses row-level security, so only the query's own scope
      // filter stands between these notes and the caller.
      const owner = (a: Actor, q: string) =>
        withOwnerTx(ctx.db, (trx) => searchShared(trx, a, q));

      it("bob gets nothing from a t1 note, and nobody gets a personal note", async () => {
        const n = await create(t1, "only in t1: wombatrain");
        expect(await owner(bob, "wombatrain")).toEqual([]);
        expect((await owner(alice, "wombatrain")).map((h) => h.id)).toEqual([
          n.id,
        ]);

        // A personal note has no search vector, so the full-text query cannot
        // reach one even with the scope filter gone.
        await expect(
          asOwner(
            ctx.db,
            sql`
              insert into app.notes (scope, owner_id, tier, head_revision, search)
              values ('personal', 'alice', 'standard', 1, to_tsvector('simple', 'dingolark'))`,
          ),
        ).rejects.toMatchObject({ code: "23514" });
      });
    });

    describe("personal search", () => {
      const aliceDek = randomBytes(32);
      const bobDek = randomBytes(32);
      // A key row whose verifier aliceDek opens, which every personal write checks.
      beforeAll(async () => {
        const { verifier, verifierNonce } = await sealVerifier(aliceDek);
        await asOwner(
          ctx.db,
          sql`
            insert into app.user_keys (user_id, wrapped_dek, kdf_salt, kdf_params, verifier, verifier_nonce)
            values ('alice', decode('00', 'hex'), decode('00', 'hex'), '{}', ${verifier}, ${verifierNonce})`,
        );
      });
      const mine: Target = { scope: "personal", ownerId: "alice" };
      const note = (path: string, body: string, title = "Untitled") =>
        as(alice, (trx) =>
          createNote(trx, alice, mine, { path, title, body }, aliceDek),
        );
      const find = (q: string) =>
        as(alice, (trx) => searchPersonal(trx, alice, aliceDek, q));
      const found = async (q: string) => (await find(q)).map((h) => h.id);

      it("finds a word in the body, title or path, in any letter case", async () => {
        const n = await note(
          "plans/Emuvault.md",
          "the Secret ferretglow plan",
          "Lynxcrown",
        );
        expect(await find("FERRETGLOW")).toEqual([
          {
            id: n.id,
            scope: "personal",
            path: "plans/Emuvault.md",
            title: "Lynxcrown",
            snippet: `the Secret ${START}ferretglow${STOP} plan`,
          },
        ]);
        expect(await found("lynxcrown")).toEqual([n.id]);
        expect(await found("emuvault")).toEqual([n.id]);
        expect(await found("ret ferr")).toEqual([n.id]);
      });

      it("an updated note is found by its new text, and a deleted one not at all", async () => {
        const n = await note("moved.md", "old civetdusk");
        await as(alice, (trx) =>
          updateNote(
            trx,
            alice,
            n.id,
            { baseRevision: 1, body: "new civetdawn" },
            aliceDek,
          ),
        );
        expect(await found("civetdusk")).toEqual([]);
        expect(await found("civetdawn")).toEqual([n.id]);
        await as(alice, (trx) => deleteNote(trx, alice, n.id, aliceDek));
        expect(await found("civetdawn")).toEqual([]);
      });

      it("a stored marker or angle bracket is dropped from the snippet", async () => {
        await note(
          "marks.md",
          `<b>${START}forged${STOP}</b> near (ocelotfog).* <i>`,
        );
        const [hit] = await find("(ocelotfog).*");
        expect(hit?.snippet).toBe(
          `bforged/b near ${START}(ocelotfog).*${STOP} i`,
        );
      });

      it("a blank, one-character, long or NUL query returns nothing", async () => {
        await note("short.md", "a b c x");
        for (const q of ["", "   ", "a", " x ", "x".repeat(201), "a\u0000b"]) {
          expect({ q, hits: await find(q) }).toEqual({ q, hits: [] });
        }
      });

      it("returns at most 20 hits, newest first", async () => {
        const made: string[] = [];
        for (let i = 0; i < 22; i++) {
          made.push((await note(`many-${i}.md`, "manywren")).id);
        }
        expect(await found("manywren")).toEqual(made.reverse().slice(0, 20));
      });

      it("policy alone: bob, holding a key of his own, finds nothing of alice's", async () => {
        await note("only-alice.md", "alice alone: tapirmoss");
        const owner = (a: Actor, dek: Buffer) =>
          withOwnerTx(ctx.db, (trx) =>
            searchPersonal(trx, a, dek, "tapirmoss"),
          );
        expect(await owner(bob, bobDek)).toEqual([]);
        expect(await owner(alice, aliceDek)).toHaveLength(1);
      });
    });
  },
  { authMigrations: seedAuth },
);

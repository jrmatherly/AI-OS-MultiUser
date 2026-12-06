import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import type { Config } from "../config/config.js";
import { openDatabase } from "../db/connect.js";
import { latestMigration, migrate } from "../db/migrate.js";
import { type Tx, withUser } from "../db/tx.js";
import {
  createNote,
  ForbiddenError,
  getNote,
  NotFoundError,
} from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import {
  asAuthOwner,
  asOwner,
  asRawApp,
  createTestDatabase,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
} from "../testing/index.js";
import {
  approveSkill,
  checkSkillText,
  getSkillVersion,
  listSkills,
  refuseSkill,
  type Shipped,
  SKILL_LIMITS,
  SkillInputError,
  type SkillText,
  type SkillVersion,
  skillSet,
  skillsInUse,
  submitSkill,
  withdrawSkill,
} from "./skills.js";

type Role = Actor["orgRole"];

// Idempotent, because a second migrate runs the auth statements again.
const seedOwner = async () => [
  ...(await stubAuthTables()),
  `insert into auth."user" (id, email) values ('own', 'own@example.com')
     on conflict do nothing`,
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-own', 'o1', 'own', 'owner') on conflict do nothing`,
];

const actorOf = (userId: string, orgRole: Role): Actor => ({
  userId,
  sessionId: `s-${userId}`,
  orgRole,
  teamIds: [],
});

const owner = actorOf("own", "owner");

/** A fresh lower-case skill name. */
const fresh = () => `s-${randomUUID().slice(0, 8)}`;

const text = (name: string, body = `Body of ${name}.`): SkillText => ({
  name,
  description: `Use ${name}.`,
  body,
  personal: false,
  audience: "everyone",
});

const shippedText = (name: string): Shipped => ({
  ...text(name, `Shipped ${name}.`),
  kit: `.claude/skills/${name}/SKILL.md`,
  kitSha256: "0".repeat(64),
});

const field = (f: SkillInputError["field"]) =>
  expect.objectContaining({ field: f });

forEachEngine(
  "skills",
  (ctx) => {
    const as = <T>(a: Actor, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, a.userId, fn);

    /** A new member of the organization with `role`. */
    const person = async (role: Role) => {
      const id = `u-${randomUUID()}`;
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          values (${`m-${id}`}, 'o1', ${id}, ${role})`,
      );
      return actorOf(id, role);
    };

    const submit = (a: Actor, t: SkillText) =>
      as(a, (trx) => submitSkill(trx, a, t));
    const approve = (
      name: string,
      version: number,
      shipped: Shipped[] = [],
      a = owner,
    ) => as(a, (trx) => approveSkill(trx, a, shipped, name, version));
    const refuse = (
      name: string,
      version: number,
      shipped: Shipped[] = [],
      a = owner,
    ) => as(a, (trx) => refuseSkill(trx, a, shipped, name, version));
    const withdraw = (name: string, shipped: Shipped[] = [], a = owner) =>
      as(a, (trx) => withdrawSkill(trx, a, shipped, name));
    const inUse = (shipped: Shipped[] = []) =>
      as(owner, (trx) => skillsInUse(trx, shipped));
    const bodyInUse = async (name: string, shipped: Shipped[] = []) =>
      (await inUse(shipped)).find((s) => s.name === name)?.body;
    const summary = async (name: string, shipped: Shipped[] = []) =>
      (await as(owner, (trx) => listSkills(trx, shipped))).find(
        (s) => s.name === name,
      );
    const rowOf = async (name: string) =>
      (
        await asOwner(
          ctx.db,
          sql<{
            state: string;
            version: number | null;
            decided_by: string;
          }>`select state, version, decided_by from app.skills where name = ${name}`,
        )
      ).rows[0];
    const versionCount = async (name: string) =>
      (
        await asOwner(
          ctx.db,
          sql`select 1 from app.skill_versions where name = ${name}`,
        )
      ).rows.length;

    /** Approves new names, or stops approved ones, until `limit` names are in use, counted as approveSkill counts. */
    const fillTo = async (limit: number, shipped: Shipped[]) => {
      const author = await person("owner");
      const all = await as(owner, (trx) => listSkills(trx, shipped));
      const counted = all.filter(
        (s) =>
          s.state === "version" ||
          (s.state === "shipped" && s.shipped) ||
          (s.state === "none" && s.shipped),
      );
      let count = counted.length;
      for (const s of counted.filter((s) => s.state === "version")) {
        if (count <= limit) break;
        await withdraw(s.name, shipped);
        count--;
      }
      for (; count < limit; count++) {
        const n = fresh();
        await submit(author, text(n));
        await approve(n, 1, shipped);
      }
    };

    it("an editor, an administrator and an owner can send a version, and a member cannot", async () => {
      for (const role of ["editor", "admin", "owner"] as const) {
        const a = await person(role);
        const n = fresh();
        expect(await submit(a, text(n))).toEqual({ name: n, version: 1 });
      }
      const m = await person("member");
      const n = fresh();
      await expect(submit(m, text(n))).rejects.toBeInstanceOf(ForbiddenError);
      expect(await versionCount(n)).toBe(0);
    });

    it("versions of one name count up from 1", async () => {
      const e = await person("editor");
      const n = fresh();
      expect((await submit(e, text(n))).version).toBe(1);
      expect((await submit(e, text(n, "two"))).version).toBe(2);
      expect((await submit(e, text(n, "three"))).version).toBe(3);
    });

    it("two sends of one name at once get two numbers", async () => {
      const [a, b] = [await person("editor"), await person("editor")];
      const n = fresh();
      // Each holds its transaction open after the send, so a second read of the highest version cannot see the first insert.
      const send = (x: Actor) =>
        as(x, async (trx) => {
          const r = await submitSkill(trx, x, text(n));
          await delay(200);
          return r.version;
        });
      const got = await Promise.all([send(a), send(b)]);
      expect(got.sort()).toEqual([1, 2]);
    });

    it("only an owner approves", async () => {
      const e = await person("editor");
      const adm = await person("admin");
      const n = fresh();
      await submit(e, text(n));
      const before = await inUse();
      for (const a of [adm, e]) {
        await expect(approve(n, 1, [], a)).rejects.toBeInstanceOf(
          ForbiddenError,
        );
      }
      expect(await inUse()).toEqual(before);
      expect(await rowOf(n)).toBeUndefined();
    });

    it("the database refuses the same change made around the code", async () => {
      const e = await person("editor");
      const m = await person("member");
      const n = fresh();
      await submit(e, text(n));
      await approve(n, 1);
      const settle = (p: Promise<unknown>) =>
        p.then(
          (r) => r,
          () => "refused",
        );
      const inserted = await settle(
        as(e, (trx) =>
          trx
            .insertInto("app.skills")
            .values({ name: fresh(), state: "withdrawn", decided_by: e.userId })
            .execute(),
        ),
      );
      expect(inserted).toBe("refused");
      const updated = await settle(
        as(e, (trx) =>
          trx
            .updateTable("app.skills")
            .set({ state: "withdrawn", version: null, decided_by: e.userId })
            .where("name", "=", n)
            .executeTakeFirst(),
        ),
      );
      expect(
        updated === "refused" ||
          (updated as { numUpdatedRows: bigint }).numUpdatedRows === 0n,
      ).toBe(true);
      expect(await rowOf(n)).toMatchObject({ state: "version", version: 1 });
      const memberInsert = await settle(
        as(m, (trx) =>
          trx
            .insertInto("app.skill_versions")
            .values({
              name: fresh(),
              version: 1,
              description: "d",
              body: "b",
              personal: false,
              audience: "everyone",
              author_id: m.userId,
            })
            .execute(),
        ),
      );
      expect(memberInsert).toBe("refused");
      const ownerUpdate = await settle(
        as(owner, (trx) =>
          trx
            .updateTable("app.skill_versions")
            .set({ body: "changed" })
            .where("name", "=", n)
            .execute(),
        ),
      );
      expect(ownerUpdate).toBe("refused");
      expect(await bodyInUse(n)).toBe(`Body of ${n}.`);
    });

    it("a second owner changes a row the first owner decided", async () => {
      const me = await person("owner");
      const second = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      await submit(me, text(n, "two"));
      await approve(n, 1);
      await approve(n, 2, [], second);
      expect(await rowOf(n)).toEqual({
        state: "version",
        version: 2,
        decided_by: second.userId,
      });
    });

    it("an approved version is the one in use, and a later version waits", async () => {
      const e = await person("editor");
      const n = fresh();
      await submit(e, text(n, "one"));
      await approve(n, 1);
      await submit(e, text(n, "two"));
      expect(await bodyInUse(n)).toBe("one");
      const s = await summary(n);
      expect(s?.inUse).toBe(1);
      expect(s?.waiting).toBe(1);
      expect(s?.versions.map((v) => v.version)).toEqual([1, 2]);
    });

    it("an owner approves their own version", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      const { now } = await approve(n, 1, [], me);
      expect(now.authorId).toBe(me.userId);
    });

    it("approving an earlier version puts it back in use", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n, "one"));
      await submit(me, text(n, "two"));
      await approve(n, 2);
      expect(await bodyInUse(n)).toBe("two");
      await approve(n, 1);
      expect(await bodyInUse(n)).toBe("one");
    });

    it("an approval says what was in use before", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      await submit(me, text(n, "two"));
      expect((await approve(n, 1)).before).toBeNull();
      expect((await approve(n, 2)).before).toBe(1);
      const s = fresh();
      const shipped = [shippedText(s)];
      await submit(me, text(s));
      expect((await approve(s, 1, shipped)).before).toBe(0);
    });

    /** Runs `fn` as the owner and holds its transaction open 300 ms after it, so a second call starts while the first is uncommitted. */
    const held = <T>(fn: (trx: Tx) => Promise<T>) =>
      as(owner, async (trx) => {
        const r = await fn(trx);
        await delay(300);
        return r;
      });

    it("two approvals at once: the second says what the first put in use", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      await submit(me, text(n, "two"));
      const first = held((trx) => approveSkill(trx, owner, [], n, 1));
      await delay(50);
      const second = held((trx) => approveSkill(trx, owner, [], n, 2));
      expect((await first).before).toBeNull();
      expect((await second).before).toBe(1);
    });

    it("a stop during an approval says what the approval put in use", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      await submit(me, text(n, "two"));
      await approve(n, 1);
      const approving = held((trx) => approveSkill(trx, owner, [], n, 2));
      await delay(50);
      const stopped = held((trx) => withdrawSkill(trx, owner, [], n));
      await approving;
      expect(await stopped).toEqual({ version: 2 });
    });

    it("a shipped skill is in use with no row, an owner can stop it, and version 0 brings it back", async () => {
      const n = fresh();
      const shipped = [shippedText(n)];
      expect(await bodyInUse(n, shipped)).toBe(`Shipped ${n}.`);
      expect((await inUse(shipped)).find((s) => s.name === n)?.version).toBe(0);
      expect(await withdraw(n, shipped)).toEqual({ version: 0 });
      expect(await bodyInUse(n, shipped)).toBeUndefined();
      const { now, before } = await approve(n, 0, shipped);
      expect(before).toBeNull();
      expect(now.version).toBe(0);
      expect(await bodyInUse(n, shipped)).toBe(`Shipped ${n}.`);
      expect((await rowOf(n))?.state).toBe("shipped");
    });

    it("a version of a name the release ships replaces the shipped text when approved", async () => {
      const me = await person("owner");
      const n = fresh();
      const shipped = [shippedText(n)];
      await submit(me, text(n, "mine"));
      expect(await bodyInUse(n, shipped)).toBe(`Shipped ${n}.`);
      await approve(n, 1, shipped);
      expect(await bodyInUse(n, shipped)).toBe("mine");
    });

    it("approving a version that does not exist is not found", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      await expect(approve(n, 2)).rejects.toBeInstanceOf(NotFoundError);
      await expect(approve(fresh(), 1)).rejects.toBeInstanceOf(NotFoundError);
    });

    it("version 0 of a name the release does not ship is not found, and writes no row", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n));
      await expect(approve(n, 0)).rejects.toBeInstanceOf(NotFoundError);
      expect(await rowOf(n)).toBeUndefined();
    });

    it("stopping a name with nothing in use is not found", async () => {
      const me = await person("owner");
      const waiting = fresh();
      await submit(me, text(waiting));
      await expect(withdraw(waiting)).rejects.toBeInstanceOf(NotFoundError);
      expect(await rowOf(waiting)).toBeUndefined();
      const twice = fresh();
      await submit(me, text(twice));
      await approve(twice, 1);
      await withdraw(twice);
      await expect(withdraw(twice)).rejects.toBeInstanceOf(NotFoundError);
    });

    it("each bad input is refused by its field", async () => {
      const me = await person("owner");
      const n = fresh();
      const bad: [Partial<SkillText>, SkillInputError["field"]][] = [
        [{ name: "Grill-me" }, "name"],
        [{ name: "a".repeat(65) }, "name"],
        [{ description: "one\ntwo" }, "description"],
        [{ description: "one\u0085two" }, "description"],
        [{ description: "one two" }, "description"],
        [{ description: "one two" }, "description"],
        [{ description: "" }, "description"],
        [{ description: "d".repeat(1025) }, "description"],
        [{ body: "b".repeat(65_537) }, "body"],
      ];
      for (const [change, f] of bad) {
        const t = { ...text(n), ...change };
        expect(() => checkSkillText(t)).toThrow(SkillInputError);
        await expect(submit(me, t)).rejects.toEqual(field(f));
      }
      expect(await versionCount(n)).toBe(0);
      // The limits themselves are accepted.
      checkSkillText({
        ...text("a".repeat(64)),
        description: "d".repeat(SKILL_LIMITS.description),
        body: "b".repeat(SKILL_LIMITS.bodyBytes),
      });
    });

    it("a stop and a step back make no approved version wait again", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n, "one"));
      await submit(me, text(n, "two"));
      await approve(n, 1);
      await approve(n, 2);
      await approve(n, 1);
      expect((await summary(n))?.waiting).toBe(0);
      await withdraw(n);
      expect((await summary(n))?.waiting).toBe(0);
      await submit(me, text(n, "three"));
      expect((await summary(n))?.waiting).toBe(1);

      const s = fresh();
      const shipped = [shippedText(s)];
      await submit(me, text(s, "one"));
      await submit(me, text(s, "two"));
      await approve(s, 2, shipped);
      await approve(s, 0, shipped);
      expect(await summary(s, shipped)).toMatchObject({
        state: "shipped",
        inUse: 0,
        waiting: 0,
      });
    });

    it("an author's sixth waiting version is refused, and an approval frees a place", async () => {
      const e = await person("editor");
      const names = Array.from({ length: 5 }, fresh);
      for (const n of names) await submit(e, text(n));
      await expect(submit(e, text(fresh()))).rejects.toEqual(field("waiting"));
      const other = await person("editor");
      await submit(other, text(fresh()));
      await approve(names[0] ?? "", 1);
      await submit(e, text(fresh()));
    });

    it("a refused version no longer waits and no longer counts toward its author's five", async () => {
      const e = await person("editor");
      const n = fresh();
      for (const b of ["one", "two", "three"]) await submit(e, text(n, b));
      await submit(e, text(fresh()));
      await submit(e, text(fresh()));
      await expect(submit(e, text(fresh()))).rejects.toEqual(field("waiting"));
      expect((await refuse(n, 3)).version).toBe(3);
      expect((await summary(n))?.waiting).toBe(0);
      await submit(e, text(fresh()));
    });

    it("refusing leaves the version in use unchanged", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n, "one"));
      await approve(n, 1);
      await submit(me, text(n, "two"));
      await refuse(n, 2);
      expect(await bodyInUse(n)).toBe("one");

      const s = fresh();
      const shipped = [shippedText(s)];
      await submit(me, text(s, "one"));
      await refuse(s, 1, shipped);
      expect(await bodyInUse(s, shipped)).toBe(`Shipped ${s}.`);

      const fresher = fresh();
      await submit(me, text(fresher));
      await refuse(fresher, 1);
      expect(await bodyInUse(fresher)).toBeUndefined();
    });

    it("only an owner refuses", async () => {
      const e = await person("editor");
      const adm = await person("admin");
      const n = fresh();
      await submit(e, text(n));
      for (const a of [e, adm]) {
        await expect(refuse(n, 1, [], a)).rejects.toBeInstanceOf(
          ForbiddenError,
        );
      }
      expect(await rowOf(n)).toBeUndefined();
      expect((await summary(n))?.waiting).toBe(1);
    });

    it("refusing a version that does not wait is not found", async () => {
      const me = await person("owner");
      const n = fresh();
      for (const b of ["one", "two", "three"]) await submit(me, text(n, b));
      await approve(n, 1);
      await expect(refuse(n, 1)).rejects.toBeInstanceOf(NotFoundError);
      await refuse(n, 3);
      await expect(refuse(n, 2)).rejects.toBeInstanceOf(NotFoundError);
      await expect(refuse(n, 4)).rejects.toBeInstanceOf(NotFoundError);
    });

    it("getSkillVersion gives a sent version and the shipped text", async () => {
      const me = await person("owner");
      const n = fresh();
      await submit(me, text(n, "one"));
      const shipped = [shippedText(n)];
      const one = await as(owner, (trx) => getSkillVersion(trx, shipped, n, 1));
      expect(one).toMatchObject({ body: "one", authorId: me.userId });
      const zero = await as(owner, (trx) =>
        getSkillVersion(trx, shipped, n, 0),
      );
      expect(zero).toMatchObject({ version: 0, authorId: null });
      expect(zero).not.toHaveProperty("kit");
    });

    // Last, because they leave 50 names in use.
    it("the fifty-first name is refused when an owner approves it, not when it is sent", async () => {
      const shipped = [shippedText(fresh()), shippedText(fresh())];
      await fillTo(SKILL_LIMITS.names, shipped);
      const e = await person("editor");
      const extra = fresh();
      expect(await submit(e, text(extra))).toEqual({ name: extra, version: 1 });
      await expect(approve(extra, 1, shipped)).rejects.toEqual(field("names"));
      const old = shipped[0]?.name ?? "";
      await submit(e, text(old, "new"));
      await approve(old, 1, shipped);
      expect(await bodyInUse(old, shipped)).toBe("new");
    });

    it("a stopped name frees its place, and approving it again takes it back", async () => {
      const shipped = [shippedText(fresh())];
      await fillTo(SKILL_LIMITS.names, shipped);
      const e = await person("editor");
      const extra = fresh();
      await submit(e, text(extra));
      await expect(approve(extra, 1, shipped)).rejects.toEqual(field("names"));
      const stopped = shipped[0]?.name ?? "";
      await withdraw(stopped, shipped);
      await approve(extra, 1, shipped);
      await expect(approve(stopped, 0, shipped)).rejects.toEqual(
        field("names"),
      );
    });

    it("a shipped text a later release drops frees its place", async () => {
      const dropped = shippedText(fresh());
      await fillTo(SKILL_LIMITS.names, [dropped]);
      await approve(dropped.name, 0, [dropped]);
      const e = await person("editor");
      const extra = fresh();
      await submit(e, text(extra));
      await expect(approve(extra, 1, [dropped])).rejects.toEqual(
        field("names"),
      );
      await approve(extra, 1, []);
      expect(await bodyInUse(extra)).toBeDefined();
    });

    it("a database at 0011 that holds a note takes 0012", async () => {
      const superUrl = testEnv("TEST_PG_URL");
      const pg =
        ctx.config.engine === "postgres" && superUrl
          ? await createTestDatabase(superUrl)
          : undefined;
      const config: Config = pg
        ? { ...ctx.config, ...pg.config }
        : { ...ctx.config, pgliteDir: `memory://${randomUUID()}` };
      // On PGlite, opened first so migrate shares the in-memory instance.
      const db = pg === undefined ? await openDatabase(config) : undefined;
      try {
        const opts = { authMigrations: seedOwner };
        await migrate(config, { ...opts, until: "0011_assistant_notice" });
        const older = db ?? (await openDatabase(config));
        const note = await withUser(older, owner.userId, (trx) =>
          createNote(
            trx,
            owner,
            { scope: "org" },
            {
              path: "context/about-business.md",
              title: "About",
              body: "We make things.",
            },
          ),
        );
        if (db === undefined) await older.close();
        await migrate(config, opts);
        const after = db ?? (await openDatabase(config));
        try {
          const read = await withUser(after, owner.userId, (trx) =>
            getNote(trx, owner, note.id),
          );
          expect(read.body).toBe("We make things.");
          const shipped = [shippedText("grill-me")];
          const used = await withUser(after, owner.userId, (trx) =>
            skillsInUse(trx, shipped),
          );
          expect(used.map((s) => s.name)).toEqual(["grill-me"]);
          // As aios_app, the role /readyz reads it as.
          const done = await asRawApp(
            after,
            sql`select 1 from public.aios_migrations where name = ${latestMigration}`,
          );
          expect(done.rows).toHaveLength(1);
        } finally {
          if (db === undefined) await after.close();
        }
      } finally {
        await db?.close();
        await pg?.drop();
      }
    }, 60_000);
  },
  { authMigrations: seedOwner },
);

const version = (
  name: string,
  over: Partial<SkillVersion> = {},
): SkillVersion => ({
  ...text(name),
  version: 1,
  authorId: "a",
  createdAt: new Date(0),
  ...over,
});

it("skillSet leaves out a personal skill without personal notes, and an org-writers skill for a member", () => {
  const all = [
    version("open"),
    version("mine", { personal: true }),
    version("org", { audience: "org-writers" }),
  ];
  const names = (a: Actor, personal: boolean) =>
    skillSet(all, a, personal).skills.map((s) => s.name);
  const editor = actorOf("e", "editor");
  const member = actorOf("m", "member");
  expect(names(editor, true)).toEqual(["mine", "open", "org"]);
  expect(names(editor, false)).toEqual(["open", "org"]);
  expect(names(member, true)).toEqual(["mine", "open"]);
  expect(names(member, false)).toEqual(["open"]);
});

it("the digest changes with a body, a description or a version, and not with the reader", () => {
  const digest = (s: SkillVersion[], a = owner) => skillSet(s, a, true).digest;
  const base = digest([version("a"), version("b")]);
  expect(base).toMatch(/^[0-9a-f]{16}$/);
  expect(digest([version("b"), version("a")])).toBe(base);
  expect(digest([version("a"), version("b")], actorOf("x", "member"))).toBe(
    base,
  );
  expect(digest([version("a", { body: "x" }), version("b")])).not.toBe(base);
  expect(digest([version("a", { description: "x" }), version("b")])).not.toBe(
    base,
  );
  expect(digest([version("a", { version: 2 }), version("b")])).not.toBe(base);
});

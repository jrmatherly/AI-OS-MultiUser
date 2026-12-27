import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { beforeAll, expect, it } from "vitest";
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
  type ScheduleSettings,
  scheduleSettings,
  setScheduleSettings,
} from "../schedules/settings.js";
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
  type BudgetInputError,
  backgroundStanding,
  DEFAULT_LIMIT,
  listLimits,
  listPrices,
  MAX_MICROS,
  monthOf,
  monthRange,
  recordUsage,
  removePrice,
  setLimit,
  setPrice,
  standing,
  usageByMonth,
} from "./budget.js";
import { type Rates, type Served, SHIPPED_PRICES } from "./prices.js";

type Role = Actor["orgRole"];

const actorOf = (userId: string, orgRole: Role): Actor => ({
  userId,
  sessionId: `s-${userId}`,
  orgRole,
  teamIds: [],
});

const own = actorOf("own", "owner");
const adm = actorOf("adm", "admin");
const ed = actorOf("ed", "editor");
const alice = actorOf("alice", "member");
const bob = actorOf("bob", "member");

// Idempotent, because a second migrate runs the auth statements again.
const seedMembers = async () => [
  ...(await stubAuthTables()),
  ...[own, adm, ed, alice, bob].flatMap((a) => [
    `insert into auth."user" (id, email) values ('${a.userId}', '${a.userId}@example.com')
       on conflict do nothing`,
    `insert into auth.member (id, "organizationId", "userId", role) values
       ('m-${a.userId}', 'o1', '${a.userId}', '${a.orgRole}') on conflict do nothing`,
  ]),
];

// Priced in beforeAll at one micro-dollar an input token.
const UNIT = "t-unit";

const served = (input: number, model: string | null = UNIT): Served => ({
  model,
  tokens: { input, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 },
  fast: false,
  usInference: false,
  webSearches: 0,
});

const rates = (n: number): Rates => ({
  input: n,
  output: n,
  cacheRead: n,
  cacheWrite5m: n,
  cacheWrite1h: n,
});

const at = (iso: string) => Date.parse(iso);

const field = (f: BudgetInputError["field"]) =>
  expect.objectContaining({ field: f });

const settle = (p: Promise<unknown>) =>
  p.then(
    (r) => r,
    () => "refused",
  );

forEachEngine(
  "budget",
  (ctx) => {
    const as = <T>(a: Actor, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, a.userId, fn);

    /** A new member of the organization, so their spend starts at nothing. */
    const person = async (role: Role = "member") => {
      const id = `u-${randomUUID()}`;
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          values (${`m-${id}`}, 'o1', ${id}, ${role})`,
      );
      return actorOf(id, role);
    };

    const record = (
      a: Actor,
      s: Served,
      now: number,
      opts: { runId?: string; estimated?: boolean; background?: boolean } = {},
    ) =>
      as(a, (trx) =>
        recordUsage(
          trx,
          {
            userId: a.userId,
            runId: opts.runId ?? randomUUID(),
            served: s,
            estimated: opts.estimated ?? false,
            background: opts.background,
          },
          now,
        ),
      );

    const limit = (userId: string, l: number | null, by = own) =>
      as(by, (trx) => setLimit(trx, by, userId, l));

    const reached = async (userId: string) =>
      (
        await asOwner(
          ctx.db,
          sql<{ data: string }>`select data::text as data from app.audit_log
            where type = 'budget.reached' and subject_id = ${userId}
            order by seq`,
        )
      ).rows.map((r) => JSON.parse(r.data));

    const NOW = at("2026-12-05T12:00:00Z");

    beforeAll(async () => {
      await as(own, (trx) =>
        setPrice(trx, own, { model: UNIT, ...rates(1_000_000) }),
      );
    });

    it("a row is recorded for the person and the run at today's price, and a later price does not change it", async () => {
      const p = await person();
      const model = `t-${randomUUID().slice(0, 8)}`;
      await as(own, (trx) =>
        setPrice(trx, own, { model, ...rates(2_000_000) }),
      );
      const runId = randomUUID();
      const after = await record(p, served(1_000, model), NOW, { runId });
      expect(after.spent).toBe(2_000);
      const row = async () =>
        (
          await asOwner(
            ctx.db,
            sql<{
              user_id: string;
              run_id: string;
              model: string;
              cost: string;
              input: string;
            }>`select user_id, run_id, model, cost_micros::text as cost,
                input_tokens::text as input
              from app.assistant_usage where user_id = ${p.userId}`,
          )
        ).rows;
      expect(await row()).toEqual([
        {
          user_id: p.userId,
          run_id: runId,
          model,
          cost: "2000",
          input: "1000",
        },
      ]);
      await as(own, (trx) =>
        setPrice(trx, own, { model, ...rates(9_000_000) }),
      );
      expect((await row())[0]?.cost).toBe("2000");
      expect((await as(p, (trx) => standing(trx, p.userId, NOW))).spent).toBe(
        2_000,
      );
    });

    it("a person reads their own rows, an administrator everyone's, and a member nobody else's", async () => {
      const now = at("2030-01-10T00:00:00Z");
      const month = monthOf(now);
      await record(alice, served(100), now);
      await record(bob, served(200), now);
      const people = async (a: Actor) =>
        (await as(a, (trx) => usageByMonth(trx, month))).people
          .map((x) => [x.userId, x.spent])
          .sort();
      expect(await people(alice)).toEqual([["alice", 100]]);
      expect(await people(bob)).toEqual([["bob", 200]]);
      expect(await people(adm)).toEqual([
        ["alice", 100],
        ["bob", 200],
      ]);
      expect(await people(own)).toEqual([
        ["alice", 100],
        ["bob", 200],
      ]);
      expect(await people(ed)).toEqual([]);
      const spentOf = (a: Actor, userId: string) =>
        as(a, async (trx) => (await standing(trx, userId, now)).spent);
      expect(await spentOf(bob, "alice")).toBe(0);
      expect(await spentOf(alice, "alice")).toBe(100);
      expect(await spentOf(adm, "alice")).toBe(100);
    });

    it("the database refuses a usage row for someone else, and any change to a row", async () => {
      const values = {
        user_id: alice.userId,
        run_id: randomUUID(),
        at: new Date(NOW),
        model: UNIT,
        input_tokens: 1,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_5m_tokens: 0,
        cache_write_1h_tokens: 0,
        cost_micros: 1,
        estimated: false,
      };
      expect(
        await settle(
          as(bob, (trx) =>
            trx.insertInto("app.assistant_usage").values(values).execute(),
          ),
        ),
      ).toBe("refused");
      await as(alice, (trx) =>
        trx.insertInto("app.assistant_usage").values(values).execute(),
      );
      expect(
        await settle(
          as(own, (trx) =>
            trx
              .updateTable("app.assistant_usage")
              .set({ cost_micros: 0 })
              .where("user_id", "=", alice.userId)
              .execute(),
          ),
        ),
      ).toBe("refused");
      expect(
        await settle(
          as(own, (trx) =>
            trx
              .deleteFrom("app.assistant_usage")
              .where("user_id", "=", alice.userId)
              .execute(),
          ),
        ),
      ).toBe("refused");
    });

    it("with no limit anywhere the standing has none, the default applies to everyone, a person's own limit wins, and removing it brings the default back", async () => {
      const p = await person();
      const read = () => as(p, (trx) => standing(trx, p.userId, NOW));
      expect(await read()).toMatchObject({ limit: null, own: false });
      try {
        expect(await limit(DEFAULT_LIMIT, 5_000)).toEqual({ before: null });
        expect(await read()).toMatchObject({ limit: 5_000, own: false });
        expect(await limit(p.userId, 7_000)).toEqual({ before: null });
        expect(await read()).toMatchObject({ limit: 7_000, own: true });
        expect(await limit(p.userId, null)).toEqual({ before: 7_000 });
        expect(await read()).toMatchObject({ limit: 5_000, own: false });
      } finally {
        await limit(DEFAULT_LIMIT, null);
      }
      expect(await read()).toMatchObject({ limit: null, own: false });
    });

    it("only an owner or an administrator sets a limit or a price, in code and in the database", async () => {
      const p = await person();
      await expect(
        as(ed, (trx) => setLimit(trx, ed, p.userId, 1)),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        as(ed, (trx) => setPrice(trx, ed, { model: "e", ...rates(1) })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(await limit(p.userId, 3_000, adm)).toEqual({ before: null });

      const zero = (r: unknown) =>
        r === "refused" ||
        Number(
          (r as { numUpdatedRows?: bigint; numDeletedRows?: bigint })
            .numUpdatedRows ?? (r as { numDeletedRows: bigint }).numDeletedRows,
        ) === 0;
      expect(
        await settle(
          as(ed, (trx) =>
            trx
              .insertInto("app.assistant_limits")
              .values({
                user_id: ed.userId,
                limit_micros: 1,
                set_by: ed.userId,
              })
              .execute(),
          ),
        ),
      ).toBe("refused");
      expect(
        zero(
          await settle(
            as(ed, (trx) =>
              trx
                .updateTable("app.assistant_limits")
                .set({ limit_micros: 1, set_by: ed.userId })
                .where("user_id", "=", p.userId)
                .executeTakeFirst(),
            ),
          ),
        ),
      ).toBe(true);
      expect(
        zero(
          await settle(
            as(ed, (trx) =>
              trx
                .deleteFrom("app.assistant_limits")
                .where("user_id", "=", p.userId)
                .executeTakeFirst(),
            ),
          ),
        ),
      ).toBe(true);
      expect((await as(p, (trx) => standing(trx, p.userId, NOW))).limit).toBe(
        3_000,
      );

      const price = {
        input_micros: 0,
        output_micros: 0,
        cache_read_micros: 0,
        cache_write_5m_micros: 0,
        cache_write_1h_micros: 0,
        set_by: ed.userId,
      };
      expect(
        await settle(
          as(ed, (trx) =>
            trx
              .insertInto("app.model_prices")
              .values({ model: "e", ...price })
              .execute(),
          ),
        ),
      ).toBe("refused");
      expect(
        zero(
          await settle(
            as(ed, (trx) =>
              trx
                .updateTable("app.model_prices")
                .set(price)
                .where("model", "=", UNIT)
                .executeTakeFirst(),
            ),
          ),
        ),
      ).toBe(true);
      expect(
        zero(
          await settle(
            as(ed, (trx) =>
              trx
                .deleteFrom("app.model_prices")
                .where("model", "=", UNIT)
                .executeTakeFirst(),
            ),
          ),
        ),
      ).toBe(true);
      const q = await record(p, served(5), NOW);
      expect(q.spent).toBe(5);
    });

    it("spend counts within the UTC month", async () => {
      const p = await person();
      const last = at("2026-12-31T23:59:59Z");
      const first = at("2027-01-01T00:00:00Z");
      await record(p, served(10), last);
      await record(p, served(20), first);
      const a = await as(p, (trx) => standing(trx, p.userId, last));
      expect(a).toMatchObject({ month: "2026-12", spent: 10 });
      expect(a.resetsAt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
      const b = await as(p, (trx) => standing(trx, p.userId, first));
      expect(b).toMatchObject({ month: "2027-01", spent: 20 });
      expect(monthRange("2027-01")?.start.toISOString()).toBe(
        "2027-01-01T00:00:00.000Z",
      );
      expect(monthRange("2027-13")).toBeUndefined();
      expect(monthRange("27-01")).toBeUndefined();
    });

    it("reaching the limit writes one budget.reached row, at the crossing and not again", async () => {
      const p = await person();
      await limit(p.userId, 10_000);
      await record(p, served(6_000), NOW);
      expect(await reached(p.userId)).toEqual([]);
      const after = await record(p, served(6_000), NOW);
      expect(after).toMatchObject({ spent: 12_000, limit: 10_000, own: true });
      expect(await reached(p.userId)).toEqual([
        { month: "2026-12", limit: 10_000, spent: 12_000 },
      ]);
      await record(p, served(1), NOW);
      expect(await reached(p.userId)).toHaveLength(1);
    });

    it("a row recorded while another for the same person is not yet committed waits for it, and one budget.reached row is written", async () => {
      const p = await person();
      await limit(p.userId, 10_000);
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let recorded = () => {};
      const firstIn = new Promise<void>((r) => {
        recorded = r;
      });
      const first = as(p, async (trx) => {
        await recordUsage(
          trx,
          {
            userId: p.userId,
            runId: randomUUID(),
            served: served(6_000),
            estimated: false,
          },
          NOW,
        );
        recorded();
        await gate;
      });
      await firstIn;
      let done = false;
      const second = record(p, served(6_000), NOW).then((s) => {
        done = true;
        return s;
      });
      await delay(200);
      expect(done).toBe(false);
      release();
      await first;
      expect((await second).spent).toBe(12_000);
      expect(await reached(p.userId)).toEqual([
        { month: "2026-12", limit: 10_000, spent: 12_000 },
      ]);
    });

    it("a scheduled run is held by the first limit it reaches, and none reads as unlimited when unset", async () => {
      const p = await person();
      const runId = randomUUID();
      const set = (over: Partial<ScheduleSettings> = {}) =>
        as(own, async (trx) =>
          setScheduleSettings(
            trx,
            own,
            {
              stopped: false,
              monthLimit: 1_000,
              runLimit: 100,
              keepDays: 30,
              ...over,
            },
            await scheduleSettings(trx),
            NOW,
          ),
        );
      const reaches = (now = NOW, run = runId) =>
        as(p, (trx) => backgroundStanding(trx, p.userId, run, now));
      const background = true;

      expect(await reaches()).toBe("background");
      await set();
      expect(await reaches()).toBeNull();

      // A chat's rows count toward the person's own limit alone.
      await record(p, served(5_000), NOW);
      await record(p, served(99), NOW, { runId, background });
      expect(await reaches()).toBeNull();
      await record(p, served(1), NOW, { runId, background });
      expect(await reaches()).toBe("run");
      expect(await reaches(NOW, randomUUID())).toBeNull();

      await record(p, served(899), NOW, { background });
      expect(await reaches(NOW, randomUUID())).toBeNull();
      await record(p, served(1), NOW, { background });
      expect(await reaches()).toBe("background");
      await limit(p.userId, 6_001);
      expect(await reaches()).toBe("background");
      await limit(p.userId, 6_000);
      expect(await reaches()).toBe("month");
      await set({ stopped: true });
      expect(await reaches()).toBe("stopped");

      // A run that goes on past the month's end keeps what it spent before.
      await set();
      const last = at("2026-12-31T23:50:00Z");
      const over = randomUUID();
      await record(p, served(100), last, { runId: over, background });
      await record(p, served(900), last, { background });
      const next = at("2027-01-01T00:10:00Z");
      expect(await reaches(next, over)).toBe("run");
      expect(await reaches(next, randomUUID())).toBeNull();
      expect(
        await as(bob, (trx) => backgroundStanding(trx, "bob", over, next)),
      ).toBeNull();
    });

    it("a limit lowered below what is spent writes no budget.reached row", async () => {
      const p = await person();
      await limit(p.userId, 10_000);
      await record(p, served(6_000), NOW);
      await limit(p.userId, 5_000);
      await record(p, served(1), NOW);
      expect(await reached(p.userId)).toEqual([]);
    });

    it("usage by month sums each person's rows, counts their answers by run, counts the estimated rows, and names the models with no price of their own", async () => {
      const now = at("2031-03-15T00:00:00Z");
      const p = await person();
      const r1 = randomUUID();
      const tokens = (s: Served, more: Partial<Served["tokens"]>): Served => ({
        ...s,
        tokens: { ...s.tokens, ...more },
      });
      await record(p, tokens(served(100), { output: 1 }), now, { runId: r1 });
      await record(p, served(200), now, { runId: r1, estimated: true });
      await record(p, served(0, "claude-sonnet-5-5"), now);
      await record(p, served(0, "unknown-z"), now);
      await record(p, served(0, "unknown-a"), now);
      await record(p, served(0, "us.anthropic.claude-haiku-5-5"), now);
      await record(p, served(0, null), now);
      const u = await as(adm, (trx) => usageByMonth(trx, monthOf(now)));
      const mine = u.people.find((x) => x.userId === p.userId);
      expect(mine).toMatchObject({
        answers: 6,
        estimated: 1,
        tokens: {
          input: 300,
          output: 1,
          cacheRead: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
      });
      // 300 at a micro-dollar each, one output token, and five rows at nothing.
      expect(mine?.spent).toBe(301);
      expect(u.unpriced).toEqual(["unknown-a", "unknown-z"]);
    });

    it("an own price replaces the shipped row in the list, the default lists last, and removing it brings the shipped row back; removing a price that is not there is NotFound", async () => {
      const name = "claude-haiku-4-5";
      const shippedRow = SHIPPED_PRICES.find((p) => p.model === name);
      const list = () => as(adm, (trx) => listPrices(trx));
      const remove = (model: string, a: Actor = adm) =>
        as(a, (trx) => removePrice(trx, a, model));
      try {
        await as(adm, (trx) =>
          setPrice(trx, adm, { model: name, ...rates(3) }),
        );
        await as(adm, (trx) => setPrice(trx, adm, { model: "", ...rates(4) }));
        const set = await list();
        expect(set.filter((p) => p.model === name)).toEqual([
          { model: name, ...rates(3), shipped: false },
        ]);
        expect(set.at(-1)).toEqual({ model: "", ...rates(4), shipped: false });
        const names = set.map((p) => p.model);
        expect(names.slice(0, -1)).toEqual(names.slice(0, -1).sort());
        expect(names).toContain(UNIT);
        for (const p of SHIPPED_PRICES) expect(names).toContain(p.model);
        await expect(remove(name, ed)).rejects.toBeInstanceOf(ForbiddenError);
        await remove(name);
        await remove("");
        const back = await list();
        expect(back.filter((p) => p.model === name)).toEqual([
          { ...shippedRow, shipped: true },
        ]);
        expect(back.at(-1)).toMatchObject({ model: "", shipped: true });
        await expect(remove(name)).rejects.toBeInstanceOf(NotFoundError);
      } finally {
        await remove(name).catch(() => {});
        await remove("").catch(() => {});
      }
    });

    it("the limits list holds the default's row, and a member sees only their own and the default", async () => {
      const p = await person();
      try {
        await limit(DEFAULT_LIMIT, 4_000);
        await limit(p.userId, 6_000);
        const all = await as(adm, (trx) => listLimits(trx));
        expect(all).toEqual(
          expect.arrayContaining([
            { userId: DEFAULT_LIMIT, limit: 4_000 },
            { userId: p.userId, limit: 6_000 },
          ]),
        );
        expect(await as(p, (trx) => listLimits(trx))).toEqual([
          { userId: DEFAULT_LIMIT, limit: 4_000 },
          { userId: p.userId, limit: 6_000 },
        ]);
        expect(await as(bob, (trx) => listLimits(trx))).toEqual([
          { userId: DEFAULT_LIMIT, limit: 4_000 },
        ]);
      } finally {
        await limit(DEFAULT_LIMIT, null);
      }
    });

    it("each bad input is refused by its field", async () => {
      for (const bad of [-1, 1.5, MAX_MICROS + 1]) {
        await expect(limit(alice.userId, bad)).rejects.toEqual(field("limit"));
      }
      const set = (p: Rates & { model: string }) =>
        as(own, (trx) => setPrice(trx, own, p));
      await expect(
        set({ model: "x", ...rates(1), cacheWrite1h: -1 }),
      ).rejects.toEqual(field("cacheWrite1h"));
      await expect(set({ model: "a\nb", ...rates(1) })).rejects.toEqual(
        field("model"),
      );
      await expect(
        set({ model: "m".repeat(201), ...rates(1) }),
      ).rejects.toEqual(field("model"));
      await expect(limit(alice.userId, MAX_MICROS)).resolves.toBeDefined();
      await limit(alice.userId, null);
    });

    it("a database at 0012 that holds a note takes 0013", async () => {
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
        const opts = { authMigrations: seedMembers };
        await migrate(config, { ...opts, until: "0012_skills" });
        const older = db ?? (await openDatabase(config));
        const note = await withUser(older, own.userId, (trx) =>
          createNote(
            trx,
            own,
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
          const read = await withUser(after, own.userId, (trx) =>
            getNote(trx, own, note.id),
          );
          expect(read.body).toBe("We make things.");
          const s = await withUser(after, own.userId, (trx) =>
            standing(trx, own.userId, NOW),
          );
          expect(s).toMatchObject({ spent: 0, limit: null });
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
  { authMigrations: seedMembers },
);

it("a month before the year 100 starts in that year, not in the 1900s", () => {
  const r = monthRange("0050-01");
  expect(r?.start.getUTCFullYear()).toBe(50);
  expect(r?.end.toISOString()).toBe("0050-02-01T00:00:00.000Z");
  expect(monthOf(r?.start.getTime() ?? 0).month).toBe("0050-01");
});

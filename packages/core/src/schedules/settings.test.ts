import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { beforeEach, expect, it } from "vitest";
import { MAX_MICROS, recordUsage, setPrice } from "../budget/budget.js";
import { type Tx, withUser } from "../db/tx.js";
import { ForbiddenError } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import {
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import { createSchedule, getSchedule, pauseSchedule } from "./schedules.js";
import {
  type ScheduleSettings,
  StaleSettingsError,
  scheduleSettings,
  schedulesOverview,
  setScheduleSettings,
} from "./settings.js";

const actorOf = (userId: string, orgRole: Actor["orgRole"]): Actor => ({
  userId,
  sessionId: `s-${userId}`,
  orgRole,
  teamIds: [],
});
const own = actorOf("own", "owner");
const adm = actorOf("adm", "admin");
const ed = actorOf("ed", "editor");
const alice = actorOf("alice", "member");

const seedMembers = async () => [
  ...(await stubAuthTables()),
  ...[own, adm, ed, alice].map(
    (
      a,
    ) => `insert into auth.member (id, "organizationId", "userId", role) values
      ('m-${a.userId}', 'o1', '${a.userId}', '${a.orgRole}') on conflict do nothing`,
  ),
];

const pepper = Buffer.alloc(32, 7);
/** A Friday, 07:00 in New York. */
const NOW = Date.parse("2027-01-15T12:00:00Z");
const HOUR = 3_600_000;
const SHIPPED: ScheduleSettings = {
  stopped: false,
  monthLimit: null,
  runLimit: 1_000_000,
  keepDays: 30,
};

forEachEngine(
  "schedule settings",
  (ctx) => {
    const as = <T>(a: Actor, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, a.userId, fn);
    const set = (a: Actor, over: Partial<ScheduleSettings>, now = NOW) =>
      as(a, async (trx) =>
        setScheduleSettings(
          trx,
          a,
          { ...SHIPPED, ...over },
          await scheduleSettings(trx),
          now,
        ),
      );
    const make = (name: string, now = NOW) =>
      as(alice, (trx) =>
        createSchedule(
          trx,
          pepper,
          alice.userId,
          {
            name,
            prompt: name,
            mail: true,
            personal: false,
            at: "07:00",
            days: [1, 2, 3, 4, 5, 6, 7],
            zone: "America/New_York",
          },
          now,
        ),
      );

    beforeEach(async () => {
      await asOwner(ctx.db, sql`delete from app.schedules`);
      await asOwner(
        ctx.db,
        sql`update app.schedule_settings set stopped = false,
          month_micros = null, run_micros = 1000000, keep_days = 30`,
      );
    });

    it("an administrator changes the settings, and any signed-in person reads them", async () => {
      expect(await as(alice, scheduleSettings)).toEqual(SHIPPED);
      const next = {
        stopped: true,
        monthLimit: MAX_MICROS,
        runLimit: 0,
        keepDays: 1,
      };
      expect(await set(adm, next)).toEqual({ before: SHIPPED });
      expect(await as(alice, scheduleSettings)).toEqual(next);
      expect(await set(own, {})).toEqual({ before: next });
      const by = await asOwner(
        ctx.db,
        sql`select set_by from app.schedule_settings`,
      );
      expect(by.rows).toEqual([{ set_by: "own" }]);
    });

    it("a save on settings that have changed is refused and changes nothing", async () => {
      const save = (next: ScheduleSettings, was: ScheduleSettings) =>
        as(adm, (trx) => setScheduleSettings(trx, adm, next, was, NOW));
      for (const change of [
        { stopped: true },
        { monthLimit: 5 },
        { runLimit: 5 },
        { keepDays: 7 },
      ]) {
        const first = { ...SHIPPED, ...change };
        await save(first, SHIPPED);
        await expect(
          save({ ...SHIPPED, monthLimit: 9 }, SHIPPED),
        ).rejects.toBeInstanceOf(StaleSettingsError);
        expect(await as(alice, scheduleSettings)).toEqual(first);
        await save(SHIPPED, first);
      }
    });

    it("a member and an editor cannot change the settings or read the overview, and the overview holds no sealed column", async () => {
      await make("Brief");
      for (const a of [alice, ed]) {
        await expect(set(a, { stopped: true })).rejects.toBeInstanceOf(
          ForbiddenError,
        );
        // Around the check in code: the policy, and the function's own test.
        await expect(
          as(a, (trx) =>
            setScheduleSettings(
              trx,
              { ...a, orgRole: "owner" },
              { ...SHIPPED, stopped: true },
              SHIPPED,
              NOW,
            ),
          ),
        ).rejects.toBeInstanceOf(ForbiddenError);
        await expect(
          as(a, (trx) => schedulesOverview(trx, NOW)),
        ).rejects.toBeInstanceOf(ForbiddenError);
        await expect(
          as(a, (trx) =>
            sql`select app.schedules_skip_missed(${new Date(NOW)})`.execute(
              trx,
            ),
          ),
        ).rejects.toMatchObject({ code: "AIO03" });
      }
      // An administrator signs a change with their own id.
      await expect(
        as(adm, (trx) =>
          sql`update app.schedule_settings set stopped = true, set_by = 'own'`.execute(
            trx,
          ),
        ),
      ).rejects.toMatchObject({ code: "42501" });
      expect(await as(alice, scheduleSettings)).toEqual(SHIPPED);

      const columns = await as(adm, async (trx) =>
        Object.keys(
          (
            await sql<object>`select * from app.schedules_overview(${new Date(0)}, ${new Date(NOW)})`.execute(
              trx,
            )
          ).rows[0] ?? {},
        ),
      );
      expect(columns).toEqual([
        "id",
        "user_id",
        "at_time",
        "days",
        "zone",
        "paused",
        "next_due_at",
        "last_outcome",
        "last_reason",
        "last_ended_at",
        "spent",
      ]);
    });

    it("the overview gives each schedule's owner, time, state, last run and cost this month", async () => {
      const s = await make("Brief");
      const other = await make("Other");
      await as(alice, (trx) => pauseSchedule(trx, "alice", other.id));
      const run = async (endedAt: number, outcome: string, reason?: string) => {
        const id = randomUUID();
        await asOwner(
          ctx.db,
          sql`insert into app.schedule_runs
              (id, schedule_id, user_id, kind, due_at, claimed_at, boot, ended_at, outcome, reason)
            values (${id}, ${s.id}, 'alice', 'due', ${new Date(endedAt)}, ${new Date(endedAt)},
              ${randomUUID()}, ${new Date(endedAt)}, ${outcome}, ${reason ?? null})`,
        );
        return id;
      };
      const failed = await run(NOW - HOUR, "failed", "MODEL");
      const done = await run(NOW - 2 * HOUR, "done");
      await as(own, (trx) =>
        setPrice(trx, own, {
          model: "",
          input: 1_000_000,
          output: 0,
          cacheRead: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        }),
      );
      for (const [runId, input, at] of [
        [failed, 5, NOW - HOUR],
        [done, 7, NOW - 2 * HOUR],
        [done, 100, Date.parse("2026-12-31T23:59:59Z")],
        [randomUUID(), 1_000, NOW],
      ] as const) {
        await as(alice, (trx) =>
          recordUsage(
            trx,
            {
              userId: "alice",
              runId,
              served: {
                model: null,
                tokens: {
                  input,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite5m: 0,
                  cacheWrite1h: 0,
                },
                fast: false,
                usInference: false,
                webSearches: 0,
              },
              estimated: false,
            },
            at,
          ),
        );
      }
      const all = await as(adm, (trx) => schedulesOverview(trx, NOW));
      const timing = {
        userId: "alice",
        at: "07:00",
        days: [1, 2, 3, 4, 5, 6, 7],
        zone: "America/New_York",
      };
      expect(all).toHaveLength(2);
      expect(all).toEqual(
        expect.arrayContaining([
          {
            ...timing,
            id: s.id,
            paused: null,
            nextDueAt: new Date("2027-01-16T12:00:00Z"),
            lastOutcome: "failed",
            lastReason: "MODEL",
            lastEndedAt: new Date(NOW - HOUR),
            spent: 12,
          },
          {
            ...timing,
            id: other.id,
            paused: "person",
            nextDueAt: null,
            lastOutcome: null,
            lastReason: null,
            lastEndedAt: null,
            spent: 0,
          },
        ]),
      );
    });

    it("the settings refuse a limit that is not whole micro-dollars, and more than 30 days", async () => {
      for (const bad of [
        { monthLimit: 1.5 },
        { monthLimit: -1 },
        { monthLimit: MAX_MICROS + 1 },
        { runLimit: 0.5 },
        { runLimit: Number.NaN },
        { keepDays: 31 },
        { keepDays: 0 },
        { keepDays: 1.5 },
      ]) {
        await expect(set(adm, bad)).rejects.toMatchObject({
          field: "settings",
        });
      }
      expect(await as(alice, scheduleSettings)).toEqual(SHIPPED);
    });

    it("setting the first limit and lifting the stop move a missed time to the next one, and no other change does", async () => {
      const day = 24 * HOUR;
      const missed = await make("Missed", NOW - 3 * day);
      const lost = await make("Lost", NOW - 3 * day);
      await asOwner(
        ctx.db,
        sql`update app.schedules set zone = 'Mars/Base' where id = ${lost.id}`,
      );
      const get = (id: string) =>
        as(alice, (trx) => getSchedule(trx, pepper, "alice", id));
      const due = async () => (await get(missed.id)).nextDueAt?.toISOString();
      const was = "2027-01-13T12:00:00.000Z";
      expect(await due()).toBe(was);

      await set(adm, { keepDays: 7 });
      expect(await due()).toBe(was);
      await set(adm, { monthLimit: 5 });
      expect(await due()).toBe("2027-01-16T12:00:00.000Z");
      // A zone the database does not know has no next time.
      expect(await get(lost.id)).toMatchObject({
        paused: "zone",
        nextDueAt: null,
      });

      const later = NOW + 5 * day;
      await set(adm, { monthLimit: 6 }, later);
      await set(adm, { monthLimit: 6, stopped: true }, later);
      expect(await due()).toBe("2027-01-16T12:00:00.000Z");
      await set(adm, { monthLimit: 6 }, later);
      expect(await due()).toBe("2027-01-21T12:00:00.000Z");
    });

    it("a save that meets another waits for it, so a limit set as one is cleared still starts nothing missed", async () => {
      await set(own, { monthLimit: 5 });
      const s = await make("Missed", NOW - 24 * HOUR);
      expect(s.nextDueAt).toEqual(new Date(NOW));
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let cleared = () => {};
      const firstIn = new Promise<void>((r) => {
        cleared = r;
      });
      const first = as(own, async (trx) => {
        await setScheduleSettings(
          trx,
          own,
          SHIPPED,
          await scheduleSettings(trx),
          NOW,
        );
        cleared();
        await gate;
      });
      await firstIn;
      const second = as(adm, (trx) =>
        setScheduleSettings(
          trx,
          adm,
          { ...SHIPPED, monthLimit: 6 },
          SHIPPED,
          NOW,
        ),
      );
      await delay(200);
      release();
      await first;
      // Only PostgreSQL runs the two at once.
      expect((await second).before.monthLimit).toBeNull();
      const after = await as(alice, (trx) =>
        getSchedule(trx, pepper, "alice", s.id),
      );
      expect(after.nextDueAt).toEqual(new Date("2027-01-16T12:00:00Z"));
    });
  },
  { authMigrations: seedMembers },
);

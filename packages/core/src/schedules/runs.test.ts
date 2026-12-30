import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { DecryptError } from "../crypto/aead.js";
import { openDatabase } from "../db/connect.js";
import { type RawBuilder, type Tx, withSystem, withUser } from "../db/tx.js";
import { saveFolderKey } from "../keys/folder-key.js";
import {
  purgePersonalSpace,
  rotateUserKey,
  saveUserKey,
  sealVerifier,
  WrongKeyError,
} from "../keys/user-keys.js";
import { turnFolderOn } from "../notes/folder.js";
import { createNote, LockedError, NotFoundError } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import {
  asAuthOwner,
  asOwner,
  dumpSql,
  forEachEngine,
  sql,
  stubAuthTables,
  withOwnerTx,
} from "../testing/index.js";
import { scheduleKey } from "./key.js";
import { openOwn, sealOwn } from "./own-answers.js";
import {
  type Claimed,
  claimDue,
  claimFinish,
  claimNow,
  clearSchedules,
  finishRun,
  firstPart,
  interruptRuns,
  listRuns,
  NotWaitingError,
  openAnswer,
  type Reason,
  ScheduleBusyError,
  startRun,
  sweepSchedules,
  unreadAnswers,
} from "./runs.js";
import {
  changeSchedule,
  createSchedule,
  deleteSchedule,
  getSchedule,
  pauseSchedule,
  type ScheduleInput,
} from "./schedules.js";
import {
  type ScheduleSettings,
  scheduleSettings,
  setScheduleSettings,
} from "./settings.js";

const pepper = Buffer.alloc(32, 7);
/** A Friday, 07:00 in New York. */
const NOW = Date.parse("2027-01-15T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const BOOT = randomUUID();
const LIMIT: ScheduleSettings = {
  stopped: false,
  monthLimit: 1_000_000,
  runLimit: 1_000_000,
  keepDays: 30,
};
const own: Actor = {
  userId: "own",
  sessionId: "s-own",
  orgRole: "owner",
  teamIds: [],
};

const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  name: "Morning brief",
  prompt: "What changed since yesterday?",
  mail: true,
  personal: false,
  at: "07:00",
  days: [1, 2, 3, 4, 5, 6, 7],
  zone: "America/New_York",
  ...over,
});

/** What `saveUserKey` and `rotateUserKey` store for `dek`, with wraps nobody opens. */
const keyInput = async (dek: Buffer) => ({
  clientWrappedDek: randomBytes(60),
  kdfSalt: randomBytes(16),
  kdfParams: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
  ...(await sealVerifier(dek)),
  recovery: Array.from({ length: 8 }, () => ({
    wrappedDek: randomBytes(60),
    proofHash: randomBytes(32),
  })),
});

const seedMembers = async () => [
  ...(await stubAuthTables()),
  `insert into auth.member (id, "organizationId", "userId", role)
     values ('m-own', 'o1', 'own', 'owner') on conflict do nothing`,
];

forEachEngine(
  "schedule runs",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);
    const system = <T>(fn: (trx: Tx) => Promise<T>) => withSystem(ctx.db, fn);
    const rows = async <T>(query: RawBuilder<T>) =>
      (await asOwner(ctx.db, query)).rows;

    const person = async () => {
      const id = `u-${randomUUID()}`;
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          values (${`m-${id}`}, 'o1', ${id}, 'member')`,
      );
      return id;
    };
    const leave = (userId: string) =>
      asAuthOwner(
        ctx.db,
        sql`delete from auth.member where "userId" = ${userId}`,
      );
    /** Made a day before `due`, so it is due then. */
    const make = (
      userId: string,
      over: Partial<ScheduleInput> = {},
      due = NOW,
    ) =>
      as(userId, (trx) =>
        createSchedule(trx, pepper, userId, input(over), due - DAY),
      );
    const get = (userId: string, id: string) =>
      as(userId, (trx) => getSchedule(trx, pepper, userId, id));
    const set = (over: Partial<ScheduleSettings>, now = NOW) =>
      as("own", async (trx) =>
        setScheduleSettings(
          trx,
          own,
          { ...LIMIT, ...over },
          await scheduleSettings(trx),
          now,
        ),
      );

    const claim = (now = NOW, slots = 50, boot = BOOT) =>
      system((trx) => claimDue(trx, now, boot, slots));
    const byHand = (userId: string, id: string, now = NOW) =>
      as(userId, (trx) => claimNow(trx, userId, id, now, BOOT));
    const finish = (
      userId: string,
      runId: string,
      teams: string[] = [],
      now = NOW,
    ) => as(userId, (trx) => claimFinish(trx, userId, runId, teams, now, BOOT));
    /** Ends a second part in its row alone, with a text when it is done. */
    const finished = (
      runId: string,
      outcome: "done" | "interrupted",
      at: number,
    ) =>
      asOwner(
        ctx.db,
        sql`update app.schedule_runs set ended_at = ${new Date(at)},
          outcome = ${outcome}, sealed = case when ${outcome === "done"} then ''::bytea end,
          nonce = case when ${outcome === "done"} then decode(repeat('00', 12), 'hex') end
          where id = ${runId}`,
      );
    const start = (userId: string, runId: string, teams: string[] = []) =>
      as(userId, (trx) => startRun(trx, userId, runId, teams, NOW));
    const done = (
      userId: string,
      runId: string,
      answer = "Two.",
      now = NOW,
      dek?: Buffer,
    ) =>
      as(userId, (trx) =>
        finishRun(
          trx,
          pepper,
          userId,
          runId,
          { outcome: "done", answer, ...(dek && { dek }) },
          now,
        ),
      );
    const fail = (
      userId: string,
      runId: string,
      reason: Reason = "MODEL",
      now = NOW,
    ) =>
      as(userId, (trx) =>
        finishRun(
          trx,
          pepper,
          userId,
          runId,
          { outcome: "failed", reason },
          now,
        ),
      );
    /** A run by hand that ended at `now` with an answer. */
    const answered = async (
      userId: string,
      id: string,
      now = NOW,
      teams: string[] = [],
    ) => {
      const { runId } = await byHand(userId, id, now);
      await start(userId, runId, teams);
      await done(userId, runId, "Two.", now);
      return runId;
    };
    const list = (userId: string, teams: string[] = [], now = NOW) =>
      as(userId, (trx) => listRuns(trx, userId, teams, now));
    const waits = async (userId: string, teams: string[] = []) =>
      (await list(userId, teams)).filter((r) => r.waits).map((r) => r.id);
    /** Fails when it asks for an unlock that the test did not expect. */
    const read = (
      userId: string,
      runId: string,
      teams: string[] = [],
      now = NOW,
      key = (): Buffer | undefined => {
        throw new Error("asked for an unlock");
      },
    ) =>
      as(userId, (trx) =>
        openAnswer(trx, pepper, userId, runId, teams, now, key),
      );
    const unread = (userId: string, teams: string[] = [], now = NOW) =>
      as(userId, (trx) => unreadAnswers(trx, userId, teams, now));
    const sweep = (now: number) => system((trx) => sweepSchedules(trx, now));
    /** Turns the person's Automation folder on, with keys nobody keeps. */
    const folder = (userId: string) =>
      as(userId, (trx) =>
        saveFolderKey(
          trx,
          pepper,
          userId,
          randomBytes(32),
          randomBytes(32),
          true,
        ),
      );
    /** What is left of the person's folder key: no row is []. */
    const folderKey = (userId: string) =>
      rows(sql`select own is not null as own, server is not null as server
        from app.automation_keys where user_id = ${userId}`);
    /** Sets the person's own key, and resolves with it. */
    const ownKey = async (userId: string) => {
      const dek = randomBytes(32);
      const input = await keyInput(dek);
      await as(userId, (trx) => saveUserKey(trx, pepper, userId, input));
      return dek;
    };
    const replaceKey = async (
      trx: Tx,
      userId: string,
      dek: Buffer,
      newDek: Buffer,
    ) =>
      rotateUserKey(trx, pepper, userId, {
        ...(await keyInput(newDek)),
        dek,
        newDek,
      });
    /** A run by hand that ended at `now`, and its second part, which goes. */
    const secondPart = async (
      userId: string,
      id: string,
      now = NOW,
      teams: string[] = [],
    ) => {
      const first = await answered(userId, id, now, teams);
      return (await finish(userId, first, teams, now)).runId;
    };
    const purge = (userId: string) =>
      as("own", (trx) => purgePersonalSpace(trx, userId));

    /** `people` members, each with `mine` schedules due at NOW. */
    const crowd = async (people: number, mine: number) => {
      const tag = randomUUID().slice(0, 8);
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          select 'm-' || ${tag} || g, 'o1', ${tag} || lpad(g::text, 3, '0'), 'member'
          from generate_series(1, ${people}::int) g`,
      );
      return rows(
        sql<{ id: string; userId: string }>`
          insert into app.schedules (user_id, sealed, nonce, at_time, days, zone, next_due_at)
          select ${tag} || lpad(p::text, 3, '0'), '', decode(repeat('00', 12), 'hex'),
            '07:00', '{1,2,3,4,5,6,7}', 'America/New_York', ${new Date(NOW)}
          from generate_series(1, ${people}::int) p, generate_series(1, ${mine}::int)
          returning id, user_id as "userId"`,
      );
    };
    const dueNow = async () =>
      (
        await rows(
          sql`select 1 from app.schedules where next_due_at <= ${new Date(NOW)}`,
        )
      ).length;

    /** Runs `body` up to its `wait`. Its transaction then stays open until `release`. */
    const held = async (body: (fn: (trx: Tx) => Promise<void>) => unknown) => {
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let isIn = () => {};
      const ready = new Promise<void>((r) => {
        isIn = r;
      });
      const over = body(async () => {
        isIn();
        await gate;
      });
      await Promise.race([ready, over]);
      return { release, over };
    };
    /** Until `n` transactions wait for a lock, or it fails. PGlite runs what is asked for in turn, so there nothing waits. */
    const waiting = async (n: number) => {
      if (ctx.db.engine === "pglite") return;
      const seen = async () =>
        (
          await rows(sql`select 1 from pg_locks l
            join pg_stat_activity a on a.pid = l.pid
            where not l.granted and a.datname = current_database()`)
        ).length;
      await vi.waitFor(
        async () => expect(await seen()).toBeGreaterThanOrEqual(n),
        { timeout: 10_000, interval: 10 },
      );
    };

    beforeEach(async () => {
      await asOwner(ctx.db, sql`delete from app.schedules`);
      await asOwner(
        ctx.db,
        sql`update app.schedule_settings set stopped = false,
          month_micros = 1000000, keep_days = 30`,
      );
    });

    it("twenty claimers of 200 people's due schedules take each once, one at a time for each person", async () => {
      const mine = 3;
      const all = await crowd(200, mine);
      // A pool has ten connections. PGlite has one, so there they take turns.
      const other = await openDatabase(ctx.config);
      const taken: Claimed[] = [];
      for (let left = mine; left > 0; left--) {
        const claimer = async (_: unknown, i: number) => {
          const out: Claimed[] = [];
          for (;;) {
            const some = await withSystem(i % 2 ? other : ctx.db, (trx) =>
              claimDue(trx, NOW, BOOT, 7),
            );
            if (some.length === 0) return out;
            out.push(...some);
          }
        };
        const got = await Promise.all(Array.from({ length: 20 }, claimer));
        // A claimer stops when others hold the rest, so all may stop with some left.
        const round = got.flat();
        for (let some = await claim(); some.length > 0; some = await claim()) {
          round.push(...some);
        }
        expect(round).toHaveLength(200);
        expect(new Set(round.map((r) => r.userId)).size).toBe(200);
        expect(await dueNow()).toBe(200 * (left - 1));
        taken.push(...round);
        await asOwner(
          ctx.db,
          sql`update app.schedule_runs set ended_at = ${new Date(NOW)}, outcome = 'done'
            where ended_at is null`,
        );
      }
      await other.close();
      expect(taken.map((r) => r.scheduleId).sort()).toEqual(
        all.map((s) => s.id).sort(),
      );
    }, 60_000);

    it("two claims at once that both hold schedules of the same people do not wait for each other", async () => {
      // Each person has one due for the first claim and one for the second, in
      // the opposite order. The middle person's run by hand stops both halfway.
      const all = await crowd(3, 3);
      const people = [...new Set(all.map((s) => s.userId))].sort();
      const byPerson = people.map((u) => all.filter((s) => s.userId === u));
      const due = (s: { id: string } | undefined, at: number) =>
        asOwner(
          ctx.db,
          sql`update app.schedules set next_due_at = ${new Date(at)} where id = ${s?.id}`,
        );
      for (const [i, [one, two, three]] of byPerson.entries()) {
        await due(one, NOW - HOUR + i * MINUTE);
        await due(two, NOW + HOUR - i * MINUTE);
        await due(three, NOW + DAY);
      }
      const middle = byPerson[1]?.[2];
      const hold = await held((wait) =>
        as(middle?.userId ?? "", async (trx) => {
          await claimNow(
            trx,
            middle?.userId ?? "",
            middle?.id ?? "",
            NOW,
            BOOT,
          );
          await wait(trx);
        }),
      );
      const first = claim(NOW);
      await waiting(1);
      const second = claim(NOW + HOUR);
      await waiting(2);
      hold.release();
      await hold.over;
      const got = await Promise.all([first, second]);
      expect(got.map((c) => c.map((r) => r.userId).sort())).toEqual([
        [people[0], people[2]],
        [],
      ]);
    });

    it("the restart's interrupt and a claim that holds a schedule it wants do not wait for each other", async () => {
      // Two people, each with a run left by another start. A claim holds the
      // second one's schedule and then comes to the first one, whose run the
      // interrupt would have ended by then if it changed runs as it locked.
      await crowd(2, 2);
      // The first person's ids come first, so the interrupt gets to them first.
      const all = await rows(
        sql<{ id: string; userId: string }>`update app.schedules
          set id = overlay(id::text placing right(user_id, 1) from 1)::uuid
          returning id, user_id as "userId"`,
      );
      const [one, spare, two] = all.sort((x, y) => (x.id < y.id ? -1 : 1));
      if (!one || !two || !spare) throw new Error("No crowd");
      for (const s of [one, two]) {
        await as(s.userId, (trx) =>
          claimNow(trx, s.userId, s.id, NOW + 1, randomUUID()),
        );
      }
      // A claim holds all it may take before it inserts its first run.
      const hold = await held((wait) =>
        withOwnerTx(ctx.db, async (trx) => {
          await sql`select 1 from app.schedules where id in (${two.id}, ${spare.id})
            for update`.execute(trx);
          await wait(trx);
          await expect(
            claimNow(trx, one.userId, spare.id, NOW + 2, BOOT),
          ).rejects.toBeInstanceOf(ScheduleBusyError);
        }),
      );
      const interrupting = system((trx) => interruptRuns(trx, NOW, BOOT));
      await waiting(1);
      hold.release();
      const ends = await Promise.allSettled([hold.over, interrupting]);
      expect(ends).toEqual([
        { status: "fulfilled", value: undefined },
        { status: "fulfilled", value: 2 },
      ]);
    });

    it("the restart's interrupt ends a run of another start that began while it waited", async () => {
      const ann = await person();
      await make(ann);
      const hold = await held((wait) =>
        withSystem(ctx.db, async (trx) => {
          expect(await claimDue(trx, NOW, randomUUID(), 5)).toHaveLength(1);
          await wait(trx);
        }),
      );
      const interrupting = system((trx) => interruptRuns(trx, NOW, BOOT));
      await waiting(1);
      hold.release();
      await hold.over;
      expect(await interrupting).toBe(1);
      expect(await list(ann)).toMatchObject([
        { outcome: "interrupted", reason: "restart" },
      ]);
    });

    it("a person with five due schedules gets one run, and the next when it has ended", async () => {
      const [ann, bob] = [await person(), await person()];
      const mine: string[] = [];
      for (let i = 0; i < 5; i++) mine.push((await make(ann)).id);
      const his = (await make(bob)).id;
      const took: string[] = [];
      for (let i = 0; i < 5; i++) {
        const got = await claim();
        const [run] = got.filter((r) => r.userId === ann);
        expect(got.map((r) => r.userId).sort()).toEqual(
          (i === 0 ? [ann, bob] : [ann]).sort(),
        );
        expect(await claim()).toEqual([]);
        took.push(run?.scheduleId ?? "");
        await done(ann, run?.runId ?? "");
      }
      expect(took.sort()).toEqual(mine.sort());
      expect(await claim()).toEqual([]);
      expect((await get(bob, his)).nextDueAt).toEqual(new Date(NOW + DAY));
      expect(await list(bob)).toEqual([
        {
          id: expect.any(String),
          scheduleId: his,
          kind: "due",
          dueAt: new Date(NOW),
          endedAt: null,
          outcome: null,
          reason: null,
          opened: false,
          hidden: false,
          waits: false,
        },
      ]);
    });

    it("a claim fills its slots, the longest due first and one for each person", async () => {
      const [ann, bob] = [await person(), await person()];
      for (let i = 0; i < 3; i++) await make(ann, {}, NOW - DAY);
      await make(bob);
      const [first, ...more] = await claim(NOW, 1);
      expect([first?.userId, more]).toEqual([ann, []]);
      await done(ann, first?.runId ?? "");
      const both = (await claim(NOW, 2)).map((r) => r.userId);
      expect(both.sort()).toEqual([ann, bob].sort());
    });

    it("a schedule whose zone PostgreSQL no longer knows is paused by the claim, which runs the others", async () => {
      const [ann, bob] = [await person(), await person()];
      const { id } = await make(ann);
      await make(bob);
      await asOwner(
        ctx.db,
        sql`update app.schedules set zone = 'Mars/Base' where id = ${id}`,
      );
      expect((await claim()).map((r) => r.userId)).toEqual([bob]);
      expect(await get(ann, id)).toMatchObject({
        paused: "zone",
        nextDueAt: null,
      });
      expect(await list(ann)).toEqual([]);
    });

    it("a schedule for one day a week runs, a missed one until halfway to the next, and is due again a week later", async () => {
      const friday = { days: [5] };
      const [ann, bob, eve] = [await person(), await person(), await person()];
      const hers = await make(ann, friday);
      expect((await claim()).map((r) => r.userId)).toEqual([ann]);
      const next = new Date(NOW + 7 * DAY);
      expect((await get(ann, hers.id)).nextDueAt).toEqual(next);

      await make(bob, friday);
      expect((await claim(NOW + 3 * DAY)).map((r) => r.userId)).toEqual([bob]);

      const late = await make(eve, friday);
      expect(await claim(NOW + 4 * DAY)).toEqual([]);
      expect(await list(eve, [], NOW + 4 * DAY)).toMatchObject([
        { outcome: "skipped", reason: "late", dueAt: new Date(NOW) },
      ]);
      expect((await get(eve, late.id)).nextDueAt).toEqual(next);
    });

    it("a run by hand is for the person's own schedule, and is refused while another of theirs goes", async () => {
      const [ann, bob] = [await person(), await person()];
      const [s, other] = [await make(ann), await make(ann)];
      for (const [who, id] of [
        [bob, s.id],
        [ann, randomUUID()],
      ] as const) {
        await expect(byHand(who, id)).rejects.toBeInstanceOf(NotFoundError);
      }
      const run = await byHand(ann, s.id, NOW - HOUR);
      expect(run).toEqual({
        runId: expect.any(String),
        scheduleId: s.id,
        userId: ann,
      });
      expect(await list(ann)).toMatchObject([
        { id: run.runId, kind: "now", dueAt: new Date(NOW - HOUR) },
      ]);
      for (const id of [s.id, other.id]) {
        await expect(byHand(ann, id)).rejects.toBeInstanceOf(ScheduleBusyError);
      }
      expect(await claim()).toEqual([]);
      await done(ann, run.runId);
      await byHand(ann, other.id);
    });

    it("a run started by hand while the claim runs leaves one run and loses no schedule", async () => {
      // The claim holds every due schedule and waits for the first person's run
      // by hand. A second person then asks for one too. Without its schedule's
      // lock first, that one and the claim would wait for each other.
      const all = await crowd(2, 2);
      const [a, b] = [...new Set(all.map((s) => s.userId))].sort() as [
        string,
        string,
      ];
      const of = (userId: string) => all.filter((s) => s.userId === userId);
      const [first, second] = [of(a)[0]?.id ?? "", of(b)[0]?.id ?? ""];
      const hold = await held((wait) =>
        as(a, async (trx) => {
          await claimNow(trx, a, first, NOW + 1, BOOT);
          await wait(trx);
        }),
      );
      const claiming = claim();
      await waiting(1);
      const asking = byHand(b, second, NOW + 1).catch((e: Error) => e);
      await waiting(2);
      hold.release();
      await hold.over;
      expect((await claiming).map((r) => r.userId)).toEqual([b]);
      expect(await asking).toBeInstanceOf(ScheduleBusyError);
      expect(await list(a)).toMatchObject([{ kind: "now", scheduleId: first }]);
      expect(await list(b)).toMatchObject([{ kind: "due" }]);
      // Both of the first person's, and the other of the second's.
      expect(await dueNow()).toBe(3);
    });

    it("a run by hand at the exact due time holds up neither that schedule's due run nor the person's next", async () => {
      const ann = await person();
      const s = await make(ann, {}, NOW - DAY);
      const other = await make(ann);
      const { runId } = await byHand(ann, s.id, NOW);
      await done(ann, runId);
      for (const id of [s.id, other.id]) {
        const [run] = await claim();
        expect(run?.scheduleId).toBe(id);
        expect((await get(ann, id)).nextDueAt).toEqual(new Date(NOW + DAY));
        await done(ann, run?.runId ?? "");
      }
      expect(await claim()).toEqual([]);
      const of = (await list(ann)).filter((r) => r.scheduleId === s.id);
      expect(of.map((r) => [r.kind, r.dueAt]).sort()).toEqual([
        ["due", new Date(NOW)],
        ["now", new Date(NOW)],
      ]);
    });

    it("a finish while the schedule is deleted ends without an error, and so does an open", async () => {
      const ann = await person();
      const acts = {
        finish: async (id: string) => {
          const { runId } = await byHand(ann, id);
          return () => fail(ann, runId);
        },
        open: async (id: string) => {
          const runId = await answered(ann, id);
          return () => read(ann, runId);
        },
      };
      const result = { finish: { paused: false, mail: true }, open: "Two." };
      for (const name of ["finish", "open"] as const) {
        // The act waits for the run's row and the deletion for the schedule's.
        // With the run's row first, each would then hold what the other needs.
        const s = await make(ann);
        const act = await acts[name](s.id);
        const hold = await held((wait) =>
          withOwnerTx(ctx.db, async (trx) => {
            await sql`select 1 from app.schedule_runs where schedule_id = ${s.id}
              for update`.execute(trx);
            await wait(trx);
          }),
        );
        const acting = act();
        await waiting(1);
        const deleting = as(ann, (trx) => deleteSchedule(trx, ann, s.id));
        await waiting(2);
        hold.release();
        await hold.over;
        expect(await acting).toEqual(result[name]);
        await deleting;
        expect(await list(ann)).toEqual([]);

        // The deletion first: the act finds nothing.
        const next = await make(ann);
        const late = await acts[name](next.id);
        const gone = await held((wait) =>
          as(ann, async (trx) => {
            await deleteSchedule(trx, ann, next.id);
            await wait(trx);
          }),
        );
        const ending = late().catch((e: Error) => e);
        await waiting(1);
        gone.release();
        await gone.over;
        if (name === "finish") {
          expect(await ending).toBeNull();
        } else expect(await ending).toBeInstanceOf(NotFoundError);
      }
    });

    it("a schedule whose answers are opened is not paused after 30 days, nor one that never had an answer, nor one whose first answer came 40 days after it was made", async () => {
      const [opened, never, late, unopened] = [
        await person(),
        await person(),
        await person(),
        await person(),
      ];
      const ids = new Map<string, string>();
      for (const who of [opened, never, late, unopened]) {
        ids.set(who, (await make(who)).id);
      }
      const id = (who: string) => ids.get(who) ?? "";
      const state = async () =>
        Promise.all(
          [opened, never, late, unopened].map(
            async (who) => (await get(who, id(who))).paused,
          ),
        );
      await answered(unopened, id(unopened));
      // One left unread, and a later one opened.
      await answered(opened, id(opened));
      const last = await answered(opened, id(opened), NOW + DAY);
      await read(opened, last, [], NOW + 2 * DAY);
      await answered(late, id(late), NOW + 40 * DAY);
      const failed = await byHand(never, id(never));
      await fail(never, failed.runId);

      expect(await sweep(NOW + 30 * DAY)).toBe(0);
      expect(await sweep(NOW + 41 * DAY)).toBe(1);
      expect(await state()).toEqual([null, null, null, "unread"]);
      expect((await get(unopened, id(unopened))).nextDueAt).toBeNull();
    });

    it("setting the first limit and lifting the stop start nothing that was missed", async () => {
      const ann = await person();
      await set({ monthLimit: null });
      await make(ann);
      const at = NOW + 8 * HOUR;
      await set({}, at);
      expect(await claim(at)).toEqual([]);
      await set({ stopped: true }, at);
      await set({}, at + DAY);
      expect(await claim(at + DAY)).toEqual([]);
      expect(await claim(NOW + 2 * DAY)).toHaveLength(1);
      expect(await list(ann, [], NOW + 2 * DAY)).toHaveLength(1);
    });

    it("nothing is claimed while stopped, or before a monthly limit is set", async () => {
      const s = await make(await person());
      for (const over of [{ monthLimit: null }, { stopped: true }]) {
        await set({}, NOW - DAY);
        await set(over);
        expect(await claim()).toEqual([]);
      }
      // As it was left: due, with no settings to hold it back.
      await asOwner(
        ctx.db,
        sql`update app.schedule_settings set stopped = false`,
      );
      expect((await claim()).map((r) => r.scheduleId)).toEqual([s.id]);
    });

    it("a run with no end is ended by the sweep after two hours, and the person's next one starts", async () => {
      const ann = await person();
      await make(ann);
      await make(ann);
      const [run] = await claim();
      await sweep(NOW + 2 * HOUR);
      expect(await claim(NOW + 2 * HOUR)).toEqual([]);
      const later = NOW + 2 * HOUR + 1;
      await sweep(later);
      expect(await claim(later)).toHaveLength(1);
      expect((await list(ann)).find((r) => r.id === run?.runId)).toMatchObject({
        endedAt: new Date(later),
        outcome: "interrupted",
        reason: "restart",
      });
      // Its own end comes too late, and one that has ended cannot start.
      expect(await done(ann, run?.runId ?? "")).toBeNull();
      await expect(start(ann, run?.runId ?? "")).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(read(ann, run?.runId ?? "")).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });

    it("a schedule deleted, paused or changed while its run goes", async () => {
      const ann = await person();
      const deleted = await make(ann);
      const lost = await byHand(ann, deleted.id);
      await as(ann, (trx) => deleteSchedule(trx, ann, deleted.id));
      expect(await done(ann, lost.runId)).toBeNull();
      expect(await list(ann)).toEqual([]);

      const paused = await make(ann);
      for (let i = 0; i < 3; i++) {
        const run = await byHand(ann, paused.id, NOW + i);
        await as(ann, (trx) => pauseSchedule(trx, ann, paused.id));
        expect(await fail(ann, run.runId)).toEqual({
          paused: false,
          mail: true,
        });
      }
      expect((await get(ann, paused.id)).paused).toBe("person");

      const changed = await make(ann);
      const run = await byHand(ann, changed.id, NOW + 3);
      const next = await as(ann, (trx) =>
        changeSchedule(
          trx,
          pepper,
          ann,
          changed.id,
          input({ prompt: "And now?", at: "09:00", mail: false }),
          NOW,
        ),
      );
      expect(await done(ann, run.runId, "Three.")).toEqual({
        paused: false,
        mail: false,
      });
      expect(await read(ann, run.runId)).toBe("Three.");
      expect(await get(ann, changed.id)).toEqual(next);

      // A second end changes nothing.
      expect(await fail(ann, run.runId)).toBeNull();
      expect(await read(ann, run.runId)).toBe("Three.");
    });

    it("a server that was down for 45 days makes one run, for the latest missed time", async () => {
      const ann = await person();
      const s = await make(ann, {}, NOW - 45 * DAY);
      expect(await claim(NOW + 5 * HOUR)).toHaveLength(1);
      expect(await list(ann)).toMatchObject([{ dueAt: new Date(NOW) }]);
      expect((await get(ann, s.id)).nextDueAt).toEqual(new Date(NOW + DAY));
    });

    it("one that comes back four hours before the next daily run writes a skip that says late", async () => {
      const ann = await person();
      const s = await make(ann);
      const back = NOW + 20 * HOUR;
      expect(await claim(back)).toEqual([]);
      expect(await list(ann, [], back)).toMatchObject([
        {
          kind: "due",
          dueAt: new Date(NOW),
          endedAt: new Date(back),
          outcome: "skipped",
          reason: "late",
        },
      ]);
      expect((await get(ann, s.id)).nextDueAt).toEqual(new Date(NOW + DAY));
      expect(await claim(NOW + DAY)).toHaveLength(1);
    });

    it("a run left by another start of the server is interrupted, and one of this start is not", async () => {
      const [ann, bob] = [await person(), await person()];
      await make(ann);
      await claim(NOW, 50, randomUUID());
      const mine = await byHand(bob, (await make(bob)).id);
      expect(await system((trx) => interruptRuns(trx, NOW, BOOT))).toBe(1);
      expect(await list(ann)).toMatchObject([
        { outcome: "interrupted", reason: "restart", endedAt: new Date(NOW) },
      ]);
      expect(await list(bob)).toMatchObject([
        { id: mine.runId, outcome: null, endedAt: null },
      ]);
    });

    it("an answer is sealed, and is in no dump", async () => {
      const ann = await person();
      const canary = `canary-${randomUUID()}`;
      const s = await make(ann);
      const { runId } = await byHand(ann, s.id);
      await done(ann, runId, `The answer is ${canary} 🌅`);
      const [row] = await rows(
        sql<{ row: string }>`select r::text as row from app.schedule_runs r`,
      );
      let text = row?.row ?? "";
      if (ctx.db.engine === "pglite") text += await dumpSql(ctx.db);
      expect(text).toContain(runId);
      expect(text).not.toContain(canary);
      // A bytea column shows as hex.
      expect(text).not.toContain(Buffer.from(canary).toString("hex"));
      expect(await read(ann, runId)).toBe(`The answer is ${canary} 🌅`);

      // Its text does not open in another run's row.
      const other = await answered(ann, s.id, NOW + 1);
      await asOwner(
        ctx.db,
        sql`update app.schedule_runs t set sealed = f.sealed, nonce = f.nonce
          from app.schedule_runs f where f.id = ${runId} and t.id = ${other}`,
      );
      await expect(read(ann, other)).rejects.toBeInstanceOf(DecryptError);
    });

    it("the database refuses an answer on a run that failed or still goes", async () => {
      const ann = await person();
      const s = await make(ann);
      const failed = await byHand(ann, s.id);
      await fail(ann, failed.runId);
      const going = await byHand(ann, s.id, NOW + 1);
      const write = (runId: string) =>
        asOwner(
          ctx.db,
          sql`update app.schedule_runs set sealed = 'x',
            nonce = decode(repeat('00', 12), 'hex') where id = ${runId}`,
        );
      for (const { runId } of [failed, going]) {
        await expect(write(runId)).rejects.toMatchObject({ code: "23514" });
      }
      await done(ann, going.runId);
      await write(going.runId);
    });

    it("an answer written after the member row has gone is refused", async () => {
      const ann = await person();
      const { runId } = await byHand(ann, (await make(ann)).id);
      await leave(ann);
      await expect(done(ann, runId)).rejects.toMatchObject({ code: "42501" });
      expect(
        await rows(
          sql`select sealed, nonce, outcome from app.schedule_runs where id = ${runId}`,
        ),
      ).toEqual([{ sealed: null, nonce: null, outcome: null }]);
    });

    it("another person finds none of a run, and an answer is new until it is opened", async () => {
      const [ann, bob] = [await person(), await person()];
      const s = await make(ann);
      const older = await answered(ann, s.id, NOW - HOUR);
      const newer = await answered(ann, s.id, NOW);
      const failed = await byHand(ann, s.id, NOW + 1);
      await fail(ann, failed.runId, "TIMEOUT");
      const seen = async () =>
        (await list(ann)).map((r) => [r.id, r.outcome, r.opened]);
      expect(await seen()).toEqual([
        [failed.runId, "failed", false],
        [newer, "done", false],
        [older, "done", false],
      ]);
      expect(await unread(ann)).toBe(2);

      expect(await list(bob)).toEqual([]);
      expect(await unread(bob)).toBe(0);
      await expect(read(bob, newer)).rejects.toBeInstanceOf(NotFoundError);
      await expect(start(bob, newer)).rejects.toBeInstanceOf(NotFoundError);
      expect(await done(bob, newer)).toBeNull();
      await expect(read(ann, failed.runId)).rejects.toBeInstanceOf(
        NotFoundError,
      );

      expect(await read(ann, newer)).toBe("Two.");
      expect(await read(ann, newer)).toBe("Two.");
      expect(await seen()).toEqual([
        [failed.runId, "failed", false],
        [newer, "done", true],
        [older, "done", false],
      ]);
      expect(await unread(ann)).toBe(1);
    });

    it("an answer that used the folder opens only while unlocked, and a refusal leaves it unread", async () => {
      const ann = await person();
      const s = await make(ann);
      const { runId } = await byHand(ann, s.id);
      await start(ann, runId, ["t1"]);
      await as(ann, (trx) =>
        finishRun(
          trx,
          pepper,
          ann,
          runId,
          { outcome: "done", answer: "From the folder.", readFolder: true },
          NOW,
        ),
      );
      const openedAt = () =>
        rows(sql`select r.opened_at, s.last_opened_at from app.schedule_runs r
          join app.schedules s on s.id = r.schedule_id where r.id = ${runId}`);
      const open = (unlocked: boolean) =>
        read(ann, runId, ["t1"], NOW + HOUR, () =>
          unlocked ? randomBytes(32) : undefined,
        );
      const before = await openedAt();

      await expect(open(false)).rejects.toBeInstanceOf(LockedError);
      expect(await openedAt()).toEqual(before);
      expect(await unread(ann, ["t1"])).toBe(1);
      // A hidden one is not there, whatever is unlocked.
      await expect(read(ann, runId)).rejects.toBeInstanceOf(NotFoundError);

      expect(await open(true)).toBe("From the folder.");
      expect(await unread(ann, ["t1"])).toBe(0);
      await expect(open(false)).rejects.toBeInstanceOf(LockedError);
    });

    it("leaving a team hides the answers of runs made in it, and joining another hides none", async () => {
      const ann = await person();
      const s = await make(ann);
      const both = await answered(ann, s.id, NOW, ["t1", "t2"]);
      const none = await answered(ann, s.id, NOW + 1);
      const hidden = async (teams: string[]) =>
        (await list(ann, teams)).filter((r) => r.hidden).map((r) => r.id);

      for (const teams of [
        ["t1", "t2"],
        ["t3", "t2", "t1"],
      ]) {
        expect(await hidden(teams)).toEqual([]);
        expect(await unread(ann, teams)).toBe(2);
      }
      for (const teams of [["t1"], ["t2", "t3"], []]) {
        expect(await hidden(teams)).toEqual([both]);
        expect(await unread(ann, teams)).toBe(1);
        await expect(read(ann, both, teams)).rejects.toBeInstanceOf(
          NotFoundError,
        );
        expect(await read(ann, none, teams)).toBe("Two.");
        await asOwner(
          ctx.db,
          sql`update app.schedule_runs set opened_at = null`,
        );
      }
      expect(await read(ann, both, ["t1", "t2"])).toBe("Two.");
    });

    it("an answer waits only when its schedule has the box, it is the newest, and nothing has finished it", async () => {
      const [ann, bob] = [await person(), await person()];
      const plain = await make(ann);
      const s = await make(ann, { personal: true });
      let at = NOW;
      const answer = (id: string) => answered(ann, id, ++at);

      await answer(plain.id);
      expect(await waits(ann)).toEqual([]);
      const first = await answer(s.id);
      expect(await waits(ann)).toEqual([first]);
      const second = await answer(s.id);
      expect(await waits(ann)).toEqual([second]);
      // Another schedule's newer answer replaces none.
      await answer(plain.id);
      const failed = await byHand(ann, s.id, ++at);
      await fail(ann, failed.runId, "MODEL", ++at);
      expect(await waits(ann)).toEqual([second]);

      const stopped = await finish(ann, second, [], ++at);
      expect(await waits(ann)).toEqual([]);
      await finished(stopped.runId, "interrupted", ++at);
      expect(await waits(ann)).toEqual([second]);
      const last = await finish(ann, second, [], ++at);
      await finished(last.runId, "done", ++at);
      expect(await waits(ann)).toEqual([]);
      // As a new personal key leaves one that did not open.
      await asOwner(
        ctx.db,
        sql`update app.schedule_runs set sealed = null, nonce = null
          where id = ${last.runId}`,
      );
      expect(await waits(ann)).toEqual([second]);

      const third = await answer(s.id);
      expect(await waits(ann)).toEqual([third]);
      expect(await waits(bob)).toEqual([]);
      await asOwner(
        ctx.db,
        sql`update app.schedule_runs set sealed = null, nonce = null
          where id = ${third}`,
      );
      expect(await waits(ann)).toEqual([]);
    });

    it("an answer hidden from someone who left a team does not wait", async () => {
      const ann = await person();
      const s = await make(ann, { personal: true });
      const id = await answered(ann, s.id, NOW, ["t1"]);
      expect(await waits(ann, ["t1"])).toEqual([id]);
      expect(await waits(ann)).toEqual([]);
      await expect(finish(ann, id, [], NOW + 1)).rejects.toBeInstanceOf(
        NotWaitingError,
      );
      await finish(ann, id, ["t1"], NOW + 1);
    });

    it("unticking the box ends the wait, and ticking it makes the last answer wait", async () => {
      const ann = await person();
      const s = await make(ann);
      const id = await answered(ann, s.id);
      const tick = (personal: boolean) =>
        as(ann, (trx) =>
          changeSchedule(trx, pepper, ann, s.id, input({ personal }), NOW),
        );
      expect(await waits(ann)).toEqual([]);
      await tick(true);
      expect(await waits(ann)).toEqual([id]);
      await tick(false);
      expect(await waits(ann)).toEqual([]);
      await expect(finish(ann, id, [], NOW + 1)).rejects.toBeInstanceOf(
        NotWaitingError,
      );
    });

    it("a second claim of one answer is busy while the first goes, and not waiting once it is done", async () => {
      const ann = await person();
      const s = await make(ann, { personal: true });
      const id = await answered(ann, s.id);
      const { runId } = await finish(ann, id, [], NOW + 1);
      await expect(finish(ann, id, [], NOW + 2)).rejects.toBeInstanceOf(
        ScheduleBusyError,
      );
      await finished(runId, "done", NOW + 3);
      await expect(finish(ann, id, [], NOW + 4)).rejects.toBeInstanceOf(
        NotWaitingError,
      );
    });

    it("two answers finished at once: the second waits for the first and is then busy", async () => {
      const ann = await person();
      const ids: string[] = [];
      for (const at of [NOW, NOW + 1]) {
        const s = await make(ann, { personal: true });
        ids.push(await answered(ann, s.id, at));
      }
      const [one = "", two = ""] = ids;
      const hold = await held((wait) =>
        as(ann, async (trx) => {
          await claimFinish(trx, ann, one, [], NOW + 2, BOOT);
          await wait(trx);
        }),
      );
      const asking = finish(ann, two, [], NOW + 2).catch((e: Error) => e);
      await waiting(1);
      hold.release();
      await hold.over;
      expect(await asking).toBeInstanceOf(ScheduleBusyError);
    });

    it("a finish while the claim runs ends as busy, and neither waits for the other", async () => {
      // As for a run by hand above.
      const all = await crowd(2, 2);
      const [a, b] = [...new Set(all.map((s) => s.userId))].sort() as [
        string,
        string,
      ];
      const of = (userId: string) => all.find((s) => s.userId === userId)?.id;
      const [answer] = await rows(
        sql<{ id: string }>`
          with boxed as (update app.schedules set personal = true where id = ${of(b)})
          insert into app.schedule_runs (schedule_id, user_id, kind, due_at,
            claimed_at, boot, ended_at, outcome, sealed, nonce)
          select ${of(b)}, ${b}, 'now', t, t, ${BOOT}, t, 'done', '',
            decode(repeat('00', 12), 'hex') from (values (${new Date(NOW)}::timestamptz)) v (t)
          returning id`,
      );
      expect(await waits(b)).toEqual([answer?.id]);
      const hold = await held((wait) =>
        as(a, async (trx) => {
          await claimNow(trx, a, of(a) ?? "", NOW + 1, BOOT);
          await wait(trx);
        }),
      );
      const claiming = claim();
      await waiting(1);
      const asking = finish(b, answer?.id ?? "", [], NOW + 1).catch(
        (e: Error) => e,
      );
      await waiting(2);
      hold.release();
      await hold.over;
      expect((await claiming).map((r) => r.userId)).toEqual([b]);
      expect(await asking).toBeInstanceOf(ScheduleBusyError);
    });

    it("a claim of another person's run, or of a second part, is refused", async () => {
      const [ann, bob] = [await person(), await person()];
      const s = await make(ann, { personal: true });
      const id = await answered(ann, s.id);
      const { runId } = await finish(ann, id, [], NOW + 1);
      // Not there comes before busy, and busy before not waiting.
      await expect(finish(ann, randomUUID())).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(finish(ann, runId)).rejects.toBeInstanceOf(
        ScheduleBusyError,
      );
      await finished(runId, "interrupted", NOW + 2);
      await expect(finish(ann, runId)).rejects.toBeInstanceOf(NotWaitingError);
      for (const [who, now] of [
        [bob, NOW + 3],
        // Past the kept days, and no sweep yet.
        [ann, NOW + 31 * DAY],
      ] as const) {
        await expect(finish(who, id, [], now)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      }
    });

    it("a second part leaves the next due time alone", async () => {
      const ann = await person();
      const s = await make(ann, { personal: true });
      const id = await answered(ann, s.id, NOW - HOUR);
      const run = await finish(ann, id);
      expect(run).toEqual({
        runId: expect.any(String),
        scheduleId: s.id,
        userId: ann,
      });
      expect((await get(ann, s.id)).nextDueAt).toEqual(new Date(NOW));
      expect((await list(ann)).find((r) => r.id === run.runId)).toMatchObject({
        kind: "finish",
        dueAt: new Date(NOW),
        waits: false,
      });
      expect(
        await rows(sql`select part_of from app.schedule_runs
          where id = ${run.runId}`),
      ).toEqual([{ part_of: id }]);
      // The due run waits for it.
      expect(await claim()).toEqual([]);
      await finished(run.runId, "done", NOW);
      expect(await claim()).toHaveLength(1);
    });

    it("a second answer opens under the person's key alone", async () => {
      const ann = await person();
      const dek = await ownKey(ann);
      const s = await make(ann, { personal: true });
      const runId = await secondPart(ann, s.id);
      await done(ann, runId, "With your notes.", NOW, dek);

      const [row] = await rows(
        sql<{ sealed: Uint8Array; nonce: Uint8Array }>`
          select sealed, nonce from app.schedule_runs where id = ${runId}`,
      );
      if (row === undefined) throw new Error("no row");
      expect(await openOwn(dek, ann, runId, row)).toBe("With your notes.");
      const other = await as(ann, (trx) => scheduleKey(trx, pepper, ann));
      for (const [key, user, run] of [
        [other, ann, runId],
        [dek, ann, randomUUID()],
        [dek, "bob", runId],
      ] as const) {
        await expect(openOwn(key, user, run, row)).rejects.toBeInstanceOf(
          DecryptError,
        );
      }
    });

    it("a second answer is locked without the key, and a refusal leaves it unread", async () => {
      const ann = await person();
      const dek = await ownKey(ann);
      const s = await make(ann, { personal: true });
      const runId = await secondPart(ann, s.id, NOW, ["t1"]);
      await start(ann, runId, ["t1"]);
      await done(ann, runId, "With your notes.", NOW, dek);
      const openedAt = () =>
        rows(sql`select r.opened_at, s.last_opened_at from app.schedule_runs r
          join app.schedules s on s.id = r.schedule_id where r.id = ${runId}`);
      const open = (key?: Buffer) =>
        read(ann, runId, ["t1"], NOW + HOUR, () => key);
      const before = await openedAt();

      await expect(open()).rejects.toBeInstanceOf(LockedError);
      expect(await openedAt()).toEqual(before);
      // A hidden one is not there, and the key is not asked for.
      await expect(read(ann, runId)).rejects.toBeInstanceOf(NotFoundError);

      expect(await open(dek)).toBe("With your notes.");
      expect(await openedAt()).toEqual([
        {
          opened_at: new Date(NOW + HOUR),
          last_opened_at: new Date(NOW + HOUR),
        },
      ]);
    });

    it("a second part that ends done without a key throws and stores nothing", async () => {
      const ann = await person();
      const dek = await ownKey(ann);
      const s = await make(ann, { personal: true });
      const first = await byHand(ann, s.id);
      // Nor does a first part take one.
      await expect(done(ann, first.runId, "Two.", NOW, dek)).rejects.toThrow(
        "A second part alone is sealed under the person's key",
      );
      expect(await list(ann)).toMatchObject([{ outcome: null }]);
      await done(ann, first.runId);

      const { runId } = await finish(ann, first.runId, [], NOW + 1);
      await expect(done(ann, runId)).rejects.toThrow(
        "A second part alone is sealed under the person's key",
      );
      expect((await list(ann)).find((r) => r.id === runId)?.outcome).toBeNull();
    });

    it("a key that was replaced stores nothing", async () => {
      const ann = await person();
      const dek = await ownKey(ann);
      const s = await make(ann, { personal: true });
      const runId = await secondPart(ann, s.id);
      const newDek = randomBytes(32);
      await as(ann, (trx) => replaceKey(trx, ann, dek, newDek));

      await expect(done(ann, runId, "Two.", NOW, dek)).rejects.toBeInstanceOf(
        WrongKeyError,
      );
      expect((await list(ann)).find((r) => r.id === runId)?.outcome).toBeNull();
      await done(ann, runId, "Three.", NOW, newDek);
      expect(await read(ann, runId, [], NOW, () => newDek)).toBe("Three.");
    });

    it("a second part that fails three times pauses nothing and sends no mail", async () => {
      const ann = await person();
      const dek = await ownKey(ann);
      const s = await make(ann, { personal: true, mail: true });
      const first = await answered(ann, s.id);
      let at = NOW;
      for (let i = 0; i < 2; i++) {
        await fail(ann, (await byHand(ann, s.id, ++at)).runId);
      }
      const state = () =>
        rows(
          sql`select failures, paused from app.schedules where id = ${s.id}`,
        );
      const before = [{ failures: 2, paused: null }];
      expect(await state()).toEqual(before);
      const quiet = { paused: false, mail: false };
      const claimed = async () => (await finish(ann, first, [], ++at)).runId;
      for (let i = 0; i < 3; i++) {
        expect(await fail(ann, await claimed())).toEqual(quiet);
        expect(await state()).toEqual(before);
      }
      // Nor does one that is done start the count again.
      expect(await done(ann, await claimed(), "Two.", at, dek)).toEqual(quiet);
      expect(await state()).toEqual(before);
    });

    it("a second part reads its first part's text, which stays unread", async () => {
      const [ann, bob] = [await person(), await person()];
      const s = await make(ann, { personal: true });
      const runId = await secondPart(ann, s.id);
      const text = (userId: string, id: string) =>
        as(userId, (trx) => firstPart(trx, pepper, userId, id));
      expect(await text(ann, runId)).toBe("Two.");
      expect(await unread(ann)).toBe(1);

      const [{ part_of: first } = { part_of: "" }] = await rows(
        sql<{ part_of: string }>`select part_of from app.schedule_runs
          where id = ${runId}`,
      );
      const missing = async (userId: string, id: string) =>
        expect(text(userId, id)).rejects.toBeInstanceOf(NotFoundError);
      await missing(bob, runId);
      await missing(ann, first);
      await asOwner(
        ctx.db,
        sql`update app.schedule_runs set sealed = null, nonce = null
          where id = ${first}`,
      );
      await missing(ann, runId);
    });

    it("a second part of someone who left a team meanwhile gets no text made in it", async () => {
      const ann = await person();
      const s = await make(ann, { personal: true });
      const runId = await secondPart(ann, s.id, NOW, ["t1", "t2"]);
      const text = () => as(ann, (trx) => firstPart(trx, pepper, ann, runId));
      // Before its start it has no teams.
      await expect(text()).rejects.toBeInstanceOf(NotFoundError);
      await start(ann, runId, ["t2", "t3"]);
      await expect(text()).rejects.toBeInstanceOf(NotFoundError);
      await start(ann, runId, ["t1", "t2", "t3"]);
      expect(await text()).toBe("Two.");
    });

    it("a new personal key, a removal, a sweep and a finish at once do not deadlock", async ({
      skip,
    }) => {
      if (ctx.db.engine !== "postgres") skip();
      /** Both wait for what `row` locks, the first before the second, and then both end. */
      const race = async (
        row: RawBuilder<unknown>,
        first: () => Promise<unknown>,
        second: () => Promise<unknown>,
      ) => {
        const hold = await held((wait) =>
          withOwnerTx(ctx.db, async (trx) => {
            await row.execute(trx);
            await wait(trx);
          }),
        );
        const one = first();
        await waiting(1);
        const two = second();
        await waiting(2);
        hold.release();
        const ends = await Promise.allSettled([hold.over, one, two]);
        expect(ends.filter((e) => e.status === "rejected")).toEqual([]);
      };
      /** A person with a folder, and a second answer in each of two schedules, the first with the lower id. */
      const someone = async () => {
        const id = await person();
        const dek = await ownKey(id);
        await as(id, (trx) => turnFolderOn(trx, pepper, id, dek));
        const schedules: string[] = [];
        for (const [i, start] of ["0", "f"].entries()) {
          const made = (await make(id, { personal: true })).id;
          const to = `${start}${made.slice(1)}`;
          await asOwner(
            ctx.db,
            sql`update app.schedules set id = ${to} where id = ${made}`,
          );
          const runId = await secondPart(id, to, NOW + i);
          await done(id, runId, "Two.", NOW + i, dek);
          schedules.push(to);
        }
        return { id, dek, schedules };
      };
      const lockSchedule = (id = "") =>
        sql`select 1 from app.schedules where id = ${id} for update`;
      // For a person who leaves halfway. A row policy would refuse their write
      // before it waits, and the owner is held by none.
      const asLeaver = <T>(fn: (trx: Tx) => Promise<T>) =>
        withOwnerTx(ctx.db, fn);

      // The clear has the lower schedule. With the folder's key changed before
      // the schedules are locked, it would then wait for the key.
      const ann = await someone();
      await leave(ann.id);
      await race(
        lockSchedule(ann.schedules[1]),
        () => system((trx) => clearSchedules(trx, ann.id)),
        () =>
          asLeaver((trx) => replaceKey(trx, ann.id, ann.dek, randomBytes(32))),
      );

      // The new key goes by id and the sweep by place in the table, here the
      // other way. Without the schedules locked, each has a run the other wants.
      const bob = await someone();
      await asOwner(ctx.db, sql`truncate app.schedule_runs`);
      const ids = ["3", "2", "1"].map((d) => `${d}${randomUUID().slice(1)}`);
      for (const [i, runId] of ids.entries()) {
        const { sealed, nonce } = await sealOwn(bob.dek, bob.id, runId, "Two.");
        await asOwner(
          ctx.db,
          sql`insert into app.schedule_runs (id, schedule_id, user_id, kind, part_of,
              due_at, claimed_at, boot, ended_at, outcome, sealed, nonce)
            select ${runId}, ${bob.schedules[0]}, ${bob.id}, 'finish', ${randomUUID()},
              t, t, ${BOOT}, t, 'done', ${sealed}, ${nonce}
            from (values (${new Date(NOW + i)}::timestamptz)) v (t)`,
        );
      }
      await race(
        sql`select 1 from app.schedule_runs where id = ${ids[1]} for update`,
        () =>
          as(bob.id, (trx) =>
            replaceKey(trx, bob.id, bob.dek, randomBytes(32)),
          ),
        () => sweep(NOW + 31 * DAY),
      );

      // With the schedule locked before the person, the finish would have it
      // and wait for the purge, which has the person and waits for the schedule.
      const cat = await someone();
      const runId = await secondPart(cat.id, cat.schedules[0] ?? "", NOW + 5);
      await leave(cat.id);
      await race(
        lockSchedule(cat.schedules[0]),
        () =>
          asLeaver((trx) =>
            finishRun(
              trx,
              pepper,
              cat.id,
              runId,
              { outcome: "done", answer: "Two.", dek: cat.dek },
              NOW,
            ),
          ),
        () => purge(cat.id),
      );
    });

    it("a new personal key seals the folder's notes again before it locks the schedules", async ({
      skip,
    }) => {
      if (ctx.db.engine !== "postgres") skip();
      const id = await person();
      const dek = await ownKey(id);
      await as(id, (trx) => turnFolderOn(trx, pepper, id, dek));
      const s = await make(id, { personal: true });
      await done(id, await secondPart(id, s.id), "Two.", NOW, dek);
      const note = await as(id, (trx) =>
        createNote(
          trx,
          { userId: id, sessionId: "s", orgRole: "member", teamIds: [] },
          { scope: "personal", ownerId: id },
          { path: "a.md", title: "a", body: "a", automation: true },
          dek,
        ),
      );
      const hold = await held((wait) =>
        withOwnerTx(ctx.db, async (trx) => {
          await sql`select 1 from app.note_revisions
            where note_id = ${note.id} for update`.execute(trx);
          await wait(trx);
        }),
      );
      const replaced = as(id, (trx) =>
        replaceKey(trx, id, dek, randomBytes(32)),
      );
      // It has come to the folder's note, and stands there.
      await waiting(1);
      const refused = await asOwner(
        ctx.db,
        sql`select 1 from app.schedules where id = ${s.id} for update nowait`,
      ).then(
        () => null,
        (e: Error) => e.message,
      );
      hold.release();
      await Promise.all([hold.over, replaced]);
      expect(refused).toBeNull();
    });

    it("the third failure in a row pauses, a success between starts the count again, and SANDBOX does not count", async () => {
      const ann = await person();
      const s = await make(ann, { mail: false }, NOW + DAY);
      let at = NOW;
      const end = async (how: "done" | "interrupted" | Reason) => {
        const { runId } = await byHand(ann, s.id, at++);
        if (how === "done") return done(ann, runId);
        if (how !== "interrupted") return fail(ann, runId, how);
        return as(ann, (trx) =>
          finishRun(
            trx,
            pepper,
            ann,
            runId,
            { outcome: "interrupted", reason: "access" },
            NOW,
          ),
        );
      };
      const goesOn = { paused: false, mail: false };
      for (const how of [
        "MODEL",
        "EMPTY",
        "done",
        "TIMEOUT",
        "SANDBOX",
        "SANDBOX",
        "interrupted",
        "run",
      ] as const) {
        expect(await end(how)).toEqual(goesOn);
      }
      expect((await get(ann, s.id)).paused).toBeNull();
      expect(await end("TOO_LONG")).toEqual({ paused: true, mail: false });
      expect(await get(ann, s.id)).toMatchObject({
        paused: "failures",
        nextDueAt: null,
      });
      // One by hand after it: paused already.
      expect(await end("MODEL")).toEqual(goesOn);
      expect((await list(ann)).map((r) => r.reason).slice(0, 4)).toEqual([
        "MODEL",
        "TOO_LONG",
        "run",
        "access",
      ]);
    });

    it("the sweep deletes answers past the kept days, and everything of a person with no member row, and pauses a schedule unread for 30 days", async () => {
      const [ann, gone] = [await person(), await person()];
      const s = await make(ann);
      const run = await answered(ann, s.id);
      await answered(gone, (await make(gone)).id);
      await set({ keepDays: 7 });
      const count = async (who: string) =>
        (
          await rows(sql<{ n: number }>`select
            (select count(*) from app.schedule_keys where user_id = ${who})::int
            + (select count(*) from app.schedules where user_id = ${who})::int
            + (select count(*) from app.schedule_runs where user_id = ${who})::int as n`)
        )[0]?.n;
      const sealed = async () =>
        (
          await rows(
            sql<{ kept: boolean }>`select sealed is not null as kept
              from app.schedule_runs where id = ${run}`,
          )
        ).map((r) => r.kept);

      // Out of the list by its age, before any sweep.
      const kept = NOW + 7 * DAY;
      expect(await list(ann, [], kept)).toHaveLength(1);
      expect(await unread(ann, [], kept)).toBe(1);
      expect(await list(ann, [], kept + 1)).toEqual([]);
      expect(await unread(ann, [], kept + 1)).toBe(0);
      await expect(read(ann, run, [], kept + 1)).rejects.toBeInstanceOf(
        NotFoundError,
      );

      await leave(gone);
      expect(await count(gone)).toBe(3);
      expect(await sweep(kept)).toBe(0);
      expect(await count(gone)).toBe(0);
      expect(await sealed()).toEqual([true]);
      expect(await sweep(kept + 1)).toBe(0);
      expect(await sealed()).toEqual([false]);
      // More days bring no text back, so neither does the list.
      await set({ keepDays: 30 });
      expect(await list(ann, [], kept + 1)).toEqual([]);
      expect(await unread(ann, [], kept + 1)).toBe(0);

      expect(await sweep(NOW + 30 * DAY)).toBe(0);
      expect(await sweep(NOW + 30 * DAY + 1)).toBe(1);
      expect((await get(ann, s.id)).paused).toBe("unread");
      expect(await sweep(NOW + 62 * DAY)).toBe(0);
      expect(await sealed()).toEqual([false]);
      await sweep(NOW + 62 * DAY + 1);
      expect(await sealed()).toEqual([]);
    });

    it("a clear refuses a member, and deletes the schedules, answers and key of someone who has left", async () => {
      const [ann, bob] = [await person(), await person()];
      for (const who of [ann, bob]) await answered(who, (await make(who)).id);
      await make(ann);
      const clear = () => system((trx) => clearSchedules(trx, ann));
      const left = async () =>
        (
          await rows(
            sql<{ user_id: string }>`select user_id from app.schedule_keys
              union all select user_id from app.schedules
              union all select user_id from app.schedule_runs`,
          )
        )
          .map((r) => r.user_id)
          .filter((id) => [ann, bob].includes(id))
          .sort();
      await expect(clear()).rejects.toMatchObject({ code: "AIO03" });
      expect(await left()).toHaveLength(7);
      await leave(ann);
      expect(await clear()).toBe(2);
      expect(await left()).toEqual([bob, bob, bob]);
      expect(await clear()).toBe(0);
    });

    it("a clear and a sweep delete the server's copy of a leaver's folder key and leave their own", async () => {
      const [ann, bob, gone, never] = [
        await person(),
        await person(),
        await person(),
        await person(),
      ];
      for (const who of [ann, bob, gone, never]) await folder(who);
      await make(gone);
      for (const who of [bob, gone, never]) await leave(who);
      const both = [{ own: true, server: true }];
      const ownOnly = [{ own: true, server: false }];

      expect(await system((trx) => clearSchedules(trx, gone))).toBe(1);
      expect(await folderKey(gone)).toEqual(ownOnly);
      expect(await folderKey(never)).toEqual(both);
      // Someone who never had a schedule.
      expect(await system((trx) => clearSchedules(trx, never))).toBe(0);
      expect(await folderKey(never)).toEqual(ownOnly);
      expect(await folderKey(bob)).toEqual(both);

      await sweep(NOW);
      expect(await folderKey(bob)).toEqual(ownOnly);
      expect(await folderKey(ann)).toEqual(both);
    });

    it("a purge deletes the row", async () => {
      const [ann, gone] = [await person(), await person()];
      for (const who of [ann, gone]) await folder(who);
      await leave(gone);
      await purge(gone);
      expect(await folderKey(gone)).toEqual([]);
      expect(await folderKey(ann)).toEqual([{ own: true, server: true }]);
    });

    for (const act of ["purge", "clear"] as const) {
      it(`a ${act} and a sweep at once do not deadlock`, async () => {
        const [gone, ann] = [await person(), await person()];
        await folder(gone);
        const [first, last] = [await make(gone), await make(ann)];
        // The sweep locks by id, so it holds the leaver's when it comes to the held one.
        const [low, high] = [`0${first.id.slice(1)}`, `f${last.id.slice(1)}`];
        for (const [from, to] of [
          [first.id, low],
          [last.id, high],
        ]) {
          await asOwner(
            ctx.db,
            sql`update app.schedules set id = ${to} where id = ${from}`,
          );
        }
        await leave(gone);
        const hold = await held((wait) =>
          withOwnerTx(ctx.db, async (trx) => {
            await sql`select 1 from app.schedules where id = ${high}
              for update`.execute(trx);
            await wait(trx);
          }),
        );
        const sweeping = sweep(NOW);
        await waiting(1);
        // It comes to the leaver's schedule, which the sweep has. With the key
        // changed before that, the sweep would then wait for the key.
        const acting =
          act === "purge"
            ? purge(gone)
            : system((trx) => clearSchedules(trx, gone));
        await waiting(2);
        hold.release();
        const ends = await Promise.allSettled([hold.over, sweeping, acting]);
        expect(ends.filter((e) => e.status === "rejected")).toEqual([]);
        expect(await folderKey(gone)).toEqual(
          act === "purge" ? [] : [{ own: true, server: false }],
        );
      });
    }
  },
  { authMigrations: seedMembers },
);

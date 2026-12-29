import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { recordUsage } from "../budget/budget.js";
import type { Config } from "../config/config.js";
import { DecryptError } from "../crypto/aead.js";
import { openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";
import { type RawBuilder, type Tx, withSystem, withUser } from "../db/tx.js";
import { NotFoundError } from "../notes/repo.js";
import {
  asAuthOwner,
  asOwner,
  createTestDatabase,
  dumpSql,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
} from "../testing/index.js";
import {
  changeSchedule,
  createSchedule,
  deleteSchedule,
  getSchedule,
  listSchedules,
  MAX_ACTIVE,
  pauseSchedule,
  resumeSchedule,
  type ScheduleInput,
  TooManySchedulesError,
} from "./schedules.js";
import { ScheduleInputError, zoneOf } from "./zones.js";

const pepper = Buffer.alloc(32, 7);
const DAILY = [1, 2, 3, 4, 5, 6, 7];
const WEEKDAYS = [1, 2, 3, 4, 5];
/** A Friday, 07:00 in New York. */
const NOW = Date.parse("2027-01-15T12:00:00Z");
const HOUR = 3_600_000;

const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  name: "Morning brief",
  prompt: "What changed since yesterday?",
  mail: true,
  personal: false,
  at: "07:00",
  days: DAILY,
  zone: "America/New_York",
  ...over,
});

const field = (f: ScheduleInputError["field"]) =>
  expect.objectContaining({ field: f });
const code = (c: string) => expect.objectContaining({ code: c });

// Idempotent, because a second migrate runs the auth statements again.
const seedMembers = async () => [
  ...(await stubAuthTables()),
  `insert into auth.member (id, "organizationId", "userId", role) values
     ('m-own', 'o1', 'own', 'owner'), ('m-adm', 'o1', 'adm', 'admin')
     on conflict do nothing`,
];

forEachEngine(
  "schedules",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);
    const rows = async <T>(query: RawBuilder<T>) =>
      (await asOwner(ctx.db, query)).rows;

    /** A new member, so no other test's schedules count. */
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
    const make = (
      userId: string,
      over: Partial<ScheduleInput> = {},
      now = NOW,
    ) =>
      as(userId, (trx) =>
        createSchedule(trx, pepper, userId, input(over), now),
      );
    const get = (userId: string, id: string) =>
      as(userId, (trx) => getSchedule(trx, pepper, userId, id));
    const change = (
      userId: string,
      id: string,
      over: Partial<ScheduleInput>,
      now = NOW,
    ) =>
      as(userId, (trx) =>
        changeSchedule(trx, pepper, userId, id, input(over), now),
      );
    const pause = (userId: string, id: string) =>
      as(userId, (trx) => pauseSchedule(trx, userId, id));
    const resume = (userId: string, id: string, now = NOW) =>
      as(userId, (trx) => resumeSchedule(trx, userId, id, now));

    /** As the runner's own pauses do. */
    const pausedAs = (id: string, cause: string, zone?: string) =>
      asOwner(
        ctx.db,
        sql`update app.schedules set paused = ${cause}, next_due_at = null,
          failures = 3, zone = coalesce(${zone ?? null}, zone) where id = ${id}`,
      );
    const run = async (userId: string, scheduleId: string) => {
      const id = randomUUID();
      await asOwner(
        ctx.db,
        sql`insert into app.schedule_runs (id, schedule_id, user_id, kind, due_at, claimed_at, boot)
          values (${id}, ${scheduleId}, ${userId}, 'now', ${new Date(NOW)}, ${new Date(NOW)}, ${randomUUID()})`,
      );
      return id;
    };

    it("a schedule reads back as it was made, is changed and deleted, and someone else's is not found", async () => {
      const [ann, bob] = [await person(), await person()];
      const made = await make(ann, {
        name: "  Brief  ",
        days: [5, 1],
        mail: false,
      });
      expect(made).toMatchObject({
        name: "Brief",
        prompt: "What changed since yesterday?",
        at: "07:00",
        days: [1, 5],
        zone: "America/New_York",
        mail: false,
        paused: null,
      });
      expect(await get(ann, made.id)).toEqual(made);
      const second = await make(ann, { name: "Second" });
      const list = (userId: string) =>
        as(userId, (trx) => listSchedules(trx, pepper, userId));
      expect((await list(ann)).map((s) => s.id)).toEqual([made.id, second.id]);
      expect(await list(bob)).toEqual([]);

      const changed = await change(ann, made.id, {
        name: "Later",
        prompt: "And now?",
        at: "09:30",
      });
      expect(changed).toMatchObject({
        id: made.id,
        name: "Later",
        prompt: "And now?",
        at: "09:30",
        mail: true,
        nextDueAt: new Date("2027-01-15T14:30:00Z"),
      });
      expect(await get(ann, made.id)).toEqual(changed);

      for (const act of [
        () => get(bob, made.id),
        () => change(bob, made.id, {}),
        () => pause(bob, made.id),
        () => resume(bob, made.id),
        () => as(bob, (trx) => deleteSchedule(trx, bob, made.id)),
      ]) {
        await expect(act()).rejects.toBeInstanceOf(NotFoundError);
      }
      await as(ann, (trx) => deleteSchedule(trx, ann, made.id));
      await expect(get(ann, made.id)).rejects.toBeInstanceOf(NotFoundError);
      expect((await list(ann)).map((s) => s.id)).toEqual([second.id]);
    });

    it("each part that does not fit is refused by its field", async () => {
      const ann = await person();
      for (const [f, over] of [
        ["name", { name: "   " }],
        ["name", { name: "n".repeat(101) }],
        ["name", { name: "🌅".repeat(101) }],
        ["name", { name: "a\nb" }],
        ["prompt", { prompt: "" }],
        ["prompt", { prompt: " \n " }],
        ["prompt", { prompt: `${"é".repeat(16_384)}a` }],
        ["at", { at: "7:00" }],
        ["at", { at: "24:00" }],
        ["at", { at: "07:00:30" }],
        ["days", { days: [] }],
        ["days", { days: [1, 1] }],
        ["days", { days: [0] }],
        ["days", { days: [8] }],
        ["days", { days: [1.5] }],
      ] as const) {
        await expect(
          make(ann, { ...over, days: "days" in over ? [...over.days] : DAILY }),
        ).rejects.toEqual(field(f));
      }
      const most = { name: "n".repeat(100), prompt: "é".repeat(16_384) };
      expect(await make(ann, most)).toMatchObject(most);
      // Characters, not UTF-16 units.
      const emoji = { name: "🌅".repeat(100) };
      expect(await make(ann, emoji)).toMatchObject(emoji);
    });

    it("the text of a schedule is in no column and no dump", async () => {
      const ann = await person();
      const canary = `canary-${randomUUID()}`;
      const s = await make(ann, {
        name: canary,
        prompt: `Tell me about ${canary}`,
      });
      await run(ann, s.id);
      let text = "";
      for (const t of ["schedule_keys", "schedules", "schedule_runs"]) {
        const found = await rows(
          sql<{
            row: string;
          }>`select t::text as row from ${sql.table(`app.${t}`)} t
            where user_id = ${ann}`,
        );
        expect({ [t]: found.length }).toEqual({ [t]: 1 });
        text += found[0]?.row;
      }
      if (ctx.db.engine === "pglite") text += await dumpSql(ctx.db);
      expect(text).toContain(ann);
      expect(text).not.toContain(canary);
      // A bytea column shows as hex.
      expect(text).not.toContain(Buffer.from(canary).toString("hex"));
      expect((await get(ann, s.id)).name).toBe(canary);
    });

    it("a person's rows are theirs alone", async () => {
      const [ann, bob] = [await person(), await person()];
      const s = await make(ann);
      const mine = await make(bob);
      const r = await run(ann, s.id);
      const tables = ["schedule_keys", "schedules", "schedule_runs"];
      const count = (t: string) => async (trx: Tx) =>
        (
          await sql<{ n: number }>`select count(*)::int as n
            from ${sql.table(`app.${t}`)} where user_id = ${ann}`.execute(trx)
        ).rows[0]?.n;
      for (const t of tables) {
        expect({ [t]: await as(ann, count(t)) }).toEqual({ [t]: 1 });
        for (const other of [bob, "own", "adm"]) {
          expect({ [t]: await as(other, count(t)) }).toEqual({ [t]: 0 });
        }
        expect({ [t]: await withSystem(ctx.db, count(t)) }).toEqual({ [t]: 0 });
      }

      const insertKey = (userId: string) =>
        sql`insert into app.schedule_keys (user_id, wrapped)
          values (${userId}, decode(repeat('00', 60), 'hex'))`;
      const insertSchedule = (userId: string) =>
        sql`insert into app.schedules (user_id, sealed, nonce, at_time, days, zone, paused)
          values (${userId}, '', decode(repeat('00', 12), 'hex'), '07:00', '{1}', 'UTC', 'person')`;
      const insertRun = (userId: string) =>
        sql`insert into app.schedule_runs (schedule_id, user_id, kind, due_at, claimed_at, boot)
          values (${mine.id}, ${userId}, 'now', now(), now(), ${randomUUID()})`;
      for (const actor of [bob, "adm"]) {
        for (const insert of [insertKey, insertSchedule, insertRun]) {
          await expect(
            as(actor, (trx) => insert(`${ann}-2`).execute(trx)),
          ).rejects.toEqual(code("42501"));
        }
        for (const q of [
          sql`update app.schedules set mail = false where id = ${s.id} returning id`,
          sql`delete from app.schedules where id = ${s.id} returning id`,
          sql`update app.schedule_runs set reason = 'x' where id = ${r} returning id`,
        ]) {
          expect((await as(actor, (trx) => q.execute(trx))).rows).toEqual([]);
        }
      }
      expect(await get(ann, s.id)).toEqual(s);

      // Nor may a run of bob's own hang on ann's schedule.
      const own = await run(bob, mine.id);
      const tied = [
        sql`insert into app.schedule_runs
            (schedule_id, user_id, kind, due_at, claimed_at, boot, ended_at, outcome)
          values (${s.id}, ${bob}, 'due', ${s.nextDueAt}, now(), ${randomUUID()}, now(), 'done')`,
        sql`update app.schedule_runs set schedule_id = ${s.id}, due_at = now()
          where id = ${own}`,
      ].map((q) =>
        as(bob, (trx) => q.execute(trx)).then(
          () => "allowed",
          (e: { code?: string }) => e.code,
        ),
      );
      expect(await Promise.all(tied)).toEqual(["23503", "23503"]);

      // Someone who has left: a write is refused, not silently nothing.
      await leave(ann);
      for (const q of [
        insertKey(ann),
        insertSchedule(ann),
        insertRun(ann),
        sql`update app.schedules set mail = false where id = ${s.id}`,
        sql`update app.schedule_runs set reason = 'x' where id = ${r}`,
      ]) {
        await expect(as(ann, (trx) => q.execute(trx))).rejects.toEqual(
          code("42501"),
        );
      }
      const gone = await as(ann, (trx) =>
        sql`delete from app.schedules where id = ${s.id} returning id`.execute(
          trx,
        ),
      );
      expect(gone.rows).toEqual([]);
    });

    it("the database refuses days that make no week, a time beside a pause, and a second run going", async () => {
      const [ann, bob] = [await person(), await person()];
      const [s, other] = [await make(ann), await make(ann)];
      const set = (what: RawBuilder<unknown>) =>
        asOwner(
          ctx.db,
          sql`update app.schedules set ${what} where id = ${s.id}`,
        );
      for (const what of [
        sql`days = '{}'`,
        sql`days = '{1,1}'`,
        sql`days = '{0}'`,
        sql`days = '{1,8}'`,
        sql`days = '{1,null}'`,
        sql`paused = 'person'`,
        sql`next_due_at = null`,
        sql`paused = 'other', next_due_at = null`,
      ]) {
        await expect(set(what)).rejects.toEqual(code("23514"));
      }
      await run(ann, s.id);
      await expect(run(ann, other.id)).rejects.toMatchObject({
        code: "23505",
        constraint: "schedule_runs_one_going",
      });
      // Someone else's run goes beside it.
      await run(bob, (await make(bob)).id);
    });

    it("one row's sealed text does not open in another row", async () => {
      const [ann, bob] = [await person(), await person()];
      const [a, b, c] = [await make(ann), await make(ann), await make(bob)];
      const copy = (from: string, to: string) =>
        asOwner(
          ctx.db,
          sql`update app.schedules t set sealed = f.sealed, nonce = f.nonce
            from app.schedules f where f.id = ${from} and t.id = ${to}`,
        );
      await copy(a.id, b.id);
      await expect(get(ann, b.id)).rejects.toBeInstanceOf(DecryptError);
      // With the key copied too, the key does not open either, for reading or for a new one.
      await copy(a.id, c.id);
      await asOwner(
        ctx.db,
        sql`update app.schedule_keys t set wrapped = f.wrapped
          from app.schedule_keys f where f.user_id = ${ann} and t.user_id = ${bob}`,
      );
      await expect(get(bob, c.id)).rejects.toBeInstanceOf(DecryptError);
      await expect(make(bob)).rejects.toBeInstanceOf(DecryptError);
      expect((await get(ann, a.id)).name).toBe("Morning brief");
    });

    /** The next `n` times, each asked for at the one before. */
    const times = async (
      over: Partial<ScheduleInput>,
      after: string,
      n: number,
    ) => {
      const ann = await person();
      let s = await make(ann, over, Date.parse(after));
      const out = [s.nextDueAt?.toISOString()];
      while (out.length < n) {
        await pause(ann, s.id);
        await resume(ann, s.id, s.nextDueAt?.getTime());
        s = await get(ann, s.id);
        out.push(s.nextDueAt?.toISOString());
      }
      return out;
    };

    it("07:00 on weekdays in New York stays 07:00 across both 2027 clock changes", async () => {
      expect(
        await times({ days: WEEKDAYS }, "2027-03-11T17:00:00Z", 3),
      ).toEqual([
        "2027-03-12T12:00:00.000Z",
        "2027-03-15T11:00:00.000Z",
        "2027-03-16T11:00:00.000Z",
      ]);
      expect(
        await times({ days: WEEKDAYS }, "2027-11-04T17:00:00Z", 3),
      ).toEqual([
        "2027-11-05T11:00:00.000Z",
        "2027-11-08T12:00:00.000Z",
        "2027-11-09T12:00:00.000Z",
      ]);
    });

    it("a time that does not exist runs once that day, and one that comes twice runs once", async () => {
      // 14 March 2027 in New York has no 02:30, and 7 November has 01:30 twice.
      expect(await times({ at: "02:30" }, "2027-03-12T17:00:00Z", 3)).toEqual([
        "2027-03-13T07:30:00.000Z",
        "2027-03-14T07:30:00.000Z",
        "2027-03-15T06:30:00.000Z",
      ]);
      expect(await times({ at: "01:30" }, "2027-11-05T17:00:00Z", 3)).toEqual([
        "2027-11-06T05:30:00.000Z",
        "2027-11-07T06:30:00.000Z",
        "2027-11-08T06:30:00.000Z",
      ]);
      expect(
        await times(
          { at: "02:30", zone: "Europe/Berlin" },
          "2027-10-29T12:00:00Z",
          3,
        ),
      ).toEqual([
        "2027-10-30T00:30:00.000Z",
        "2027-10-31T01:30:00.000Z",
        "2027-11-01T01:30:00.000Z",
      ]);
    });

    it("an old zone name is stored as its modern one, and an unknown name, Foo5 and a name Node cannot use are refused", async () => {
      const ann = await person();
      const s = await make(ann, { zone: "Asia/Calcutta" });
      expect(s.zone).toBe("Asia/Kolkata");
      const old = [
        ["Africa/Asmera", "Africa/Asmara"],
        ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
        ["America/Catamarca", "America/Argentina/Catamarca"],
        ["America/Cordoba", "America/Argentina/Cordoba"],
        ["America/Godthab", "America/Nuuk"],
        ["America/Indianapolis", "America/Indiana/Indianapolis"],
        ["America/Jujuy", "America/Argentina/Jujuy"],
        ["America/Louisville", "America/Kentucky/Louisville"],
        ["America/Mendoza", "America/Argentina/Mendoza"],
        ["Asia/Calcutta", "Asia/Kolkata"],
        ["Asia/Katmandu", "Asia/Kathmandu"],
        ["Asia/Rangoon", "Asia/Yangon"],
        ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
        ["Atlantic/Faeroe", "Atlantic/Faroe"],
        ["Europe/Kiev", "Europe/Kyiv"],
        ["Pacific/Enderbury", "Pacific/Kanton"],
        ["Pacific/Ponape", "Pacific/Pohnpei"],
        ["Pacific/Truk", "Pacific/Chuuk"],
        ["CET", "Europe/Brussels"],
        ["EET", "Europe/Athens"],
        ["MET", "Europe/Brussels"],
        ["WET", "Europe/Lisbon"],
      ] as const;
      for (const [was, is] of old) {
        expect(await as(ann, (trx) => zoneOf(trx, was))).toBe(is);
      }
      for (const zone of [
        "Mars/Base",
        "Foo5",
        "",
        "america/new_york",
        "constructor",
        "UTC\0",
        // In PostgreSQL's list, and no zone to Node.
        "posixrules",
        "localtime",
        "Factory",
      ]) {
        await expect(make(ann, { zone })).rejects.toEqual(field("zone"));
        await expect(change(ann, s.id, { zone })).rejects.toBeInstanceOf(
          ScheduleInputError,
        );
      }
      expect((await get(ann, s.id)).zone).toBe("Asia/Kolkata");
    });

    it("a schedule in CET, EET, MET or WET keeps its local time in summer", async () => {
      const ann = await person();
      for (const [zone, name, next] of [
        ["CET", "Europe/Brussels", "2027-07-02T05:00:00Z"],
        ["EET", "Europe/Athens", "2027-07-02T04:00:00Z"],
        ["MET", "Europe/Brussels", "2027-07-02T05:00:00Z"],
        ["WET", "Europe/Lisbon", "2027-07-02T06:00:00Z"],
      ] as const) {
        const s = await make(ann, { zone }, Date.parse("2027-07-01T12:00:00Z"));
        expect(s).toMatchObject({ zone: name, nextDueAt: new Date(next) });
      }
    });

    it("the sixth active schedule is refused, also when two are made at once, and a paused one does not count", async () => {
      const ann = await person();
      const first = await make(ann);
      for (let i = 2; i < MAX_ACTIVE; i++) await make(ann);
      const paused = await make(ann);
      await pause(ann, paused.id);

      // Two transactions at once, for the one place that is left. PGlite runs them in turn.
      const add = () =>
        as(ann, async (trx) => {
          await createSchedule(trx, pepper, ann, input(), NOW);
          await delay(100);
        }).then(
          () => "made",
          (e: Error) => e.constructor.name,
        );
      expect((await Promise.all([add(), add()])).sort()).toEqual([
        "TooManySchedulesError",
        "made",
      ]);

      const full = expect.any(TooManySchedulesError);
      await expect(make(ann)).rejects.toEqual(full);
      await expect(resume(ann, paused.id)).rejects.toEqual(full);
      await pause(ann, first.id);
      await resume(ann, paused.id);
      // One that is active already takes no second place.
      await resume(ann, paused.id);
      await expect(make(ann)).rejects.toEqual(full);
      // Another person has a five of their own.
      await make(await person());
    });

    it("pausing clears the next time, and resuming sets the next one after now, not one that was missed", async () => {
      const ann = await person();
      const s = await make(ann);
      expect(s.nextDueAt).toEqual(new Date("2027-01-16T12:00:00Z"));
      await pause(ann, s.id);
      expect(await get(ann, s.id)).toMatchObject({
        paused: "person",
        nextDueAt: null,
      });
      // An edit leaves it paused.
      expect(await change(ann, s.id, { at: "08:00" })).toMatchObject({
        at: "08:00",
        paused: "person",
        nextDueAt: null,
      });
      const later = Date.parse("2027-01-20T13:30:00Z");
      await resume(ann, s.id, later);
      expect(await get(ann, s.id)).toMatchObject({
        paused: null,
        nextDueAt: new Date("2027-01-21T13:00:00Z"),
      });

      // Paused by the runner: a pause by hand keeps that cause, and resuming starts the counts again.
      await pausedAs(s.id, "failures");
      await pause(ann, s.id);
      expect((await get(ann, s.id)).paused).toBe("failures");
      await resume(ann, s.id, later + HOUR);
      expect(
        await rows(
          sql`select failures, last_opened_at, paused from app.schedules where id = ${s.id}`,
        ),
      ).toEqual([
        { failures: 0, last_opened_at: new Date(later + HOUR), paused: null },
      ]);
    });

    it("a due schedule keeps its time through a new name, prompt or mail box, and a changed time, day or zone moves it past now", async () => {
      const ann = await person();
      const timing = { days: [1, 5], zone: "Asia/Kolkata" };
      const due = new Date("2027-01-15T01:30:00Z");
      const waiting = async () => {
        const s = await make(ann, timing, NOW - 24 * HOUR);
        expect(s.nextDueAt).toEqual(due);
        return s.id;
      };
      const id = await waiting();
      for (const over of [
        { name: "Renamed" },
        { prompt: "And now?" },
        { mail: false },
        // The same timing, written another way.
        { days: [5, 1], zone: "Asia/Calcutta" },
      ]) {
        const s = await change(ann, id, { ...timing, ...over });
        expect(s).toMatchObject({ ...over, ...timing, nextDueAt: due });
      }
      for (const [over, next] of [
        [{ at: "07:30" }, "2027-01-18T02:00:00Z"],
        [{ days: [1, 6] }, "2027-01-16T01:30:00Z"],
        [{ zone: "UTC" }, "2027-01-18T07:00:00Z"],
      ] as const) {
        const other = await waiting();
        const s = await change(ann, other, {
          ...timing,
          ...over,
          days: "days" in over ? [...over.days] : timing.days,
        });
        expect(s.nextDueAt).toEqual(new Date(next));
      }
    });

    it("the box for personal notes is stored, listed and changed, and changing it moves no due time", async () => {
      const ann = await person();
      const plain = await make(ann);
      const boxed = await make(ann, { personal: true }, NOW - 24 * HOUR);
      const list = async () =>
        (await as(ann, (trx) => listSchedules(trx, pepper, ann))).map((s) => [
          s.id,
          s.personal,
        ]);
      expect(await list()).toEqual([
        [plain.id, false],
        [boxed.id, true],
      ]);
      // It is due now, so a time worked out again would be tomorrow's.
      expect(boxed.nextDueAt).toEqual(new Date(NOW));
      for (const personal of [false, true]) {
        expect(await change(ann, boxed.id, { personal })).toEqual({
          ...boxed,
          personal,
        });
      }
    });

    it("a changed zone lifts a zone pause and no other, and takes one of the five places", async () => {
      const ann = await person();
      const s = await make(ann);
      const lost = () => pausedAs(s.id, "zone", "Mars/Base");
      const counts = () =>
        rows(
          sql`select failures, last_opened_at from app.schedules where id = ${s.id}`,
        );
      await lost();
      await expect(resume(ann, s.id)).rejects.toEqual(field("zone"));
      const later = NOW + HOUR;
      expect(
        await change(ann, s.id, { zone: "Europe/Kiev" }, later),
      ).toMatchObject({
        zone: "Europe/Kyiv",
        paused: null,
        nextDueAt: new Date("2027-01-16T05:00:00Z"),
      });
      // As a resume does, or an old failure or unopened answer would pause it again.
      const fresh = { failures: 0, last_opened_at: new Date(later) };
      expect(await counts()).toEqual([fresh]);
      // A new timing alone starts no count again.
      await asOwner(
        ctx.db,
        sql`update app.schedules set failures = 2 where id = ${s.id}`,
      );
      await change(ann, s.id, { zone: "UTC" }, later + HOUR);
      expect(await counts()).toEqual([{ ...fresh, failures: 2 }]);
      await pause(ann, s.id);
      expect(await change(ann, s.id, { zone: "UTC" })).toMatchObject({
        paused: "person",
        nextDueAt: null,
      });
      await lost();
      for (let i = 0; i < MAX_ACTIVE; i++) await make(ann);
      await expect(change(ann, s.id, {})).rejects.toBeInstanceOf(
        TooManySchedulesError,
      );
    });

    it("every function the runs will use exists, is refused where it should be, and runs once", async () => {
      await asOwner(ctx.db, sql`delete from app.schedules`);
      const ann = await person();
      const s = await make(ann, {}, NOW - 24 * HOUR);
      const gone = await person();
      await make(gone);
      const boot = randomUUID();
      const at = new Date(NOW);
      const claim = sql<{
        run_id: string;
        schedule_id: string;
        user_id: string;
      }>`select * from app.schedules_claim(${at}, ${boot}, 5)`;
      const interrupt = sql<{ n: number }>`
        select app.schedules_interrupt(${at}, ${randomUUID()}) as n`;
      const sweep = sql<{ n: number }>`select app.schedules_sweep(${at}) as n`;
      const clear = (who: string) =>
        sql<{ n: number }>`select app.schedules_clear(${who}) as n`;
      const system = async <T>(q: RawBuilder<T>) =>
        (await withSystem(ctx.db, (trx) => q.execute(trx))).rows;

      for (const q of [claim, interrupt, sweep, clear(gone)]) {
        await expect(
          as("own", async (trx) => void (await q.execute(trx))),
        ).rejects.toEqual(code("AIO03"));
      }
      expect(await system(claim)).toEqual([]);
      await asOwner(
        ctx.db,
        sql`update app.schedule_settings set month_micros = 1`,
      );
      const claimed = await system(claim);
      expect(claimed).toEqual([
        { run_id: expect.any(String), schedule_id: s.id, user_id: ann },
      ]);
      expect((await get(ann, s.id)).nextDueAt).toEqual(
        new Date("2027-01-16T12:00:00Z"),
      );
      expect(await system(interrupt)).toEqual([{ n: 1 }]);
      expect(
        await rows(
          sql`select kind, due_at, outcome, reason from app.schedule_runs where user_id = ${ann}`,
        ),
      ).toEqual([
        { kind: "due", due_at: at, outcome: "interrupted", reason: "restart" },
      ]);

      await expect(system(clear(gone))).rejects.toEqual(code("AIO03"));
      await leave(gone);
      expect(await system(clear(gone))).toEqual([{ n: 1 }]);
      expect(await system(sweep)).toEqual([{ n: 0 }]);
      await leave(ann);
      await as("own", (trx) =>
        sql`select app.purge_personal(${ann})`.execute(trx),
      );
      expect(
        await rows(
          sql`select user_id from app.schedule_keys where user_id in (${ann}, ${gone})
            union all select user_id from app.schedules where user_id in (${ann}, ${gone})
            union all select user_id from app.schedule_runs where user_id in (${ann}, ${gone})`,
        ),
      ).toEqual([]);
    });

    it("a database at 0013 that holds usage takes 0014, and its rows read as not background", async () => {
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
        await migrate(config, { ...opts, until: "0013_budgets" });
        const older = db ?? (await openDatabase(config));
        for (const userId of ["own", "adm"]) {
          await withUser(older, userId, (trx) =>
            recordUsage(
              trx,
              {
                userId,
                runId: randomUUID(),
                served: {
                  model: null,
                  tokens: {
                    input: 10,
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
              NOW,
            ),
          );
        }
        if (db === undefined) await older.close();
        await migrate(config, opts);
        const after = db ?? (await openDatabase(config));
        try {
          const usage = await asOwner(
            after,
            sql`select user_id, input_tokens::text as input, background
              from app.assistant_usage order by user_id`,
          );
          expect(usage.rows).toEqual([
            { user_id: "adm", input: "10", background: false },
            { user_id: "own", input: "10", background: false },
          ]);
          const s = await withUser(after, "own", (trx) =>
            createSchedule(trx, pepper, "own", input(), NOW),
          );
          expect(s.paused).toBeNull();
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

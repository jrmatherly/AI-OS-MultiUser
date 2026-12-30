import { randomUUID } from "node:crypto";
import { open, seal } from "../crypto/aead.js";
import { sql, type Tx } from "../db/tx.js";
import { NotFoundError } from "../notes/repo.js";
import { ensureScheduleKey, scheduleKey } from "./key.js";
import { ScheduleInputError, zoneOf } from "./zones.js";

/** `at` is "07:00". `days` are 1 for Monday to 7 for Sunday. */
export type Timing = { at: string; days: number[]; zone: string };
export type ScheduleInput = Timing & {
  name: string;
  prompt: string;
  mail: boolean;
  /** An answer waits for a second part that reads the person's other personal notes. Without it a new schedule has false, and a change keeps what is stored. */
  personal?: boolean;
};
export type PausedBy = "person" | "failures" | "unread" | "zone";
export type ScheduleView = Required<ScheduleInput> & {
  id: string;
  paused: PausedBy | null;
  /** Null exactly when it is paused. */
  nextDueAt: Date | null;
  createdAt: Date;
};

export const MAX_ACTIVE = 5;

export class TooManySchedulesError extends Error {
  constructor() {
    super(`At most ${MAX_ACTIVE} schedules can be active`);
  }
}

// Distinct from every other advisory lock key in the repo.
const SCHEDULE_LOCK = 7_301_019;
const MAX_NAME = 100;
const MAX_PROMPT_BYTES = 32_768;
const CONTROL = /\p{Cc}/u;
const AT = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The input as it is stored, or ScheduleInputError with the field. */
async function checked(trx: Tx, input: ScheduleInput): Promise<ScheduleInput> {
  const name = input.name.trim();
  if (name === "" || [...name].length > MAX_NAME || CONTROL.test(name)) {
    throw new ScheduleInputError("name");
  }
  const { prompt, mail, personal, at } = input;
  if (prompt.trim() === "" || Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) {
    throw new ScheduleInputError("prompt");
  }
  if (!AT.test(at)) throw new ScheduleInputError("at");
  const days = [...new Set(input.days)].sort();
  if (
    days.length === 0 ||
    days.length !== input.days.length ||
    !days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)
  ) {
    throw new ScheduleInputError("days");
  }
  const zone = await zoneOf(trx, input.zone);
  return { name, prompt, mail, personal, at, days, zone };
}

/** Held to commit, so two requests of one person cannot both take the last place. Taken before any schedule's row. */
async function lockPerson(trx: Tx, userId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(${SCHEDULE_LOCK}, hashtext(${userId}))`.execute(
    trx,
  );
}

/** Refuses when the person has no place left. The schedule asked for is not active yet. */
async function checkRoom(trx: Tx, userId: string): Promise<void> {
  const active = await trx
    .selectFrom("app.schedules")
    .select("id")
    .where("user_id", "=", userId)
    .where("paused", "is", null)
    .execute();
  if (active.length >= MAX_ACTIVE) throw new TooManySchedulesError();
}

/** The first time after `now`. */
async function nextDue(trx: Tx, t: Timing, now: number): Promise<Date> {
  const r = await sql<{ next: Date | null }>`
    select next from app.schedule_near(${t.at}::time, ${t.days}::int[], ${t.zone},
      ${new Date(now)}::timestamptz)`.execute(trx);
  const next = r.rows[0]?.next;
  if (!next) throw new ScheduleInputError("zone");
  return next;
}

// A row's text opens only in that row.
const aad = (userId: string, id: string) =>
  Buffer.from(`schedule:v1:${userId}:${id}`, "utf8");

async function sealText(
  key: Buffer,
  userId: string,
  id: string,
  { name, prompt }: ScheduleInput,
) {
  const text = Buffer.from(JSON.stringify({ name, prompt }), "utf8");
  const { ciphertext, nonce } = await seal(key, text, aad(userId, id));
  return { sealed: ciphertext, nonce };
}

const select = (trx: Tx, userId: string) =>
  trx
    .selectFrom("app.schedules")
    .select([
      "id",
      "sealed",
      "nonce",
      sql<string>`to_char(at_time, 'HH24:MI')`.as("at"),
      "days",
      "zone",
      "mail",
      "personal",
      "paused",
      "next_due_at",
      "created_at",
    ])
    .where("user_id", "=", userId);

type Row = Awaited<
  ReturnType<ReturnType<typeof select>["executeTakeFirstOrThrow"]>
>;

async function view(
  key: Buffer,
  userId: string,
  row: Row,
): Promise<ScheduleView> {
  const text = await open(
    key,
    { ciphertext: Buffer.from(row.sealed), nonce: Buffer.from(row.nonce) },
    aad(userId, row.id),
  );
  // Sealed by this file, so its shape is known once it opens.
  const { name, prompt } = JSON.parse(text.toString("utf8")) as {
    name: string;
    prompt: string;
  };
  return {
    id: row.id,
    name,
    prompt,
    mail: row.mail,
    personal: row.personal,
    at: row.at,
    days: row.days,
    zone: row.zone,
    paused: row.paused,
    nextDueAt: row.next_due_at,
    createdAt: row.created_at,
  };
}

export async function createSchedule(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: ScheduleInput,
  now: number,
): Promise<ScheduleView> {
  const next = await checked(trx, input);
  await lockPerson(trx, userId);
  await checkRoom(trx, userId);
  const id = randomUUID();
  const key = await ensureScheduleKey(trx, pepper, userId);
  await trx
    .insertInto("app.schedules")
    .values({
      id,
      user_id: userId,
      ...(await sealText(key, userId, id, next)),
      at_time: next.at,
      days: next.days,
      zone: next.zone,
      mail: next.mail,
      personal: next.personal ?? false,
      next_due_at: await nextDue(trx, next, now),
      paused: null,
      last_opened_at: new Date(now),
    })
    .execute();
  return getSchedule(trx, pepper, userId, id);
}

/** The oldest first. */
export async function listSchedules(
  trx: Tx,
  pepper: Buffer,
  userId: string,
): Promise<ScheduleView[]> {
  const rows = await select(trx, userId)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  if (rows.length === 0) return [];
  const key = await scheduleKey(trx, pepper, userId);
  return Promise.all(rows.map((r) => view(key, userId, r)));
}

export async function getSchedule(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  id: string,
): Promise<ScheduleView> {
  const row = await select(trx, userId).where("id", "=", id).executeTakeFirst();
  if (row === undefined) throw new NotFoundError();
  return view(await scheduleKey(trx, pepper, userId), userId, row);
}

/**
 * A paused schedule stays paused, but for one that lost its zone and gets another.
 * The next time changes only with the timing, so an edit of the text or a box
 * loses no run that is due.
 */
export async function changeSchedule(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  id: string,
  input: ScheduleInput,
  now: number,
): Promise<ScheduleView> {
  const next = await checked(trx, input);
  await lockPerson(trx, userId);
  const was = await select(trx, userId)
    .where("id", "=", id)
    .forUpdate()
    .executeTakeFirst();
  if (was === undefined) throw new NotFoundError();
  const lifted = was.paused === "zone" && was.zone !== next.zone;
  const moved =
    was.at !== next.at ||
    was.zone !== next.zone ||
    was.days.join() !== next.days.join();
  if (lifted) await checkRoom(trx, userId);
  const key = await scheduleKey(trx, pepper, userId);
  await trx
    .updateTable("app.schedules")
    .set({
      ...(await sealText(key, userId, id, next)),
      at_time: next.at,
      days: next.days,
      zone: next.zone,
      mail: next.mail,
      personal: next.personal ?? was.personal,
      ...((lifted || (moved && was.paused === null)) && {
        paused: null,
        next_due_at: await nextDue(trx, next, now),
      }),
      // As a resume does.
      ...(lifted && { failures: 0, last_opened_at: new Date(now) }),
    })
    .where("id", "=", id)
    .execute();
  return getSchedule(trx, pepper, userId, id);
}

/** Its runs and their answers go with it. */
export async function deleteSchedule(
  trx: Tx,
  userId: string,
  id: string,
): Promise<void> {
  const r = await trx
    .deleteFrom("app.schedules")
    .where("user_id", "=", userId)
    .where("id", "=", id)
    .executeTakeFirst();
  if (r.numDeletedRows === 0n) throw new NotFoundError();
}

/** One that is paused already keeps its cause. */
export async function pauseSchedule(
  trx: Tx,
  userId: string,
  id: string,
): Promise<void> {
  const r = await trx
    .updateTable("app.schedules")
    .set({
      paused: sql<PausedBy>`coalesce(paused, 'person')`,
      next_due_at: null,
    })
    .where("user_id", "=", userId)
    .where("id", "=", id)
    .executeTakeFirst();
  if (r.numUpdatedRows === 0n) throw new NotFoundError();
}

/** Starts again at the next time after `now`. Changes nothing for one that is not paused. */
export async function resumeSchedule(
  trx: Tx,
  userId: string,
  id: string,
  now: number,
): Promise<void> {
  await lockPerson(trx, userId);
  const row = await select(trx, userId)
    .where("id", "=", id)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) throw new NotFoundError();
  if (row.paused === null) return;
  await checkRoom(trx, userId);
  await trx
    .updateTable("app.schedules")
    .set({
      paused: null,
      next_due_at: await nextDue(trx, row, now),
      failures: 0,
      last_opened_at: new Date(now),
    })
    .where("id", "=", id)
    .execute();
}

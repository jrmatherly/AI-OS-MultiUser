import { open, seal } from "../crypto/aead.js";
import type { ScheduleRunsTable } from "../db/schema.js";
import { sql, type Tx } from "../db/tx.js";
import { confirmKey } from "../keys/user-keys.js";
import { LockedError, NotFoundError } from "../notes/repo.js";
import { scheduleKey } from "./key.js";
import { openOwn, sealOwn } from "./own-answers.js";

// Lock order: the person's lock, then the schedule's row, then its run's, as 0014
// has the last two. Another way deadlocks against a purge, the claim or a
// deletion. `startRun` locks only the run, so its transaction may lock no
// schedule after it.

export type Outcome = NonNullable<ScheduleRunsTable["outcome"]>;
export type Reason =
  // failed
  | "SANDBOX"
  | "MODEL"
  | "TIMEOUT"
  | "TURNS"
  | "EMPTY"
  | "TOO_LONG"
  | "run"
  // skipped
  | "late"
  | "month"
  | "background"
  // interrupted
  | "restart"
  | "access"
  | "stopped"
  | "locked";

/** A run of the person's is still going. They have one at a time. */
export class ScheduleBusyError extends Error {
  constructor() {
    super("A scheduled run of this person is still going");
  }
}

/** The answer was finished already, or a newer one has replaced it. */
export class NotWaitingError extends Error {
  constructor() {
    super("This answer can no longer be finished");
  }
}

/** `runId` is also the meter's run id. */
export type Claimed = { runId: string; scheduleId: string; userId: string };
export type RunView = {
  id: string;
  scheduleId: string;
  kind: ScheduleRunsTable["kind"];
  dueAt: Date;
  /** Null while it runs, as `outcome` is. */
  endedAt: Date | null;
  outcome: Outcome | null;
  reason: Reason | null;
  opened: boolean;
  /** It was made in a team the person has left since. */
  hidden: boolean;
  /** Unlocking and one click can finish it with the person's other notes. */
  waits: boolean;
};

const MAX_FAILURES = 3;

// An answer opens only in its own run's row.
const aad = (userId: string, runId: string) =>
  Buffer.from(`schedule-answer:v1:${userId}:${runId}`, "utf8");

/** A first part's text. */
async function openFirst(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  runId: string,
  row: { sealed: Uint8Array; nonce: Uint8Array },
): Promise<string> {
  const text = await open(
    await scheduleKey(trx, pepper, userId),
    { ciphertext: Buffer.from(row.sealed), nonce: Buffer.from(row.nonce) },
    aad(userId, runId),
  );
  return text.toString("utf8");
}

/** Takes what is due into `slots`, one for each person. In the system context. `boot` is this start of the server. */
export async function claimDue(
  trx: Tx,
  now: number,
  boot: string,
  slots: number,
): Promise<Claimed[]> {
  const r = await sql<Claimed>`
    select run_id as "runId", schedule_id as "scheduleId", user_id as "userId"
    from app.schedules_claim(${new Date(now)}, ${boot}, ${slots})`.execute(trx);
  return r.rows;
}

/** A run by hand, of a paused schedule too. It leaves the next due time alone. */
export async function claimNow(
  trx: Tx,
  userId: string,
  scheduleId: string,
  now: number,
  boot: string,
): Promise<Claimed> {
  const schedule = await trx
    .selectFrom("app.schedules")
    .select("id")
    .where("user_id", "=", userId)
    .where("id", "=", scheduleId)
    .forUpdate()
    .executeTakeFirst();
  if (schedule === undefined) throw new NotFoundError();
  return insertRun(trx, userId, scheduleId, { kind: "now" }, now, boot);
}

/** The schedule's row is locked. */
async function insertRun(
  trx: Tx,
  userId: string,
  scheduleId: string,
  part: { kind: "now" } | { kind: "finish"; part_of: string },
  now: number,
  boot: string,
): Promise<Claimed> {
  const at = new Date(now);
  const run = await trx
    .insertInto("app.schedule_runs")
    .values({
      schedule_id: scheduleId,
      user_id: userId,
      ...part,
      due_at: at,
      claimed_at: at,
      boot,
    })
    .onConflict((c) => c.doNothing())
    .returning("id")
    .executeTakeFirst();
  if (run === undefined) throw new ScheduleBusyError();
  return { runId: run.id, scheduleId, userId };
}

/** Records the teams whose notes the run may read. NotFoundError for one that has ended or gone. */
export async function startRun(
  trx: Tx,
  userId: string,
  runId: string,
  teamIds: string[],
  now: number,
): Promise<void> {
  const r = await trx
    .updateTable("app.schedule_runs")
    .set({ started_at: new Date(now), team_ids: teamIds })
    .where("user_id", "=", userId)
    .where("id", "=", runId)
    .where("ended_at", "is", null)
    .executeTakeFirst();
  if (r.numUpdatedRows === 0n) throw new NotFoundError();
}

/** The schedule of a run, locked. */
const lockScheduleOf = (trx: Tx, userId: string, runId: string) =>
  trx
    .selectFrom("app.schedules")
    .select(["id", "mail", "paused", "failures"])
    .where("user_id", "=", userId)
    .where("id", "=", (eb) =>
      eb
        .selectFrom("app.schedule_runs")
        .select("schedule_id")
        .where("id", "=", runId),
    )
    .forUpdate()
    .executeTakeFirst();

/**
 * Ends a run. `paused` says that this end paused the schedule, `mail` that its
 * owner asked for mail. Null, and nothing changes, for a run that has ended or
 * whose schedule was deleted. Rejects for someone who is no longer a member. A
 * second part neither counts toward a pause nor sends mail.
 */
export async function finishRun(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  runId: string,
  end:
    | {
        outcome: "done";
        answer: string;
        /** It read the person's Automation folder. */
        readFolder?: boolean;
        /**
         * The person's key, for a second part and no other. WrongKeyError,
         * NoUserKeyError or PersonalBusyError, and nothing is stored, when it
         * was replaced or removed or another request holds their space.
         */
        dek?: Buffer;
      }
    | { outcome: Exclude<Outcome, "done">; reason: Reason },
  now: number,
): Promise<{ paused: boolean; mail: boolean } | null> {
  const dek = end.outcome === "done" ? end.dek : undefined;
  if (dek !== undefined) await confirmKey(trx, userId, dek);
  const schedule = await lockScheduleOf(trx, userId, runId);
  if (schedule === undefined) return null;
  const { kind } = await trx
    .selectFrom("app.schedule_runs")
    .select("kind")
    .where("id", "=", runId)
    .executeTakeFirstOrThrow();
  const second = kind === "finish";
  let result:
    | { reason: Reason }
    | { sealed: Buffer; nonce: Buffer; read_folder: boolean };
  if (end.outcome === "done") {
    if (second !== (dek !== undefined)) {
      throw new Error("A second part alone is sealed under the person's key");
    }
    const read_folder = end.readFolder ?? false;
    if (dek !== undefined) {
      const own = await sealOwn(dek, userId, runId, end.answer);
      result = { ...own, read_folder };
    } else {
      const { ciphertext, nonce } = await seal(
        await scheduleKey(trx, pepper, userId),
        Buffer.from(end.answer, "utf8"),
        aad(userId, runId),
      );
      result = { sealed: ciphertext, nonce, read_folder };
    }
  } else result = { reason: end.reason };
  const r = await trx
    .updateTable("app.schedule_runs")
    .set({ ended_at: new Date(now), outcome: end.outcome, ...result })
    .where("user_id", "=", userId)
    .where("id", "=", runId)
    .where("ended_at", "is", null)
    .executeTakeFirst();
  if (r.numUpdatedRows === 0n) return null;
  if (second) return { paused: false, mail: false };

  // A sandbox that does not start is the server's failure and not the schedule's.
  const counts = end.outcome === "failed" && end.reason !== "SANDBOX";
  const failures =
    end.outcome === "done" ? 0 : schedule.failures + (counts ? 1 : 0);
  const paused = counts && failures >= MAX_FAILURES && schedule.paused === null;
  if (failures !== schedule.failures) {
    await trx
      .updateTable("app.schedules")
      .set({
        failures,
        ...(paused && { paused: "failures", next_due_at: null }),
      })
      .where("id", "=", schedule.id)
      .execute();
  }
  return { paused, mail: schedule.mail };
}

/**
 * The person's runs that a list shows: not those past the kept days, nor an
 * answer whose text a sweep emptied while fewer days were kept.
 */
const shown = (trx: Tx, userId: string, teamIds: string[], now: number) => {
  const hidden = sql<boolean>`not (coalesce(team_ids, '{}') <@ ${teamIds}::text[])`;
  return trx
    .selectFrom("app.schedule_runs")
    .select([
      "id",
      "schedule_id as scheduleId",
      "kind",
      "due_at as dueAt",
      "ended_at as endedAt",
      "outcome",
      sql<Reason | null>`reason`.as("reason"),
      sql<boolean>`opened_at is not null`.as("opened"),
      hidden.as("hidden"),
      // A column with no table in front would be the inner row's.
      sql<boolean>`(kind <> 'finish' and outcome = 'done' and sealed is not null
        and not ${hidden}
        and exists (select 1 from app.schedules s
          where s.id = schedule_runs.schedule_id and s.personal)
        and not exists (select 1 from app.schedule_runs n
          where n.schedule_id = schedule_runs.schedule_id and n.kind <> 'finish'
            and n.outcome = 'done' and n.ended_at > schedule_runs.ended_at)
        and not exists (select 1 from app.schedule_runs f
          where f.schedule_id = schedule_runs.schedule_id
            and f.part_of = schedule_runs.id
            and (f.ended_at is null
              or (f.outcome = 'done' and f.sealed is not null))))`.as("waits"),
    ])
    .where("user_id", "=", userId)
    .where(
      sql<boolean>`(ended_at is null
        or ended_at >= ${new Date(now)}::timestamptz - make_interval(days =>
            (select keep_days from app.schedule_settings))
          and (outcome <> 'done' or sealed is not null))`,
    );
};

/** Newest first. `teamIds` are the person's teams of now. */
export function listRuns(
  trx: Tx,
  userId: string,
  teamIds: string[],
  now: number,
): Promise<RunView[]> {
  return shown(trx, userId, teamIds, now)
    .orderBy("due_at", "desc")
    .orderBy("id")
    .execute();
}

/**
 * A second part of the first part `runId`. NotFoundError for no such run, then
 * ScheduleBusyError, then NotWaitingError. It leaves the next due time alone.
 */
export async function claimFinish(
  trx: Tx,
  userId: string,
  runId: string,
  teamIds: string[],
  now: number,
  boot: string,
): Promise<Claimed> {
  const schedule = await lockScheduleOf(trx, userId, runId);
  const run =
    schedule &&
    (await shown(trx, userId, teamIds, now)
      .where("id", "=", runId)
      .executeTakeFirst());
  if (run === undefined) throw new NotFoundError();
  const going = await trx
    .selectFrom("app.schedule_runs")
    .select("id")
    .where("user_id", "=", userId)
    .where("ended_at", "is", null)
    .executeTakeFirst();
  if (going !== undefined) throw new ScheduleBusyError();
  if (!run.waits) throw new NotWaitingError();
  const part = { kind: "finish", part_of: runId } as const;
  return insertRun(trx, userId, run.scheduleId, part, now, boot);
}

/**
 * The first part's text, for the second part `runId`. Call it after `startRun`:
 * NotFoundError unless the second part reads as every team the first one did.
 * Locks nothing and marks nothing as opened.
 */
export async function firstPart(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  runId: string,
): Promise<string> {
  const first = await trx
    .selectFrom("app.schedule_runs as f")
    .innerJoin("app.schedule_runs as r", "r.part_of", "f.id")
    .select(["f.id", "f.sealed", "f.nonce"])
    .where("f.user_id", "=", userId)
    .where("r.user_id", "=", userId)
    .where("r.id", "=", runId)
    .where(
      sql<boolean>`coalesce(f.team_ids, '{}') <@ coalesce(r.team_ids, '{}')`,
    )
    .executeTakeFirst();
  if (!first?.sealed || !first.nonce) throw new NotFoundError();
  const { id, sealed, nonce } = first;
  return openFirst(trx, pepper, userId, id, { sealed, nonce });
}

/**
 * NotFoundError for a run with no answer, or one that is hidden or past the
 * kept days. LockedError for a second part and for a run that read the
 * Automation folder, when `key` has none. It is called for those alone, since
 * reading the key refreshes its idle time.
 */
export async function openAnswer(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  runId: string,
  teamIds: string[],
  now: number,
  key: () => Buffer | undefined,
): Promise<string> {
  const schedule = await lockScheduleOf(trx, userId, runId);
  const run =
    schedule &&
    (await shown(trx, userId, teamIds, now)
      .select(["sealed", "nonce", "read_folder"])
      .where("id", "=", runId)
      .executeTakeFirst());
  if (!run?.sealed || !run.nonce || run.hidden) throw new NotFoundError();
  const row = { sealed: run.sealed, nonce: run.nonce };
  const second = run.kind === "finish";
  let dek: Buffer | undefined;
  if (second || run.read_folder) {
    dek = key();
    if (dek === undefined) throw new LockedError();
  }
  const text =
    second && dek !== undefined
      ? await openOwn(dek, userId, runId, row)
      : await openFirst(trx, pepper, userId, runId, row);
  const at = new Date(now);
  if (!run.opened) {
    await trx
      .updateTable("app.schedule_runs")
      .set({ opened_at: at })
      .where("id", "=", runId)
      .execute();
  }
  await trx
    .updateTable("app.schedules")
    .set({ last_opened_at: at })
    .where("id", "=", run.scheduleId)
    .execute();
  return text;
}

/** How many answers the person can open and has not. */
export async function unreadAnswers(
  trx: Tx,
  userId: string,
  teamIds: string[],
  now: number,
): Promise<number> {
  const runs = await listRuns(trx, userId, teamIds, now);
  return runs.filter((r) => r.outcome === "done" && !r.opened && !r.hidden)
    .length;
}

/** Ends what another start of the server left going. In the system context, as the two below. */
export async function interruptRuns(
  trx: Tx,
  now: number,
  boot: string,
): Promise<number> {
  const r = await sql<{ n: number }>`
    select app.schedules_interrupt(${new Date(now)}, ${boot}) as n`.execute(
    trx,
  );
  return r.rows[0]?.n ?? 0;
}

/** Deletes what is past its days or has no member, and resolves with how many unread schedules it paused. */
export async function sweepSchedules(trx: Tx, now: number): Promise<number> {
  const r = await sql<{ n: number }>`
    select app.schedules_sweep(${new Date(now)}) as n`.execute(trx);
  return r.rows[0]?.n ?? 0;
}

/** Deletes the schedules, answers and schedule key of someone who has left, and the server's copy of their folder key, and resolves with how many schedules went. Error AIO03 for a member. */
export async function clearSchedules(trx: Tx, userId: string): Promise<number> {
  const r = await sql<{ n: number }>`
    select app.schedules_clear(${userId}) as n`.execute(trx);
  return r.rows[0]?.n ?? 0;
}

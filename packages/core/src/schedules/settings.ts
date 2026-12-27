import { isDeepStrictEqual } from "node:util";
import { isMicros, monthOf } from "../budget/budget.js";
import type { ScheduleRunsTable } from "../db/schema.js";
import { sql, type Tx } from "../db/tx.js";
import { ForbiddenError } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import { decideBudget } from "../policy/policy.js";
import type { PausedBy, Timing } from "./schedules.js";
import { ScheduleInputError } from "./zones.js";

/** Limits are micro-dollars. No run starts while `monthLimit` is null or `stopped` is true. */
export type ScheduleSettings = {
  stopped: boolean;
  monthLimit: number | null;
  runLimit: number;
  keepDays: number;
};

/** The settings have changed since the caller read them, and nothing was saved. */
export class StaleSettingsError extends Error {
  constructor() {
    super("The settings have changed since they were read");
  }
}

/** A schedule as an administrator sees it. `spent` is this month's micro-dollars. */
export type OverviewRow = Timing & {
  id: string;
  userId: string;
  paused: PausedBy | null;
  nextDueAt: Date | null;
  lastOutcome: ScheduleRunsTable["outcome"];
  lastReason: string | null;
  lastEndedAt: Date | null;
  spent: number;
};

const MAX_KEEP_DAYS = 30;

/** For a signed-in person. The system context reads no row, and this throws. */
export async function scheduleSettings(trx: Tx): Promise<ScheduleSettings> {
  // Text casts, so both engines' drivers hand back the same shapes.
  const r = await sql<{
    stopped: boolean;
    month: string | null;
    run: string;
    keep_days: number;
  }>`
    select stopped, month_micros::text as month, run_micros::text as run, keep_days
    from app.schedule_settings`.execute(trx);
  const s = r.rows[0];
  if (s === undefined) throw new Error("The schedule settings need a user");
  return {
    stopped: s.stopped,
    monthLimit: s.month === null ? null : Number(s.month),
    runLimit: Number(s.run),
    keepDays: s.keep_days,
  };
}

/** Saves over `was`, what the caller last read, or throws StaleSettingsError. Setting the first limit, or lifting the stop, starts nothing that was missed before `now`. Resolves with what was there. */
export async function setScheduleSettings(
  trx: Tx,
  actor: Actor,
  next: ScheduleSettings,
  was: ScheduleSettings,
  now = Date.now(),
): Promise<{ before: ScheduleSettings }> {
  const { stopped, monthLimit, runLimit, keepDays } = next;
  if (
    (monthLimit !== null && !isMicros(monthLimit)) ||
    !isMicros(runLimit) ||
    !Number.isInteger(keepDays) ||
    keepDays < 1 ||
    keepDays > MAX_KEEP_DAYS
  ) {
    throw new ScheduleInputError("settings");
  }
  if (!decideBudget(actor)) throw new ForbiddenError();
  // Two saves take turns, so `before` is what this one replaces.
  await sql`select 1 from app.schedule_settings for update`.execute(trx);
  const before = await scheduleSettings(trx);
  if (!isDeepStrictEqual(before, was)) throw new StaleSettingsError();
  const r = await trx
    .updateTable("app.schedule_settings")
    .set({
      stopped,
      month_micros: monthLimit,
      run_micros: runLimit,
      keep_days: keepDays,
      set_by: actor.userId,
      set_at: sql`now()`,
    })
    .executeTakeFirst();
  // The row policy hides the row from anyone else, so the update changes nothing.
  if (r.numUpdatedRows === 0n) throw new ForbiddenError();
  if (
    (before.monthLimit === null && monthLimit !== null) ||
    (before.stopped && !stopped)
  ) {
    await sql`select app.schedules_skip_missed(${new Date(now)})`.execute(trx);
  }
  return { before };
}

/** Every schedule, by owner, with no name and no prompt. ForbiddenError for anyone but an owner or administrator. */
export async function schedulesOverview(
  trx: Tx,
  now: number,
): Promise<OverviewRow[]> {
  const { start, end } = monthOf(now);
  const r = await sql<{
    id: string;
    user_id: string;
    at: string;
    days: number[];
    zone: string;
    paused: PausedBy | null;
    next_due_at: Date | null;
    last_outcome: ScheduleRunsTable["outcome"];
    last_reason: string | null;
    last_ended_at: Date | null;
    spent: string;
  }>`
    select id, user_id, to_char(at_time, 'HH24:MI') as at, days, zone, paused,
      next_due_at, last_outcome, last_reason, last_ended_at, spent::text as spent
    from app.schedules_overview(${start}, ${end})`
    .execute(trx)
    .catch((e: { code?: unknown }) => {
      throw e.code === "AIO03" ? new ForbiddenError() : e;
    });
  return r.rows.map((s) => ({
    id: s.id,
    userId: s.user_id,
    at: s.at,
    days: s.days,
    zone: s.zone,
    paused: s.paused,
    nextDueAt: s.next_due_at,
    lastOutcome: s.last_outcome,
    lastReason: s.last_reason,
    lastEndedAt: s.last_ended_at,
    spent: Number(s.spent),
  }));
}

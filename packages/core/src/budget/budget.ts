import { appendAudit } from "../audit/audit.js";
import { sql, type Tx } from "../db/tx.js";
import { ForbiddenError, NotFoundError } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import { decideBudget } from "../policy/policy.js";
import {
  costOf,
  type Price,
  priceFor,
  type Rates,
  type Served,
  SHIPPED_PRICES,
  type Tokens,
} from "./prices.js";

/** The user id of the default's row. */
export const DEFAULT_LIMIT = "";
export const MAX_MICROS = 1_000_000_000_000;

// Distinct from every other advisory lock key in the repo.
const BUDGET_LOCK = 7_301_018;
const MAX_MODEL = 200;
const CONTROL = /\p{Cc}/u;
const RATE_KEYS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite5m",
  "cacheWrite1h",
] as const;

export class BudgetInputError extends Error {
  constructor(readonly field: "limit" | "model" | keyof Rates) {
    super(`The ${field} is outside its limit`);
  }
}

/** "2026-12" and its first and next first instants, by UTC. Pure. */
export function monthOf(ms: number): { month: string; start: Date; end: Date } {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  // Not Date.UTC, which reads years 0 to 99 as 1900 to 1999.
  const first = (month: number) => {
    const t = new Date(0);
    t.setUTCFullYear(y, month, 1);
    return t;
  };
  return {
    month: `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}`,
    start: first(m),
    end: first(m + 1),
  };
}

/** Undefined unless `month` is YYYY-MM. */
export function monthRange(
  month: string,
): { start: Date; end: Date } | undefined {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return undefined;
  const d = new Date(0);
  d.setUTCFullYear(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1);
  const { start, end } = monthOf(d.getTime());
  return { start, end };
}

/** `limit` is the person's own, else the default, else null. `own` says which. */
export type Standing = {
  month: string;
  spent: number;
  limit: number | null;
  own: boolean;
  resetsAt: Date;
};

export const isMicros = (v: number) =>
  Number.isInteger(v) && v >= 0 && v <= MAX_MICROS;

export async function standing(
  trx: Tx,
  userId: string,
  now: number,
): Promise<Standing> {
  const { month, start, end } = monthOf(now);
  // Text casts, so both engines' drivers hand back the same shapes.
  const spent = await sql<{ spent: string }>`
    select coalesce(sum(cost_micros), 0)::text as spent from app.assistant_usage
    where user_id = ${userId} and at >= ${start} and at < ${end}`.execute(trx);
  const limits = await sql<{ user_id: string; limit: string }>`
    select user_id, limit_micros::text as limit from app.assistant_limits
    where user_id in (${userId}, ${DEFAULT_LIMIT})`.execute(trx);
  const mine = limits.rows.find((r) => r.user_id === userId);
  const fallback = limits.rows.find((r) => r.user_id === DEFAULT_LIMIT);
  const limit = mine ?? fallback;
  return {
    month,
    spent: Number(spent.rows[0]?.spent ?? 0),
    limit: limit === undefined ? null : Number(limit.limit),
    own: mine !== undefined,
    resetsAt: end,
  };
}

/** What ends a scheduled run: the person's own monthly limit, the settings' one for scheduled runs, their one for a run, or their stop. */
export type BackgroundLimit = "month" | "background" | "run" | "stopped";

const DAY_MS = 86_400_000;

/** The limit that holds a scheduled run of `userId`, or null: the stop before the others, then in the order above. No monthly limit in the settings reads as reached. */
export async function backgroundStanding(
  trx: Tx,
  userId: string,
  runId: string,
  now: number,
): Promise<BackgroundLimit | null> {
  const { start, end } = monthOf(now);
  // A turn may go on past the month's end, and is at most an hour.
  const from = new Date(start.getTime() - DAY_MS);
  const r = await sql<{ stopped: boolean; month: boolean; run: boolean }>`
    select s.stopped, u.run >= s.run_micros as run,
      s.month_micros is null or u.month >= s.month_micros as month
    from app.schedule_settings s, (
      select
        coalesce(sum(cost_micros) filter (where background and at >= ${start}), 0) as month,
        coalesce(sum(cost_micros) filter (where run_id = ${runId}), 0) as run
      from app.assistant_usage
      where user_id = ${userId} and at >= ${from} and at < ${end}) u`.execute(
    trx,
  );
  const reached = r.rows[0];
  if (reached === undefined || reached.stopped) return "stopped";
  const { spent, limit } = await standing(trx, userId, now);
  if (limit !== null && spent >= limit) return "month";
  if (reached.month) return "background";
  return reached.run ? "run" : null;
}

async function ownPrices(trx: Tx): Promise<Price[]> {
  const r = await sql<Record<"model" | keyof Rates, string>>`
    select model, input_micros::text as input, output_micros::text as output,
      cache_read_micros::text as "cacheRead",
      cache_write_5m_micros::text as "cacheWrite5m",
      cache_write_1h_micros::text as "cacheWrite1h"
    from app.model_prices`.execute(trx);
  return r.rows.map((p) => ({
    model: p.model,
    input: Number(p.input),
    output: Number(p.output),
    cacheRead: Number(p.cacheRead),
    cacheWrite5m: Number(p.cacheWrite5m),
    cacheWrite1h: Number(p.cacheWrite1h),
  }));
}

/** Writes one row priced now. When it takes the person from under their limit to it, appends `budget.reached`, whose log line goes to `onLine`. Resolves with the standing after. */
export async function recordUsage(
  trx: Tx,
  row: {
    userId: string;
    runId: string;
    served: Served;
    estimated: boolean;
    /** Of a scheduled run. */
    background?: boolean;
  },
  now: number,
  onLine?: (line: string) => void,
): Promise<Standing> {
  // One writer per person, so the standing read below includes every committed row before this one.
  await sql`select pg_advisory_xact_lock(${BUDGET_LOCK}, hashtext(${row.userId}))`.execute(
    trx,
  );
  const { served } = row;
  const cost = costOf(served, priceFor(served.model, await ownPrices(trx)));
  const before = await standing(trx, row.userId, now);
  const t = served.tokens;
  await trx
    .insertInto("app.assistant_usage")
    .values({
      user_id: row.userId,
      run_id: row.runId,
      at: new Date(now),
      model: served.model,
      input_tokens: t.input,
      output_tokens: t.output,
      cache_read_tokens: t.cacheRead,
      cache_write_5m_tokens: t.cacheWrite5m,
      cache_write_1h_tokens: t.cacheWrite1h,
      cost_micros: cost,
      estimated: row.estimated,
      background: row.background,
    })
    .execute();
  const after = { ...before, spent: before.spent + cost };
  const { limit } = after;
  if (limit !== null && before.spent < limit && after.spent >= limit) {
    await appendAudit(
      trx,
      {
        type: "budget.reached",
        actorId: row.userId,
        subjectId: row.userId,
        data: { month: after.month, limit, spent: after.spent },
      },
      onLine,
    );
  }
  return after;
}

/** `userId` DEFAULT_LIMIT sets the default. null removes the row. Resolves with what was there. */
export async function setLimit(
  trx: Tx,
  actor: Actor,
  userId: string,
  limit: number | null,
): Promise<{ before: number | null }> {
  if (limit !== null && !isMicros(limit)) throw new BudgetInputError("limit");
  if (!decideBudget(actor)) throw new ForbiddenError();
  const was = await sql<{ limit: string }>`
    select limit_micros::text as limit from app.assistant_limits
    where user_id = ${userId}`.execute(trx);
  const before = was.rows[0] === undefined ? null : Number(was.rows[0].limit);
  if (limit === null) {
    await trx
      .deleteFrom("app.assistant_limits")
      .where("user_id", "=", userId)
      .execute();
  } else {
    await trx
      .insertInto("app.assistant_limits")
      .values({ user_id: userId, limit_micros: limit, set_by: actor.userId })
      .onConflict((oc) =>
        oc.column("user_id").doUpdateSet({
          limit_micros: limit,
          set_by: actor.userId,
          set_at: sql`now()`,
        }),
      )
      .execute();
  }
  return { before };
}

/** The default's row included. */
export async function listLimits(
  trx: Tx,
): Promise<{ userId: string; limit: number }[]> {
  const r = await sql<{ user_id: string; limit: string }>`
    select user_id, limit_micros::text as limit from app.assistant_limits
    order by user_id`.execute(trx);
  return r.rows.map((x) => ({ userId: x.user_id, limit: Number(x.limit) }));
}

/** Every shipped model and every own row, an own row winning, by name, "" last. */
export async function listPrices(
  trx: Tx,
): Promise<(Price & { shipped: boolean })[]> {
  const byName = new Map<string, Price & { shipped: boolean }>();
  for (const p of SHIPPED_PRICES) byName.set(p.model, { ...p, shipped: true });
  for (const p of await ownPrices(trx)) {
    byName.set(p.model, { ...p, shipped: false });
  }
  return [...byName.values()].sort((a, b) =>
    a.model === b.model
      ? 0
      : a.model === ""
        ? 1
        : b.model === ""
          ? -1
          : a.model < b.model
            ? -1
            : 1,
  );
}

export async function setPrice(
  trx: Tx,
  actor: Actor,
  price: Rates & { model: string },
): Promise<void> {
  if (price.model.length > MAX_MODEL || CONTROL.test(price.model)) {
    throw new BudgetInputError("model");
  }
  for (const k of RATE_KEYS) {
    if (!isMicros(price[k])) throw new BudgetInputError(k);
  }
  if (!decideBudget(actor)) throw new ForbiddenError();
  const rates = {
    input_micros: price.input,
    output_micros: price.output,
    cache_read_micros: price.cacheRead,
    cache_write_5m_micros: price.cacheWrite5m,
    cache_write_1h_micros: price.cacheWrite1h,
    set_by: actor.userId,
  };
  await trx
    .insertInto("app.model_prices")
    .values({ model: price.model, ...rates })
    .onConflict((oc) =>
      oc.column("model").doUpdateSet({ ...rates, set_at: sql`now()` }),
    )
    .execute();
}

export async function removePrice(
  trx: Tx,
  actor: Actor,
  model: string,
): Promise<void> {
  if (!decideBudget(actor)) throw new ForbiddenError();
  const r = await trx
    .deleteFrom("app.model_prices")
    .where("model", "=", model)
    .executeTakeFirst();
  if (r.numDeletedRows === 0n) throw new NotFoundError();
}

/** The rows the caller may read, summed by person, and the served names charged at the "" row. */
export async function usageByMonth(
  trx: Tx,
  month: { start: Date; end: Date },
): Promise<{
  people: {
    userId: string;
    spent: number;
    answers: number;
    estimated: number;
    tokens: Tokens;
  }[];
  unpriced: string[];
}> {
  const people = await sql<{
    user_id: string;
    spent: string;
    answers: string;
    estimated: string;
    input: string;
    output: string;
    cache_read: string;
    cache_write_5m: string;
    cache_write_1h: string;
  }>`
    select user_id, sum(cost_micros)::text as spent,
      count(distinct run_id)::text as answers,
      count(*) filter (where estimated)::text as estimated,
      sum(input_tokens)::text as input, sum(output_tokens)::text as output,
      sum(cache_read_tokens)::text as cache_read,
      sum(cache_write_5m_tokens)::text as cache_write_5m,
      sum(cache_write_1h_tokens)::text as cache_write_1h
    from app.assistant_usage where at >= ${month.start} and at < ${month.end}
    group by user_id order by user_id`.execute(trx);
  const models = await sql<{ model: string }>`
    select distinct model from app.assistant_usage
    where at >= ${month.start} and at < ${month.end} and model is not null
    order by model`.execute(trx);
  const own = await ownPrices(trx);
  return {
    people: people.rows.map((p) => ({
      userId: p.user_id,
      spent: Number(p.spent),
      answers: Number(p.answers),
      estimated: Number(p.estimated),
      tokens: {
        input: Number(p.input),
        output: Number(p.output),
        cacheRead: Number(p.cache_read),
        cacheWrite5m: Number(p.cache_write_5m),
        cacheWrite1h: Number(p.cache_write_1h),
      },
    })),
    unpriced: models.rows
      .map((m) => m.model)
      .filter((m) => priceFor(m, own).model === ""),
  };
}

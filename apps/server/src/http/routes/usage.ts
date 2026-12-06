import {
  DEFAULT_LIMIT,
  listLimits,
  listPrices,
  monthOf,
  monthRange,
  PRICES_CHECKED,
  removePrice,
  setLimit,
  setPrice,
  usageByMonth,
  withUser,
} from "@aios/core";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import type { AppEnv } from "../session.js";
import { audited } from "./personal.js";

const limitBody = z.object({ limit: z.number().nullable() });
const priceBody = z.strictObject({
  model: z.string(),
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite5m: z.number(),
  cacheWrite1h: z.number(),
});
const modelBody = z.object({ model: z.string() });

const NO_STORE = { "cache-control": "no-store" };
const done = (c: Context<AppEnv>) => c.body(null, 204, NO_STORE);

/**
 * What the assistant cost each person, their limits and the model prices.
 * Mounted after `adminRoutes`, whose `/api/admin/*` gate (fresh session, then
 * administrator) these paths pass first. Not there while the assistant is off.
 */
export function usageRoutes(deps: ServerDeps) {
  const on: MiddlewareHandler<AppEnv> = async (_c, next) => {
    if (deps.config.assistant === undefined) {
      throw new HttpError(404, "NOT_FOUND", "Not found");
    }
    await next();
  };
  const limitOf = async (c: Context<AppEnv>, userId: string) => {
    const { limit } = await readBody(c, limitBody);
    const actor = c.get("actor");
    await audited(
      deps,
      actor,
      userId === DEFAULT_LIMIT ? "budget.default" : "budget.limit",
      (trx) => setLimit(trx, actor, userId, limit),
      ({ before }) => ({ before, after: limit }),
      () => (userId === DEFAULT_LIMIT ? null : userId),
    );
    return done(c);
  };

  return new Hono<AppEnv>()
    .get("/api/admin/usage", on, async (c) => {
      const month = c.req.query("month") ?? monthOf(deps.now()).month;
      const range = monthRange(month);
      if (range === undefined) {
        throw new HttpError(400, "INVALID_INPUT", "month must be YYYY-MM");
      }
      const { usage, limits } = await withUser(
        deps.db,
        c.get("actor").userId,
        async (trx) => ({
          usage: await usageByMonth(trx, range),
          limits: await listLimits(trx),
        }),
      );
      return c.json(
        {
          month,
          defaultLimit:
            limits.find((l) => l.userId === DEFAULT_LIMIT)?.limit ?? null,
          people: usage.people,
          limits: limits.filter((l) => l.userId !== DEFAULT_LIMIT),
          unpriced: usage.unpriced,
        },
        200,
        NO_STORE,
      );
    })
    .put("/api/admin/usage/default-limit", on, (c) => limitOf(c, DEFAULT_LIMIT))
    .put("/api/admin/usage/limits/:userId", on, async (c) => {
      const userId = c.req.param("userId");
      // Before the transaction: Better Auth must not run inside one. A removed user keeps this row.
      const user = await (await deps.auth.$context).adapter.findOne({
        model: "user",
        where: [{ field: "id", value: userId }],
      });
      if (user === null) throw new HttpError(404, "NOT_FOUND", "Not found");
      return limitOf(c, userId);
    })
    .get("/api/admin/prices", on, async (c) =>
      c.json(
        {
          checked: PRICES_CHECKED,
          prices: await withUser(deps.db, c.get("actor").userId, listPrices),
        },
        200,
        NO_STORE,
      ),
    )
    .put("/api/admin/prices", on, async (c) => {
      const price = await readBody(c, priceBody);
      const actor = c.get("actor");
      await audited(
        deps,
        actor,
        "budget.price",
        (trx) => setPrice(trx, actor, price),
        () => price,
        () => null,
      );
      return done(c);
    })
    .delete("/api/admin/prices", on, async (c) => {
      const { model } = await readBody(c, modelBody);
      const actor = c.get("actor");
      await audited(
        deps,
        actor,
        "budget.price",
        (trx) => removePrice(trx, actor, model),
        () => ({ model, removed: true }),
        () => null,
      );
      return done(c);
    });
}

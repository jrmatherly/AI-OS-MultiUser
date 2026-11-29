import { searchShared, withUser } from "@aios/core";
import { Hono } from "hono";
import type { ServerDeps } from "../../deps.js";
import { type AppEnv, requireMember } from "../session.js";

/** Organization and team notes only. Task 16 adds the personal space. */
export function searchRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>().get(
    "/api/search",
    requireMember(deps),
    async (c) => {
      const actor = c.get("actor");
      const q = c.req.query("q") ?? "";
      const shared = await withUser(deps.db, actor.userId, (trx) =>
        searchShared(trx, actor, q),
      );
      return c.json({ shared });
    },
  );
}

import { searchPersonal, searchShared, withUser } from "@aios/core";
import { Hono } from "hono";
import type { ServerDeps } from "../../deps.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { withKey } from "./personal.js";

/** Organization and team notes, and the caller's personal notes while unlocked over HTTPS. */
export function searchRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>().get(
    "/api/search",
    requireFreshSession(deps),
    async (c) => {
      const actor = c.get("actor");
      const q = c.req.query("q") ?? "";
      // Read at once: a search that can return personal hits is personal use.
      const hits = await withKey(deps, c, (key) => {
        const dek = key();
        return withUser(deps.db, actor.userId, async (trx) => ({
          shared: await searchShared(trx, actor, q),
          ...(dek !== undefined && {
            personal: await searchPersonal(trx, actor, dek, q),
          }),
        }));
      });
      return c.json(hits);
    },
  );
}

import { searchPersonal, searchShared, withUser } from "@aios/core";
import { Hono } from "hono";
import { z } from "zod";
import type { ServerDeps } from "../../deps.js";
import { readBody } from "../errors.js";
import { type AppEnv, requireFreshSession } from "../session.js";
import { withKey } from "./personal.js";

/**
 * Organization and team notes, and the caller's personal notes while unlocked
 * over HTTPS. The query is in the body: it can be personal text, and a proxy
 * logs addresses.
 */
export function searchRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>().post(
    "/api/search",
    requireFreshSession(deps),
    async (c) => {
      const actor = c.get("actor");
      const { q } = await readBody(c, z.object({ q: z.string() }));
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

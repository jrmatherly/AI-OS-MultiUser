import { latestMigration, sql, withSystem } from "@aios/core";
import { Hono } from "hono";
import type { ServerDeps } from "../../deps.js";
import type { AppEnv } from "../session.js";

export function healthRoutes(deps: ServerDeps) {
  const ok = () => Response.json({ ok: true });
  return (
    new Hono<AppEnv>()
      .get("/healthz", ok)
      .get("/startupz", ok)
      // Ready once the database records the last migration this code holds, so
      // a schema behind the code answers 503.
      .get("/readyz", async (c) => {
        const migrated = await withSystem(deps.db, (trx) =>
          sql`select 1 from public.aios_migrations where name = ${latestMigration}`.execute(
            trx,
          ),
        ).then(
          (r) => r.rows.length === 1,
          () => false,
        );
        if (migrated) return c.json({ ok: true });
        return c.json(
          { error: { code: "NOT_READY", message: "Not ready" } },
          503,
        );
      })
  );
}

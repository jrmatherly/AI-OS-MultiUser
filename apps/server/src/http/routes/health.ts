import { sql, withSystem } from "@aios/core";
import { Hono } from "hono";
import type { ServerDeps } from "../../deps.js";
import type { AppEnv } from "../session.js";

export function healthRoutes(deps: ServerDeps) {
  const ok = () => Response.json({ ok: true });
  return (
    new Hono<AppEnv>()
      .get("/healthz", ok)
      .get("/startupz", ok)
      // aios_app cannot read the migrations table, so this reads the newest
      // migration's own object. Migrations run before the server serves.
      .get("/readyz", async (c) => {
        try {
          await withSystem(deps.db, (trx) =>
            sql`select app.audit_head()`.execute(trx),
          );
          return c.json({ ok: true });
        } catch {
          return c.json(
            { error: { code: "NOT_READY", message: "Not ready" } },
            503,
          );
        }
      })
  );
}

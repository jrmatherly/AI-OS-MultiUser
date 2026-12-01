import { Hono } from "hono";
import { listConnections, revokeGrants } from "../../connector/grants.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError } from "../errors.js";
import { type AppEnv, requireMember } from "../session.js";

/** The apps connected to the caller's notes, and ending one. */
export function connectionRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>()
    .get("/api/connections", requireMember(deps), async (c) =>
      c.json(await listConnections(deps, c.get("actor").userId)),
    )
    .delete("/api/connections/:clientId", requireMember(deps), async (c) => {
      const { userId } = c.get("actor");
      const clientId = c.req.param("clientId");
      // Another person's connection, or none, is not there for this caller.
      if ((await revokeGrants(deps, userId, clientId)) === 0) {
        throw new HttpError(404, "NOT_FOUND", "Not found");
      }
      await deps.audit({
        type: "connector.disconnected",
        actorId: userId,
        subjectId: userId,
        data: { client: clientId, by: "user" },
      });
      return c.body(null, 204);
    });
}

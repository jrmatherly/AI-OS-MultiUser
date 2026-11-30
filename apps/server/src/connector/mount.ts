import { Hono } from "hono";
import type { ServerDeps } from "../deps.js";
import type { AppEnv } from "../http/session.js";

/**
 * Discovery documents a client reads before it signs in. Better Auth answers
 * them from its request hook, which the `/api/auth/*` mount never reaches.
 */
export function connectorRoutes(deps: ServerDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server/api/auth",
  ]) {
    app.get(path, (c) => deps.auth.handler(c.req.raw));
  }
  return app;
}

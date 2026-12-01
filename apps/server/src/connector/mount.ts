import type { Actor } from "@aios/core";
import { requireMcpAuth } from "@better-auth/mcp";
import {
  type AuthInfo,
  createMcpHandler,
  McpServer,
} from "@modelcontextprotocol/server";
import { Hono } from "hono";
import type { ServerDeps } from "../deps.js";
import { HttpError } from "../http/errors.js";
import type { AppEnv } from "../http/session.js";
import { connectorActor } from "./actor.js";
import { createLimiter } from "./limit.js";
import { MCP_RESOURCE } from "./resource.js";
import { skillsCatalog } from "./skills.js";
import { registerTools } from "./tools.js";

const CALLS_PER_MINUTE = 120;

function actorOf(info: AuthInfo | undefined): Actor {
  const actor = info?.extra?.actor;
  if (actor === undefined) throw new Error("mcp: no actor");
  return actor as Actor;
}

/**
 * A call to `/mcp` from a caller already known: the actor, the rate limit,
 * the batch refusal and the handler. It throws `HttpError` for a refusal.
 */
export function mcpCalls(
  deps: ServerDeps,
): (
  request: Request,
  claims: { sub: string; client_id: string; scope: string },
) => Promise<Response> {
  // Read from disk once; each request's server attaches the same catalog.
  const catalog = skillsCatalog();
  // The SDK's 4 MiB default would refuse a 1 MiB note whose JSON escapes grow it.
  const handler = createMcpHandler(
    async (ctx) => {
      const server = new McpServer({ name: "aios", version: "0.1.0" });
      registerTools(server, deps, actorOf(ctx.authInfo));
      (await catalog).attach(server);
      return server;
    },
    {
      maxRequestBodySize: 8 * 1024 * 1024,
      // By name only: a serving failure's message can carry request or database text.
      onerror: (e) => deps.log(`error: mcp ${e.name}`),
    },
  );
  const limiter = createLimiter({
    max: CALLS_PER_MINUTE,
    windowMs: 60_000,
    now: deps.now,
  });

  return async (request, claims) => {
    const actor = await connectorActor(deps, claims);
    if (!limiter.take(actor.userId)) {
      return Response.json(
        {
          error: {
            code: "RATE_LIMITED",
            message: "Too many calls. Try again in a minute.",
          },
        },
        { status: 429, headers: { "retry-after": "60" } },
      );
    }
    // The SDK's legacy path would serve a batch, and one request would carry many calls past the limit.
    const body: unknown = await request
      .clone()
      .json()
      .catch(() => undefined);
    if (Array.isArray(body)) {
      throw new HttpError(
        400,
        "BATCH_NOT_SUPPORTED",
        "Send one call per request",
      );
    }
    return handler.fetch(request, {
      authInfo: {
        token: request.headers.get("authorization")?.split(" ")[1] ?? "",
        clientId: claims.client_id,
        scopes: [...(actor.scopes ?? [])],
        extra: { actor },
      },
    });
  };
}

/**
 * Discovery documents a client reads before it signs in, and `/mcp`. Better
 * Auth answers the documents from its request hook, which the `/api/auth/*`
 * mount never reaches.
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

  const calls = mcpCalls(deps);
  const serve = requireMcpAuth(
    deps.auth,
    (request, claims) => {
      const { sub, client_id, scope = "" } = claims;
      if (
        typeof sub !== "string" ||
        typeof client_id !== "string" ||
        typeof scope !== "string"
      ) {
        throw new HttpError(401, "INVALID_TOKEN", "The token is not valid");
      }
      return calls(request, { sub, client_id, scope });
    },
    { resource: MCP_RESOURCE(deps.config) },
  );

  app.post("/mcp", (c) => serve(c.req.raw));
  app.on(["GET", "DELETE"], "/mcp", (c) =>
    c.json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use POST" } }, 405),
  );
  return app;
}

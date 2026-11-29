import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { KeyBus } from "../auth/auth.js";
import type { ServerDeps } from "../deps.js";
import { HttpError, toErrorBody } from "./errors.js";
import { adminRoutes } from "./routes/admin.js";
import { healthRoutes } from "./routes/health.js";
import { inviteRoutes } from "./routes/invite.js";
import { meRoutes } from "./routes/me.js";
import { noteRoutes } from "./routes/notes.js";
import { searchRoutes } from "./routes/search.js";
import { setupRoutes } from "./routes/setup.js";
import { type AppEnv, sessionGate } from "./session.js";

/** The key bus until the unlock store widens it. */
export type UnlockStoreLike = KeyBus;
export type AppDeps = ServerDeps & { unlock?: UnlockStoreLike };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Path segments that are bearer secrets: anyone holding the link may use it.
const SECRET_SEGMENTS: [RegExp, string][] = [
  [/^\/api\/invite\/[^/]+/, "/api/invite/:id"],
  [/^\/api\/auth\/reset-password\/[^/]+/, "/api/auth/reset-password/:token"],
];

const logPath = (path: string) =>
  SECRET_SEGMENTS.reduce((p, [re, to]) => p.replace(re, to), path);

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const origin = new URL(deps.config.publicUrl).origin;
  const app = new Hono<AppEnv>();

  // Method, path, status and duration: never a body, a query string or a header.
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    const ms = Math.round(performance.now() - start);
    deps.log(`${c.req.method} ${logPath(c.req.path)} ${c.res.status} ${ms}ms`);
  });

  // Better Auth checks the origin of its own routes.
  app.use(async (c, next) => {
    if (
      !SAFE_METHODS.has(c.req.method) &&
      !c.req.path.startsWith("/api/auth/") &&
      c.req.header("origin") !== origin
    ) {
      throw new HttpError(
        403,
        "BAD_ORIGIN",
        "The request came from another site",
      );
    }
    await next();
  });

  // A 1 MiB note body can take six times that as JSON escapes; the repository refuses it past 1 MiB.
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 8 * 1024 * 1024,
      onError: () => {
        throw new HttpError(
          413,
          "PAYLOAD_TOO_LARGE",
          "The request body is too large",
        );
      },
    }),
  );
  app.use("/api/*", sessionGate(deps));
  app.all("/api/auth/*", (c) => deps.auth.handler(c.req.raw));

  app.route("/", healthRoutes(deps));
  app.route("/", setupRoutes(deps));
  app.route("/", inviteRoutes(deps));
  app.route("/", meRoutes(deps));
  app.route("/", adminRoutes(deps));
  app.route("/", noteRoutes(deps));
  app.route("/", searchRoutes(deps));

  app.notFound((c) =>
    c.json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404),
  );
  app.onError((e, c) => {
    const [status, body] = toErrorBody(e);
    // The name only: a message can carry database text or a value.
    if (status === 500) {
      deps.log(`error: ${c.req.method} ${logPath(c.req.path)} ${e.name}`);
    }
    return c.json(body, status);
  });
  return app;
}

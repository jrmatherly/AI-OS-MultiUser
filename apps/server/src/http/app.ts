import { MAX_IMPORT_BYTES } from "@aios/core";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ServerDeps } from "../deps.js";
import { HttpError, toErrorBody } from "./errors.js";
import { adminRoutes } from "./routes/admin.js";
import { healthRoutes } from "./routes/health.js";
import { inviteRoutes } from "./routes/invite.js";
import { meRoutes } from "./routes/me.js";
import { noteRoutes } from "./routes/notes.js";
import { personalRoutes } from "./routes/personal.js";
import { searchRoutes } from "./routes/search.js";
import { setupRoutes } from "./routes/setup.js";
import { transferRoutes } from "./routes/transfer.js";
import { type AppEnv, sessionGate } from "./session.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Path segments that are bearer secrets: anyone holding the link may use it.
const SECRET_SEGMENTS: [RegExp, string][] = [
  [/^\/api\/invite\/[^/]+/, "/api/invite/:id"],
  [/^\/api\/auth\/reset-password\/[^/]+/, "/api/auth/reset-password/:token"],
];

const logPath = (path: string) =>
  SECRET_SEGMENTS.reduce((p, [re, to]) => p.replace(re, to), path);

// Personal notes and keys pass through these. Set after the handler, so an error answer carries it too.
const NO_STORE = /^\/api\/(notes|personal|search|import|export)(\/|$)/;

export function createApp(deps: ServerDeps): Hono<AppEnv> {
  const origin = new URL(deps.config.publicUrl).origin;
  const app = new Hono<AppEnv>();

  // Method, path, status and duration: never a body, a query string or a header.
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    const ms = Math.round(performance.now() - start);
    deps.log(`${c.req.method} ${logPath(c.req.path)} ${c.res.status} ${ms}ms`);
  });

  app.use(async (c, next) => {
    await next();
    if (NO_STORE.test(c.req.path)) c.header("cache-control", "no-store");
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

  const cap = (maxSize: number, code: string, message: string) =>
    bodyLimit({
      maxSize,
      onError: () => {
        throw new HttpError(413, code, message);
      },
    });
  // A 1 MiB note body can take six times that as JSON escapes; the repository refuses it past 1 MiB.
  const bodyCap = cap(
    8 * 1024 * 1024,
    "PAYLOAD_TOO_LARGE",
    "The request body is too large",
  );
  const importCap = cap(
    MAX_IMPORT_BYTES,
    "IMPORT_TOO_LARGE",
    "An import is at most 50 MiB",
  );
  app.use("/api/*", (c, next) =>
    (c.req.path === "/api/import" ? importCap : bodyCap)(c, next),
  );
  app.use("/api/*", sessionGate(deps));
  app.all("/api/auth/*", (c) => deps.auth.handler(c.req.raw));

  app.route("/", healthRoutes(deps));
  app.route("/", setupRoutes(deps));
  app.route("/", inviteRoutes(deps));
  app.route("/", meRoutes(deps));
  app.route("/", adminRoutes(deps));
  app.route("/", noteRoutes(deps));
  app.route("/", personalRoutes(deps));
  app.route("/", searchRoutes(deps));
  app.route("/", transferRoutes(deps));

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

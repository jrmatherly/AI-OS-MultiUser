import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MAX_IMPORT_BYTES } from "@aios/core";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { scimHandler } from "../auth/scim.js";
import { connectorRoutes } from "../connector/mount.js";
import type { ServerDeps } from "../deps.js";
import { HttpError, toErrorBody } from "./errors.js";
import { adminRoutes } from "./routes/admin.js";
import { assistantRoutes } from "./routes/assistant.js";
import { connectionRoutes } from "./routes/connections.js";
import { escrowRoutes } from "./routes/escrow.js";
import { folderRoutes } from "./routes/folder.js";
import { healthRoutes } from "./routes/health.js";
import { inviteRoutes } from "./routes/invite.js";
import { meRoutes } from "./routes/me.js";
import { noteRoutes } from "./routes/notes.js";
import { personalRoutes } from "./routes/personal.js";
import { providerRoutes } from "./routes/providers.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { searchRoutes } from "./routes/search.js";
import { setupRoutes } from "./routes/setup.js";
import { skillRoutes } from "./routes/skills.js";
import { transferRoutes } from "./routes/transfer.js";
import { usageRoutes } from "./routes/usage.js";
import { vaultRoutes } from "./routes/vault.js";
import { type AppEnv, sessionGate } from "./session.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Path segments that are bearer secrets, since anyone holding the link may use
// it, and a note's id, since the note can be in someone's Automation folder.
const SECRET_SEGMENTS: [RegExp, string][] = [
  [/^\/api\/invite\/[^/]+/, "/api/invite/:id"],
  [/^\/invite\/[^/]+/, "/invite/:id"],
  [/^\/api\/auth\/reset-password\/[^/]+/, "/api/auth/reset-password/:token"],
  [/^\/api\/notes\/[^/]+/, "/api/notes/:id"],
  [/^\/notes\/[^/]+/, "/notes/:id"],
];

const logPath = (path: string) =>
  SECRET_SEGMENTS.reduce((p, [re, to]) => p.replace(re, to), path);

// Its line would say when and how often notes move, which the audit log leaves out on purpose.
const UNLOGGED = /^\/api\/notes\/[^/]+\/move$/;

// Notes, keys, prompts, answers and who has a schedule pass through these. Set after the handler, so an error answer carries it too.
const NO_STORE =
  /^\/(api\/(notes|personal|search|import|export|vault|assistant|schedules|admin\/schedules)|mcp)(\/|$)/;

// The built web UI: apps/web/dist, from src/http or dist/http.
const WEB_ROOT = fileURLToPath(new URL("../../../web/dist/", import.meta.url));

// Images only from this server, which also closes a route for leaking data through an image address.
const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export function createApp(
  deps: ServerDeps,
  opts: { webRoot?: string } = {},
): Hono<AppEnv> {
  const webRoot = opts.webRoot ?? WEB_ROOT;
  const origin = new URL(deps.config.publicUrl).origin;
  const app = new Hono<AppEnv>();

  // On every response, so no HTML answer can miss them.
  app.use(async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      c.header(name, value);
    }
  });

  // Method, path, status and duration: never a body, a query string or a header.
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    if (UNLOGGED.test(c.req.path)) return;
    const ms = Math.round(performance.now() - start);
    deps.log(`${c.req.method} ${logPath(c.req.path)} ${c.res.status} ${ms}ms`);
  });

  app.use(async (c, next) => {
    await next();
    if (NO_STORE.test(c.req.path)) c.header("cache-control", "no-store");
  });

  // Better Auth checks the origin of its own routes. A command-line client
  // sends none to /mcp, which reads no cookie, so omitting it gains nothing.
  app.use(async (c, next) => {
    const sent = c.req.header("origin");
    if (
      !SAFE_METHODS.has(c.req.method) &&
      !c.req.path.startsWith("/api/auth/") &&
      sent !== origin &&
      !(c.req.path === "/mcp" && sent === undefined)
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
  app.use("/mcp", bodyCap);
  app.use("/api/*", sessionGate(deps));
  // Closed without SCIM settings, discovery included, before Better Auth sees it.
  const scim = scimHandler(deps);
  app.all("/api/auth/scim/v2/*", (c) =>
    deps.config.scim === undefined ? c.notFound() : scim(c.req.raw),
  );
  app.all("/api/auth/*", (c) => deps.auth.handler(c.req.raw));

  app.route("/", healthRoutes(deps));
  app.route("/", setupRoutes(deps));
  app.route("/", inviteRoutes(deps));
  app.route("/", meRoutes(deps));
  app.route("/", adminRoutes(deps));
  // After adminRoutes, whose gate their admin paths pass first.
  app.route("/", usageRoutes(deps));
  app.route("/", scheduleRoutes(deps));
  app.route("/", providerRoutes(deps));
  app.route("/", noteRoutes(deps));
  app.route("/", personalRoutes(deps));
  // After personalRoutes, whose gate its paths pass first.
  app.route("/", folderRoutes(deps));
  // After personalRoutes and adminRoutes, whose gates its personal and admin paths pass first.
  app.route("/", escrowRoutes(deps));
  app.route("/", searchRoutes(deps));
  app.route("/", transferRoutes(deps));
  app.route("/", vaultRoutes(deps));
  app.route("/", connectionRoutes(deps));
  app.route("/", connectorRoutes(deps));
  app.route("/", assistantRoutes(deps));
  app.route("/", skillRoutes(deps));

  // Every other path gets the single-page app, which routes on the client.
  // Without a build (the server's own tests) they fall through to 404.
  if (existsSync(webRoot)) {
    // Hashed files never change. Pages are revalidated, so an upgrade cannot leave one pointing at files that are gone.
    const file = serveStatic({
      root: webRoot,
      onFound: (_, c) =>
        c.header(
          "Cache-Control",
          c.req.path.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        ),
    });
    const page = serveStatic({
      root: webRoot,
      path: "index.html",
      onFound: (_, c) => c.header("Cache-Control", "no-cache"),
    });
    app.get("*", (c, next) =>
      c.req.path.startsWith("/api/") ? next() : file(c, next),
    );
    // A missing asset is a 404, never the page: a script answered as HTML fails silently.
    app.get("*", (c, next) =>
      /^\/(api|assets)\//.test(c.req.path) ? next() : page(c, next),
    );
  }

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

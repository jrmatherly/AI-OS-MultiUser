import { timingSafeEqual } from "node:crypto";
import { chmod } from "node:fs/promises";
import {
  type Config,
  ConfigError,
  type Db,
  dumpDatabase,
  loadConfig,
  openDatabase,
  restoreDatabase,
} from "@aios/core";
import { createAdaptorServer, type ServerType } from "@hono/node-server";
import { macRuntime } from "./assistant/mac.js";
import { kind, type Meter } from "./assistant/meter.js";
import type { SandboxRuntime } from "./assistant/sandbox.js";
import { completeWithToken, prepareBootstrap } from "./auth/bootstrap.js";
import { pruneDelistedClients, seedClients } from "./connector/clients.js";
import { mcpCalls } from "./connector/mount.js";
import { SCOPES } from "./connector/resource.js";
import type { ServerDeps } from "./deps.js";
import { createApp } from "./http/app.js";
import { closeWithin } from "./http/close.js";
import { toErrorBody } from "./http/errors.js";
import { type AssistantParts, buildDeps, stopAssistant } from "./main.js";
import { migrateAll } from "./migrate-all.js";

export type StandaloneOptions = {
  /** PUBLIC_URL, PGLITE_DIR, BETTER_AUTH_SECRETS, PERSONAL_KEY_PEPPER, and the ASSISTANT_ variables with the assistant on. Never process.env. */
  env: Record<string, string>;
  /** Inside a fresh 0700 folder the caller makes: that folder and the token are the guard, and it holds no stale socket. */
  socketPath: string;
  /** 32 random bytes in base64url, new at each launch. */
  launchToken: string;
  account: { email: string; password: string };
  webRoot: string;
  log: (line: string) => void;
};

export type Standalone = {
  firstRun: boolean;
  deps: ServerDeps;
  /** The database folder as a gzipped tar, taken while the server runs. */
  dump(): Promise<Uint8Array>;
  /** Opens the connector port on 127.0.0.1, closing any open one first. Rejects with code PORT_IN_USE when it is taken. */
  openConnector(opts: { port: number; token: string }): Promise<void>;
  closeConnector(): Promise<void>;
  close(): Promise<void>;
};

/** The client a revision written through the connector port records. */
export const LOCAL_CLIENT = "local";

export const STANDALONE_NAMES = { name: "You", organizationName: "Personal" };

// 32 bytes in base64url. Decoding alone would skip a character outside the alphabet.
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const NO_LAUNCH_TOKEN = {
  error: { code: "NO_LAUNCH_TOKEN", message: "Not allowed" },
};

const MAX_BODY = 8 * 1024 * 1024;

const refuse = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });

/** The body, or null when it is longer than `max`, read no further than that. */
async function bodyWithin(req: Request, max: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The connector port's requests: `POST /mcp` from a program on this computer
 * that holds the token, as the local user. No page, no `/api/`, no OAuth.
 */
function connectorFetch(
  deps: ServerDeps,
  calls: ReturnType<typeof mcpCalls>,
  userId: string,
  port: number,
  token: string,
) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const expected = Buffer.from(`Bearer ${token}`);
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/mcp")
      return refuse(404, "NOT_FOUND", "Not found");
    // Another name for this address is DNS rebinding: a web page's script aimed at the port.
    if (!hosts.has(req.headers.get("host") ?? ""))
      return refuse(403, "BAD_HOST", "Not allowed");
    // An MCP client sends no Origin; a browser always does on a POST.
    if (req.headers.has("origin"))
      return refuse(403, "BAD_ORIGIN", "The request came from another site");
    const sent = Buffer.from(req.headers.get("authorization") ?? "");
    if (sent.length !== expected.length || !timingSafeEqual(sent, expected))
      return refuse(401, "INVALID_TOKEN", "The token is not valid");
    const body = await bodyWithin(req, MAX_BODY);
    if (body === null)
      return refuse(413, "PAYLOAD_TOO_LARGE", "The request body is too large");
    try {
      const r = await calls(
        new Request(req.url, { method: "POST", headers: req.headers, body }),
        { sub: userId, client_id: LOCAL_CLIENT, scope: SCOPES.join(" ") },
      );
      const out = new Response(r.body, r);
      out.headers.set("cache-control", "no-store");
      return out;
    } catch (e) {
      // No Hono here to turn a throw into the server's answer, so this does.
      const [status, body] = toErrorBody(e);
      if (status === 500)
        deps.log(`error: connector port ${(e as Error).name}`);
      return Response.json(body, {
        status,
        headers: { "cache-control": "no-store" },
      });
    }
  };
}

/** The meter's port could not be opened. The name alone reaches the app's log. */
export class AssistantPortError extends Error {
  override name = "AssistantPortError";
}

/** The assistant's part of a stop. The desktop app kills the process at 5 seconds. */
const STOP_MS = 3_000;

/** macOS's sandbox, once it has shown that it holds. Undefined with the assistant off. */
async function checkedRuntime(
  config: Config,
  log: (line: string) => void,
): Promise<SandboxRuntime | undefined> {
  const { assistant, assistantKeys } = config;
  if (assistant === undefined || assistantKeys === undefined) return undefined;
  if (assistant.sandbox.kind !== "mac") {
    throw new ConfigError(
      "Standalone runs the assistant under macOS's own sandbox: set ASSISTANT_MAC_PROGRAM and not ASSISTANT_OPENSHELL_URL",
    );
  }
  const { program, dir } = assistant.sandbox;
  const meterKey = assistantKeys.meter;
  const runtime = macRuntime({ program, dir, meterKey, log });
  await runtime.check();
  return runtime;
}

/** Holds the port on 127.0.0.1, which claude is told, and on ::1, which the profile lets it reach too. */
async function openMeter(
  meter: Meter,
  port: number,
  log: (line: string) => void,
): Promise<void> {
  for (const host of ["127.0.0.1", "::1"]) {
    try {
      await meter.listen(port, host);
    } catch (e) {
      const { code = "" } = e as NodeJS.ErrnoException;
      // This Mac has no IPv6, so nobody else holds that side either.
      if (host === "::1" && ["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(code))
        continue;
      log(
        `assistant: the meter's port did not open on ${host}: ${code || kind(e)}`,
      );
      throw new AssistantPortError("The meter's port did not open");
    }
  }
}

/**
 * The whole server for one person on this machine: PGlite, an account made on
 * the first start, and a socket, where every request must carry the launch
 * token. The start opens a TCP port, the meter's, only with the assistant on.
 * `assistant` is for tests: a runtime given is used without a check.
 */
export async function startStandalone(
  opts: StandaloneOptions,
  assistant: AssistantParts = {},
): Promise<Standalone> {
  // An empty token would compare equal to a missing header.
  if (!TOKEN.test(opts.launchToken)) {
    throw new ConfigError("The launch token must be 32 bytes in base64url");
  }
  const config = loadConfig(opts.env);
  if (config.engine !== "pglite" || config.pgliteDir === undefined) {
    throw new ConfigError(
      "Standalone runs on PGlite only: set PGLITE_DIR and not DATABASE_URL",
    );
  }
  if (config.recovery.mode !== "codes") {
    throw new ConfigError(
      "Standalone has no custodians: RECOVERY_MODE must be codes",
    );
  }
  const runtime = assistant.runtime ?? (await checkedRuntime(config, opts.log));
  await migrateAll(config);
  const db = await openDatabase(config);
  let deps: ServerDeps | undefined;
  let server: ServerType | undefined;
  try {
    deps = buildDeps(config, db, opts.log, { ...assistant, runtime });
    // The token stays in this function: the account is made here, not at /setup.
    const { token } = await prepareBootstrap(deps);
    if (token !== undefined) {
      await completeWithToken(deps, {
        token,
        ...opts.account,
        ...STANDALONE_NAMES,
      });
    }
    const pruned = await pruneDelistedClients(deps);
    if (pruned > 0) {
      opts.log(
        `Removed ${pruned} connector clients whose host is no longer listed`,
      );
    }
    await seedClients(deps);
    if (deps.meter && config.assistant)
      await openMeter(deps.meter, config.assistant.meterPort, opts.log);

    const app = createApp(deps, { webRoot: opts.webRoot });
    const expected = Buffer.from(opts.launchToken);
    const listening = createAdaptorServer({
      fetch: (req, env) => {
        const sent = Buffer.from(req.headers.get("x-launch-token") ?? "");
        if (
          sent.length !== expected.length ||
          !timingSafeEqual(sent, expected)
        ) {
          return Response.json(NO_LAUNCH_TOKEN, { status: 401 });
        }
        return app.fetch(req, env);
      },
    });
    server = listening;
    await new Promise<void>((resolve, reject) => {
      listening.once("error", reject);
      listening.listen(opts.socketPath, () => {
        listening.off("error", reject);
        resolve();
      });
    });
    // The 0700 folder the caller makes is the real guard; this narrows the socket too.
    if (process.platform === "darwin") await chmod(opts.socketPath, 0o600);

    const started = deps;
    let connector: ServerType | undefined;
    let calls: ReturnType<typeof mcpCalls> | undefined;
    const closeConnector = async () => {
      const open = connector;
      connector = undefined;
      if (open?.listening) await closeWithin(open, 0);
    };
    return {
      firstRun: token !== undefined,
      deps: started,
      dump: () => dumpDatabase(db),
      async openConnector({ port, token: connectorToken }) {
        // An empty token would compare equal to a missing header.
        if (!TOKEN.test(connectorToken))
          throw new ConfigError(
            "The connector token must be 32 bytes in base64url",
          );
        await closeConnector();
        const found = await (
          await started.auth.$context
        ).internalAdapter.findUserByEmail(opts.account.email);
        if (found === null) throw new Error("standalone: no local account");
        calls ??= mcpCalls(started);
        const answer = connectorFetch(
          started,
          calls,
          found.user.id,
          port,
          connectorToken,
        );
        const server = createAdaptorServer({
          // One line a request, refusals too, as the server logs its own /mcp. Any other path is not written out: the caller chose it.
          fetch: async (req) => {
            const start = performance.now();
            const res = await answer(req);
            const path =
              new URL(req.url).pathname === "/mcp" ? "/mcp" : "another path";
            started.log(
              `connector port: ${req.method} ${path} ${res.status} ${Math.round(performance.now() - start)}ms`,
            );
            return res;
          },
        });
        await new Promise<void>((resolve, reject) => {
          const failed = (e: NodeJS.ErrnoException) =>
            reject(
              e.code === "EADDRINUSE"
                ? Object.assign(new Error(`Port ${port} is in use`), {
                    code: "PORT_IN_USE",
                  })
                : e,
            );
          server.once("error", failed);
          server.listen(port, "127.0.0.1", () => {
            server.off("error", failed);
            // An accept error such as EMFILE must not end the process.
            server.on("error", (e) =>
              started.log(`error: connector port ${e.name}`),
            );
            resolve();
          });
        });
        connector = server;
      },
      closeConnector,
      close: async () => {
        try {
          await closeConnector();
        } finally {
          await shutdown(listening, started, db);
        }
      },
    };
  } catch (e) {
    // The start error is the one that matters, not a cleanup failure.
    await shutdown(server, deps, db).catch(() => {});
    throw e;
  }
}

/** Unpacks a `dump()` into `dir`, which must be missing or empty. Nothing may have `dir` open. */
export function restoreStandalone(
  dir: string,
  archive: Uint8Array,
): Promise<void> {
  return restoreDatabase(dir, archive);
}

/** Each step runs even when an earlier one fails, and a second call is harmless. */
async function shutdown(
  server: ServerType | undefined,
  deps: ServerDeps | undefined,
  db: Db,
): Promise<void> {
  try {
    if (server?.listening) await closeWithin(server, 0);
  } finally {
    try {
      deps?.unlock.stop();
      if (deps) await stopAssistant(deps, STOP_MS);
    } finally {
      await db.close();
    }
  }
}

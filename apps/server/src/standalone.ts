import { timingSafeEqual } from "node:crypto";
import { chmod } from "node:fs/promises";
import { ConfigError, loadConfig, openDatabase } from "@aios/core";
import { createAdaptorServer } from "@hono/node-server";
import { completeWithToken, prepareBootstrap } from "./auth/bootstrap.js";
import { pruneDelistedClients, seedClients } from "./connector/clients.js";
import type { ServerDeps } from "./deps.js";
import { createApp } from "./http/app.js";
import { buildDeps } from "./main.js";
import { migrateAll } from "./migrate-all.js";

export type StandaloneOptions = {
  /** PUBLIC_URL, PGLITE_DIR, BETTER_AUTH_SECRETS, PERSONAL_KEY_PEPPER. Never process.env. */
  env: Record<string, string>;
  socketPath: string;
  launchToken: string;
  account: { email: string; password: string };
  webRoot: string;
  log: (line: string) => void;
};

export type Standalone = {
  firstRun: boolean;
  deps: ServerDeps;
  close(): Promise<void>;
};

export const STANDALONE_NAMES = { name: "You", organizationName: "Personal" };

const NO_LAUNCH_TOKEN = {
  error: { code: "NO_LAUNCH_TOKEN", message: "Not allowed" },
};

/**
 * The whole server for one person on this machine: PGlite, an account made on
 * the first start, and a socket with no TCP port. Every request must carry
 * the launch token.
 */
export async function startStandalone(
  opts: StandaloneOptions,
): Promise<Standalone> {
  const config = loadConfig(opts.env);
  if (config.engine !== "pglite" || config.pgliteDir === undefined) {
    throw new ConfigError(
      "Standalone runs on PGlite only: set PGLITE_DIR and not DATABASE_URL",
    );
  }
  await migrateAll(config);
  const db = await openDatabase(config);
  const deps = buildDeps(config, db, opts.log);
  try {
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

    const app = createApp(deps, { webRoot: opts.webRoot });
    const expected = Buffer.from(opts.launchToken);
    const server = createAdaptorServer({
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
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(opts.socketPath, resolve);
    });
    // The 0700 folder the caller makes is the real guard; this narrows the socket too.
    if (process.platform === "darwin") await chmod(opts.socketPath, 0o600);

    return {
      firstRun: token !== undefined,
      deps,
      async close() {
        await new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        );
        deps.unlock.stop();
        await deps.db.close();
      },
    };
  } catch (e) {
    deps.unlock.stop();
    await db.close();
    throw e;
  }
}

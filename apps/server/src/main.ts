import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import {
  type Config,
  createAuditSink,
  createUnlockStore,
  type Db,
  loadConfig,
  openDatabase,
} from "@aios/core";
import { serve } from "@hono/node-server";
import { createAuth } from "./auth/auth.js";
import { prepareBootstrap } from "./auth/bootstrap.js";
import { createMailer } from "./auth/mail.js";
import { assertNoShadowedProviders } from "./auth/providers.js";
import { pruneDelistedClients, seedClients } from "./connector/clients.js";
import type { ServerDeps } from "./deps.js";
import { syncEscrow } from "./escrow/startup.js";
import { createApp } from "./http/app.js";
import { closeWithin, trackRequests } from "./http/close.js";
import { migrateAll } from "./migrate-all.js";

/** An export may run 120 seconds, and the chart gives a pod 130 to stop. */
const STOP_GRACE_MS = 125_000;

/**
 * The deployed wiring. The mailer is made once, and its presence turns the
 * mail senders on. The one unlock store is also the key bus Better Auth drops
 * keys through. loadConfig has already refused a pepper that is not 32 bytes.
 */
export function buildDeps(
  config: Config,
  db: Db,
  log: (line: string) => void,
): ServerDeps {
  const unlock = createUnlockStore({ idleSeconds: config.personalIdleSeconds });
  const mail = config.smtp && createMailer(config.smtp);
  const audit = createAuditSink(db, log);
  const auth = createAuth({ config, db, keyBus: unlock, audit, mail, log });
  return {
    config,
    db,
    auth,
    keyBus: unlock,
    unlock,
    audit,
    mail,
    now: Date.now,
    log,
  };
}

async function main(): Promise<void> {
  // As process 1 in a container, node ignores a signal it has no handler for, so a pod
  // deleted before the listener exists would wait out its whole grace period.
  const early = () => process.exit(0);
  process.once("SIGINT", early);
  process.once("SIGTERM", early);
  const log = (line: string) => console.log(line);
  const config = loadConfig();
  // A container deployment migrates in its own one-shot service, which alone holds the owner URL.
  if (config.engine === "pglite" || config.migrateDatabaseUrl !== undefined) {
    await migrateAll(config);
  }
  const db = await openDatabase(config);
  const deps = buildDeps(config, db, log);
  await assertNoShadowedProviders(deps);
  const { token } = await prepareBootstrap(deps);
  if (token !== undefined) {
    log(
      `Finish setup at ${config.publicUrl}/setup with this one-time token, valid for an hour: ${token}`,
    );
  }
  const pruned = await pruneDelistedClients(deps);
  if (pruned > 0) {
    log(`Removed ${pruned} connector clients whose host is no longer listed`);
  }
  await seedClients(deps);
  await syncEscrow(deps);
  const port = Number(process.env.PORT ?? 8787);
  const server = serve({ fetch: createApp(deps).fetch, port }, () =>
    log(`listening on port ${port}`),
  );
  // Not HTTP/2: serve() makes that only when given a createServer of its own.
  trackRequests(server as Server);
  const stop = () => {
    deps.unlock.stop();
    // Requests under way may finish. A connection that carries none ends at
    // once: a browser's spare one would hold the process until it let go.
    void closeWithin(server, STOP_GRACE_MS)
      .catch(() => {})
      .then(() => db.close())
      .then(() => process.exit(0));
  };
  process.off("SIGINT", early);
  process.off("SIGTERM", early);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}

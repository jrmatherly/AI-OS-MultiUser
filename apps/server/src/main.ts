import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { getCACertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import {
  type Config,
  ConfigError,
  createAuditSink,
  createUnlockStore,
  type Db,
  loadConfig,
  openDatabase,
} from "@aios/core";
import { shippedSkills } from "@aios/skills";
import { serve } from "@hono/node-server";
import { createBackground, startSchedules } from "./assistant/background.js";
import { BETAS, createMeter, kind } from "./assistant/meter.js";
import { openShellRuntime } from "./assistant/openshell.js";
import {
  createPool,
  revokeAssistant,
  withAssistant,
} from "./assistant/pool.js";
import type { SandboxRuntime } from "./assistant/sandbox.js";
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

/** Node's own authorities, which its `ca` option would replace, and the file's. */
function modelAuthorities(path: string): string[] {
  try {
    const pem = readFileSync(path, "utf8");
    // Node ignores a `ca` that holds no certificate. This throws.
    new X509Certificate(pem);
    return [...getCACertificates("default"), pem];
  } catch {
    throw new ConfigError(
      "ASSISTANT_MODEL_CA cannot be read or holds no certificate",
    );
  }
}

/** What the caller makes of the assistant: standalone its runtime, a test also the model the meter forwards to. */
export type AssistantParts = { runtime?: SandboxRuntime; upstream?: string };

/**
 * The deployed wiring. The mailer is made once, and its presence turns the
 * mail senders on. The one unlock store is also the key bus Better Auth drops
 * keys through. loadConfig has already refused a pepper that is not 32 bytes.
 */
export function buildDeps(
  config: Config,
  db: Db,
  log: (line: string) => void,
  assistant?: AssistantParts,
): ServerDeps {
  const unlock = createUnlockStore({ idleSeconds: config.personalIdleSeconds });
  const mail = config.smtp && createMailer(config.smtp);
  const audit = createAuditSink(db, log);
  const keyBus = config.assistant ? withAssistant(unlock, () => deps) : unlock;
  const auth = createAuth({
    config,
    db,
    keyBus,
    audit,
    mail,
    log,
    onAccessChange: revokeAssistant(() => deps),
  });
  const deps: ServerDeps = {
    config,
    db,
    auth,
    keyBus,
    unlock,
    audit,
    mail,
    skills: shippedSkills(),
    now: Date.now,
    log,
  };
  const cfg = config.assistant;
  if (cfg) {
    // loadConfig sets the keys exactly when the assistant is.
    const keys = config.assistantKeys;
    if (keys === undefined) throw new Error("the assistant has no keys");
    const meter = createMeter(deps, {
      upstream:
        assistant?.upstream ?? cfg.modelBaseUrl ?? "https://api.anthropic.com",
      modelKey: keys.model,
      meterKey: keys.meter,
      betas: BETAS,
      ca: cfg.modelCa === undefined ? undefined : modelAuthorities(cfg.modelCa),
    });
    deps.meter = meter;
    let runtime = assistant?.runtime;
    if (runtime === undefined) {
      if (cfg.sandbox.kind !== "openshell")
        throw new Error("the caller makes this sandbox's runtime");
      const openShell = openShellRuntime(cfg.sandbox, {
        deployment: config.publicUrl,
        meterUrl: cfg.meterUrl,
        meterKey: keys.meter,
        log,
      });
      // Not awaited: the rest of the server does not need the gateway.
      openShell.prepare().catch(() => {}); // it logs its own failure
      runtime = openShell;
    }
    deps.assistant = createPool(deps, cfg, runtime, meter);
    if (cfg.backgroundRuns)
      deps.background = createBackground(deps, cfg, runtime, meter);
  }
  return deps;
}

/** Ends every run, waits for them `graceMs` at most, and then closes the meter, which they use. Their last rows need the database, so close that after. */
export async function stopAssistant(
  { assistant, background, meter, log }: ServerDeps,
  graceMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all([assistant?.stopAll(), background?.stopAll()]),
    new Promise<void>((r) => {
      timer = setTimeout(() => {
        log("assistant: runs did not stop: TIMEOUT");
        r();
      }, graceMs);
    }),
  ])
    .catch((e) => log(`assistant: runs did not stop: ${kind(e)}`))
    .finally(() => clearTimeout(timer));
  await meter?.close();
}

/** Starts the server and stops it on SIGINT or SIGTERM. `test` replaces OpenShell's sandboxes and the model the meter forwards to. */
export async function run(
  test?: (config: Config) => { runtime: SandboxRuntime; upstream: string },
): Promise<void> {
  // As process 1 in a container, node ignores a signal it has no handler for, so a pod
  // deleted before the listener exists would wait out its whole grace period.
  const early = () => process.exit(0);
  process.once("SIGINT", early);
  process.once("SIGTERM", early);
  const log = (line: string) => console.log(line);
  const config = loadConfig();
  if (config.assistant?.sandbox.kind === "mac") {
    throw new ConfigError(
      "ASSISTANT_MAC_PROGRAM is for the desktop app's own server alone",
    );
  }
  // A container deployment migrates in its own one-shot service, which alone holds the owner URL.
  if (config.engine === "pglite" || config.migrateDatabaseUrl !== undefined) {
    await migrateAll(config);
  }
  const db = await openDatabase(config);
  const deps = buildDeps(config, db, log, test?.(config));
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
  const endSchedules = await startSchedules(deps);
  const port = Number(process.env.PORT ?? 8787);
  const server = serve({ fetch: createApp(deps).fetch, port }, () =>
    log(`listening on port ${port}`),
  );
  // Not HTTP/2: serve() makes that only when given a createServer of its own.
  trackRequests(server as Server);
  const { meter } = deps;
  if (meter && config.assistant) {
    const { meterPort, meterHost, meterTls } = config.assistant;
    log(
      `meter listening on port ${await meter.listen(meterPort, meterHost, meterTls)}`,
    );
  }
  const stop = () => {
    deps.unlock.stop();
    endSchedules();
    // Ends the chats' runs, whose streams the close below would wait on, and the
    // scheduled ones, whose ends need the database.
    const assistant = stopAssistant(deps, STOP_GRACE_MS);
    // Requests under way may finish. A connection that carries none ends at
    // once: a browser's spare one would hold the process until it let go.
    void Promise.all([
      closeWithin(server, STOP_GRACE_MS).catch(() => {}),
      assistant.catch(() => {}),
    ])
      .then(() => db.close())
      .then(() => process.exit(0));
  };
  process.off("SIGINT", early);
  process.off("SIGTERM", early);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run();
}

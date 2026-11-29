import { fileURLToPath } from "node:url";
import {
  type Config,
  createAuditSink,
  type Db,
  type KeyBus,
  loadConfig,
  openDatabase,
} from "@aios/core";
import { serve } from "@hono/node-server";
import { createAuth } from "./auth/auth.js";
import { prepareBootstrap } from "./auth/bootstrap.js";
import { createMailer } from "./auth/mail.js";
import type { ServerDeps } from "./deps.js";
import { createApp } from "./http/app.js";
import { migrateAll } from "./migrate-all.js";

/** The deployed wiring. The mailer is made once, and its presence turns the mail senders on. */
export function buildDeps(
  config: Config,
  db: Db,
  log: (line: string) => void,
): ServerDeps {
  // Until the unlock store, nothing holds a key to drop.
  const keyBus: KeyBus = { dropSession() {}, dropUser() {} };
  const mail = config.smtp && createMailer(config.smtp);
  const audit = createAuditSink(db, log);
  const auth = createAuth({ config, db, keyBus, audit, mail, log });
  return { config, db, auth, keyBus, audit, mail, now: Date.now, log };
}

async function main(): Promise<void> {
  const log = (line: string) => console.log(line);
  const config = loadConfig();
  await migrateAll(config);
  const db = await openDatabase(config);
  const deps = buildDeps(config, db, log);
  const { token } = await prepareBootstrap(deps);
  if (token !== undefined) {
    log(
      `Finish setup at ${config.publicUrl}/setup with this one-time token, valid for an hour: ${token}`,
    );
  }
  const port = Number(process.env.PORT ?? 8787);
  const server = serve({ fetch: createApp(deps).fetch, port }, () =>
    log(`listening on port ${port}`),
  );
  const stop = () => {
    server.close(() => {
      void db.close().then(() => process.exit(0));
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}

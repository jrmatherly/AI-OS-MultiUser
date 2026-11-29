import type { AuditSink, Config, Db, KeyBus } from "@aios/core";
import type { Auth } from "./auth/auth.js";
import type { Mailer } from "./auth/mail.js";

export type ServerDeps = {
  config: Config;
  db: Db;
  auth: Auth;
  keyBus: KeyBus;
  audit: AuditSink;
  mail?: Mailer;
  now: () => number;
  log: (line: string) => void;
};

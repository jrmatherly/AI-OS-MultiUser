import type { AuditSink, Config, Db, KeyBus, UnlockStore } from "@aios/core";
import type { AssistantPool } from "./assistant/pool.js";
import type { Auth } from "./auth/auth.js";
import type { Mailer } from "./auth/mail.js";

export type ServerDeps = {
  config: Config;
  db: Db;
  auth: Auth;
  /** `unlock`, or a wrapper that passes each drop on to it. */
  keyBus: KeyBus;
  /** The one store of unlocked keys in this process. */
  unlock: UnlockStore;
  audit: AuditSink;
  mail?: Mailer;
  /** Set when the assistant is configured. */
  assistant?: AssistantPool;
  now: () => number;
  log: (line: string) => void;
};

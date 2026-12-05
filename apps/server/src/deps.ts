import type {
  AuditSink,
  Config,
  Db,
  KeyBus,
  Shipped,
  UnlockStore,
} from "@aios/core";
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
  /** The skills this release ships for the assistant. */
  skills: readonly Shipped[];
  now: () => number;
  log: (line: string) => void;
};

export const VERSION = "0.1.0";

export { type Config, loadConfig } from "./config/config.js";
export { ConfigError, isLocalhost, readEnv } from "./config/env.js";
export { type OidcProvider, parseProviders } from "./config/providers.js";
export { type Db, openDatabase } from "./db/connect.js";
export { migrate, runAuthStatements } from "./db/migrate.js";
export {
  type Dialect,
  type QueryResult,
  type RawBuilder,
  sql,
  type Tx,
  withSystem,
  withUser,
} from "./db/tx.js";
export type { Actor } from "./policy/actor.js";

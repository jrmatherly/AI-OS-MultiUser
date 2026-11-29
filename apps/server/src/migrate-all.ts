import { type Config, type Db, migrate } from "@aios/core";
import { getMigrations } from "better-auth/db/migration";
import { createAuth } from "./auth/auth.js";

/** Better Auth's own migrations, for `migrate` to run as aios_auth. */
export function authMigrationsFor(config: Config): (db: Db) => Promise<void> {
  return async (db) => {
    const auth = createAuth({
      config,
      db,
      keyBus: { dropSession() {}, dropUser() {} },
      audit: async () => {},
    });
    // Leaves its Kysely open: the dialect's pool or instance belongs to `db`.
    await (await getMigrations(auth.options)).runMigrations();
  };
}

export function migrateAll(config: Config): Promise<void> {
  return migrate(config, { authMigrations: authMigrationsFor(config) });
}

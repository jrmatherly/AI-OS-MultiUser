import { PGlite } from "@electric-sql/pglite";
import { type Dialect, Kysely, PGliteDialect, PostgresDialect } from "kysely";
import pg from "pg";
import type { Config } from "../config/config.js";
import { ConfigError } from "../config/env.js";
import type { AppSchema } from "./schema.js";

export type Db = {
  engine: "postgres" | "pglite";
  authDialect: Dialect;
  close(): Promise<void>;
};

/** PGlite's session role after migrating: aios_app and aios_auth, no superuser. */
export const EMBEDDED_ROLE = "aios_embedded";

/**
 * The query handles behind a `Db`. They live only in this WeakMap, so a caller
 * holding a `Db` has no property to reach them through.
 */
type Handles = {
  /** PostgreSQL: a pool of `aios_app`. PGlite: the one connection, as `EMBEDDED_ROLE` once migrated. */
  app: Kysely<AppSchema>;
  /** PostgreSQL: a pool of `aios_owner`, present when the owner URL is set. PGlite: the same connection as `app`. */
  owner?: Kysely<unknown>;
};

const handles = new WeakMap<Db, Handles>();

/** For `packages/core/src/db` only. The package entry points never export it. */
export function handlesOf(db: Db): Handles {
  const h = handles.get(db);
  if (h === undefined) throw new Error("Not an open database");
  return h;
}

// One instance per data directory and process, because PGlite cannot open a
// directory twice. `migrate` and the server share it this way.
const pglites = new Map<string, { pglite: PGlite; users: number }>();

export async function openDatabase(config: Config): Promise<Db> {
  return config.engine === "pglite" ? openPglite(config) : openPostgres(config);
}

async function openPglite(config: Config): Promise<Db> {
  const dir = config.pgliteDir ?? "memory://";
  let entry = pglites.get(dir);
  if (entry === undefined) {
    entry = { pglite: new PGlite(dir), users: 0 };
    pglites.set(dir, entry);
  }
  entry.users++;
  const { pglite } = entry;
  await pglite.waitReady;
  // A fresh folder has no role yet; migrate makes it and sets it.
  const role = await pglite.query("select 1 from pg_roles where rolname = $1", [
    EMBEDDED_ROLE,
  ]);
  // This stops a mistake, not hostile code: `reset role` undoes it.
  if (role.rows.length > 0) await pglite.exec(`set role ${EMBEDDED_ROLE}`);
  const app = new Kysely<AppSchema>({ dialect: new PGliteDialect({ pglite }) });
  let closed = false;
  const db: Db = {
    engine: "pglite",
    authDialect: new PGliteDialect({ pglite }),
    async close() {
      if (closed) return;
      closed = true;
      if (--entry.users > 0) return;
      pglites.delete(dir);
      await pglite.close();
    },
  };
  handles.set(db, { app, owner: app as Kysely<unknown> });
  return db;
}

async function openPostgres(config: Config): Promise<Db> {
  if (config.databaseUrl === undefined) {
    throw new ConfigError("Set DATABASE_URL");
  }
  if (config.authDatabaseUrl === undefined) {
    throw new ConfigError("Set AUTH_DATABASE_URL");
  }
  const pool = (url: string) => {
    const p = new pg.Pool({
      connectionString: url,
      connectionTimeoutMillis: config.connectTimeoutMs,
    });
    // Without a listener, an idle client dropped by the server (restart, idle
    // timeout) is an unhandled 'error' that exits the process. The pool then
    // opens a new client on the next query. Only the code is logged, never the URL.
    p.on("error", (err: Error & { code?: string }) => {
      console.error(
        `database: idle connection lost (${err.code ?? "no code"})`,
      );
    });
    return p;
  };
  const app = new Kysely<AppSchema>({
    dialect: new PostgresDialect({ pool: pool(config.databaseUrl) }),
  });
  const owner =
    config.migrateDatabaseUrl === undefined
      ? undefined
      : new Kysely<unknown>({
          dialect: new PostgresDialect({
            pool: pool(config.migrateDatabaseUrl),
          }),
        });
  const authPool = pool(config.authDatabaseUrl);
  const db: Db = {
    engine: "postgres",
    authDialect: new PostgresDialect({ pool: authPool }),
    async close() {
      await Promise.all([app.destroy(), owner?.destroy(), authPool.end()]);
    },
  };
  handles.set(db, { app, owner });
  return db;
}

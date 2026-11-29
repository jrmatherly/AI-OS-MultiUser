import { Kysely, sql, type Transaction } from "kysely";
import type { Config } from "../config/config.js";
import { ConfigError } from "../config/env.js";
import { type Db, handlesOf, openDatabase } from "./connect.js";
import * as schemas from "./migrations/0001_schemas.js";
import * as notes from "./migrations/0002_notes.js";
import * as bootstrapState from "./migrations/0003_bootstrap_state.js";

type Migration = [
  name: string,
  up: (trx: Transaction<unknown>) => Promise<void>,
];

/** In order. The first runs as the connecting role, every later one as aios_owner. */
const migrations: [Migration, ...Migration[]] = [
  ["0001_schemas", schemas.up],
  ["0002_notes", notes.up],
  ["0003_bootstrap_state", bootstrapState.up],
];

const LOCK_KEY = 7_301_001;

export async function migrate(
  config: Config,
  opts: { authMigrations?: (db: Db) => Promise<void> } = {},
): Promise<void> {
  const db = await openDatabase(config);
  try {
    const { owner } = handlesOf(db);
    if (owner === undefined) throw new ConfigError("Set MIGRATE_DATABASE_URL");
    await owner.connection().execute(async (conn) => {
      // A session lock, so a second migrate waits for the whole run, auth migrations included.
      await sql`select pg_advisory_lock(${LOCK_KEY})`.execute(conn);
      try {
        await sql`
          create table if not exists public.aios_migrations (
            name text primary key,
            applied_at timestamptz not null default now()
          )`.execute(conn);
        const [first, ...later] = migrations;
        await apply(conn, first, false);
        await asAuth(db, conn, opts.authMigrations);
        for (const m of later) await apply(conn, m, true);
      } finally {
        await sql`select pg_advisory_unlock(${LOCK_KEY})`.execute(conn);
      }
    });
  } finally {
    await db.close();
  }
}

async function apply(
  conn: Kysely<unknown>,
  [name, up]: Migration,
  asOwner: boolean,
): Promise<void> {
  await conn.transaction().execute(async (trx) => {
    const done = await sql`
      select 1 from public.aios_migrations where name = ${name}`.execute(trx);
    if (done.rows.length > 0) return;
    // Recorded before the role drops, because on PGlite the superuser owns this table.
    await sql`insert into public.aios_migrations (name) values (${name})`.execute(
      trx,
    );
    if (asOwner) await sql`set local role aios_owner`.execute(trx);
    await up(trx);
  });
}

/** Grants on schema auth and Better Auth's migrations, all as aios_auth. */
async function asAuth(
  db: Db,
  conn: Kysely<unknown>,
  authMigrations: ((db: Db) => Promise<void>) | undefined,
): Promise<void> {
  // Better Auth's migrations open with `create schema if not exists auth`, and
  // PostgreSQL checks CREATE on the database before it sees that the schema
  // exists. So aios_auth holds CREATE for this step only. conn is the database
  // owner: aios_owner on PostgreSQL, the superuser on PGlite.
  await onDatabase(conn, "grant create on database %I to aios_auth");
  // PGlite has one session, so the role is set on it. On PostgreSQL authDialect
  // already connects as aios_auth.
  if (db.engine === "pglite") await sql`set role aios_auth`.execute(conn);
  try {
    // Not destroyed: the dialect's pool or instance belongs to `db`.
    const auth = new Kysely<unknown>({ dialect: db.authDialect });
    await sql`grant usage on schema auth to aios_owner, aios_app`.execute(auth);
    if (authMigrations === undefined) return;
    await authMigrations(db);
    // PostgreSQL checks a SQL function's body as its creator, and aios_owner
    // creates the policy functions that read these. The grant option lets its
    // migrations pass the same read to aios_app.
    await sql`
      grant select on auth.member, auth.team, auth."teamMember"
      to aios_owner with grant option`.execute(auth);
  } finally {
    if (db.engine === "pglite") await sql`reset role`.execute(conn);
    await onDatabase(conn, "revoke create on database %I from aios_auth");
  }
}

/** Runs a statement whose one `%I` is the current database's name. */
async function onDatabase(conn: Kysely<unknown>, statement: string) {
  await sql`
    do $$ begin
      execute format(${sql.lit(statement)}, current_database());
    end $$`.execute(conn);
}

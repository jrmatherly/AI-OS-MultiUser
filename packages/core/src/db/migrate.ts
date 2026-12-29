import { Kysely, sql, type Transaction } from "kysely";
import type { MigrationConfig } from "../config/config.js";
import { ConfigError } from "../config/env.js";
import { type Db, EMBEDDED_ROLE, handlesOf, openDatabase } from "./connect.js";
import * as schemas from "./migrations/0001_schemas.js";
import * as notes from "./migrations/0002_notes.js";
import * as bootstrapState from "./migrations/0003_bootstrap_state.js";
import * as auditLog from "./migrations/0004_audit_log.js";
import * as userKeys from "./migrations/0005_user_keys.js";
import * as purgePersonal from "./migrations/0006_purge_personal.js";
import * as attemptCounts from "./migrations/0007_attempt_counts.js";
import * as revisionClient from "./migrations/0008_revision_client.js";
import * as escrow from "./migrations/0009_escrow.js";
import * as vault from "./migrations/0010_vault.js";
import * as assistantNotice from "./migrations/0011_assistant_notice.js";
import * as skills from "./migrations/0012_skills.js";
import * as budgets from "./migrations/0013_budgets.js";
import * as schedules from "./migrations/0014_schedules.js";
import * as automation from "./migrations/0015_automation.js";
import * as finish from "./migrations/0016_finish.js";

type Migration = [
  name: string,
  up: (trx: Transaction<unknown>) => Promise<void>,
];

/** In order. The first runs as the connecting role, every later one as aios_owner. */
const migrations: [Migration, ...Migration[]] = [
  ["0001_schemas", schemas.up],
  ["0002_notes", notes.up],
  ["0003_bootstrap_state", bootstrapState.up],
  ["0004_audit_log", auditLog.up],
  ["0005_user_keys", userKeys.up],
  ["0006_purge_personal", purgePersonal.up],
  ["0007_attempt_counts", attemptCounts.up],
  ["0008_revision_client", revisionClient.up],
  ["0009_escrow", escrow.up],
  ["0010_vault", vault.up],
  ["0011_assistant_notice", assistantNotice.up],
  ["0012_skills", skills.up],
  ["0013_budgets", budgets.up],
  ["0014_schedules", schedules.up],
  ["0015_automation", automation.up],
  ["0016_finish", finish.up],
];

/** The last migration's name. `/readyz` answers 503 until the database records it. */
export const latestMigration = migrations.reduce((_, m) => m)[0];

const LOCK_KEY = 7_301_001;

export async function migrate(
  config: MigrationConfig,
  opts: {
    authMigrations?: (db: Db) => Promise<string[]>;
    /** Applies migrations up to and including this name only. Tests use it to make an older database. */
    until?: string;
  } = {},
): Promise<void> {
  const last =
    opts.until === undefined
      ? migrations.length
      : migrations.findIndex(([name]) => name === opts.until) + 1;
  if (last === 0) throw new Error(`No migration named ${opts.until}`);
  const db = await openDatabase(config);
  try {
    const { owner } = handlesOf(db);
    if (owner === undefined) throw new ConfigError("Set MIGRATE_DATABASE_URL");
    await owner.connection().execute(async (conn) => {
      // A reopened PGlite folder starts as EMBEDDED_ROLE, and migrating needs the superuser.
      if (db.engine === "pglite") await sql`reset role`.execute(conn);
      // A session lock, so a second migrate waits for the whole run, auth migrations included.
      await sql`select pg_advisory_lock(${LOCK_KEY})`.execute(conn);
      try {
        await sql`
          create table if not exists public.aios_migrations (
            name text primary key,
            applied_at timestamptz not null default now()
          )`.execute(conn);
        const [first, ...later] = migrations.slice(
          0,
          last,
        ) as typeof migrations;
        await apply(conn, first, false);
        await asAuth(db, conn, opts.authMigrations);
        for (const m of later) await apply(conn, m, true);
        // After 0001, which makes aios_app on PGlite. /readyz reads this table as aios_app.
        await sql`grant select on public.aios_migrations to aios_app`.execute(
          conn,
        );
        if (db.engine === "pglite") await restrictSession(conn);
      } finally {
        await sql`select pg_advisory_unlock(${LOCK_KEY})`.execute(conn);
      }
    });
  } finally {
    await db.close();
  }
}

/** Not a numbered migration: creating a role needs the superuser, and every migration after 0001 runs as aios_owner. */
async function restrictSession(conn: Kysely<unknown>): Promise<void> {
  const role = sql.raw(EMBEDDED_ROLE);
  await sql`
    do $$ begin
      if not exists (select from pg_roles where rolname = '${role}') then
        create role ${role} nologin nosuperuser nobypassrls in role aios_app, aios_auth;
      end if;
    end $$`.execute(conn);
  // This stops a mistake, not hostile code: `reset role` undoes it.
  await sql`set role ${role}`.execute(conn);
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

/**
 * Grants on schema auth and Better Auth's migrations, all as aios_auth.
 * `authMigrations` returns the DDL; it is run here, in one transaction.
 */
async function asAuth(
  db: Db,
  conn: Kysely<unknown>,
  authMigrations: ((db: Db) => Promise<string[]>) | undefined,
): Promise<void> {
  // PGlite has one session, so the role is set on it. On PostgreSQL authDialect
  // already connects as aios_auth.
  if (db.engine === "pglite") await sql`set role aios_auth`.execute(conn);
  try {
    // Not destroyed: the dialect's pool or instance belongs to `db`.
    const auth = new Kysely<unknown>({ dialect: db.authDialect });
    await sql`grant usage on schema auth to aios_owner, aios_app`.execute(auth);
    if (authMigrations === undefined) return;
    const statements = await authMigrations(db);
    await auth.transaction().execute(async (trx) => {
      for (const s of statements) await sql.raw(s).execute(trx);
    });
    // PostgreSQL checks a SQL function's body as its creator, and aios_owner
    // creates the policy functions that read these. The grant option lets its
    // migrations pass the same read to aios_app.
    await sql`
      grant select on auth.member, auth.team, auth."teamMember"
      to aios_owner with grant option`.execute(auth);
    // The escrow functions test the user's role and ban, and read when the account was made.
    await sql`
      grant select (id, role, banned, "createdAt") on auth."user"
      to aios_owner`.execute(auth);
  } finally {
    if (db.engine === "pglite") await sql`reset role`.execute(conn);
  }
}

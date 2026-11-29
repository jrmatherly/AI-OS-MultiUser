import { randomUUID } from "node:crypto";
import { Kysely, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe } from "vitest";
import type { Config } from "../config/config.js";
import { type Db, openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";

export type EngineCtx = { db: Db; config: Config; ownerUrl?: string };
type Opts = { authMigrations?: (db: Db) => Promise<void> };

const testConfig = {
  publicUrl: "http://localhost:8787",
  authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
  passwordLogin: true,
  oidcProviders: [],
  personalKeyPepper: Buffer.alloc(32),
  personalIdleSeconds: 900,
  clientIpHeader: "x-real-ip",
} satisfies Partial<Config>;

// Fixed test passwords for a throwaway database. Deployment makes its own.
const roles = {
  aios_owner: "aios-owner-test",
  aios_auth: "aios-auth-test",
  aios_app: "aios-app-test",
};

/**
 * Registers `body` once per engine, each with a fresh, migrated database:
 * PGlite always, PostgreSQL when TEST_PG_URL (a superuser URL) is set.
 * `ctx` is filled in before the first test runs.
 */
export function forEachEngine(
  name: string,
  body: (ctx: EngineCtx) => void,
  opts: Opts = {},
): void {
  describe(name, () => {
    describe("pglite", () => {
      const ctx = {} as EngineCtx;
      beforeAll(async () => {
        ctx.config = {
          ...testConfig,
          engine: "pglite",
          pgliteDir: `memory://${randomUUID()}`,
        };
        // Opened first, so migrate shares this in-memory instance.
        ctx.db = await openDatabase(ctx.config);
        await migrate(ctx.config, opts);
      });
      afterAll(() => ctx.db?.close());
      body(ctx);
    });

    const superUrl = process.env.TEST_PG_URL;
    if (!superUrl) {
      describe.skip("postgres (TEST_PG_URL not set)", () =>
        body({} as EngineCtx));
      return;
    }
    describe("postgres", () => {
      const ctx = {} as EngineCtx;
      const database = `aios_test_${randomUUID().replaceAll("-", "")}`;
      const urlAs = (user?: keyof typeof roles) => {
        const url = new URL(superUrl);
        url.pathname = `/${database}`;
        if (user !== undefined) {
          url.username = user;
          url.password = roles[user];
        }
        return url.toString();
      };
      beforeAll(async () => {
        await createDatabase(superUrl, database);
        await asSuperuser(urlAs(), [
          "create schema auth authorization aios_auth",
        ]);
        ctx.ownerUrl = urlAs("aios_owner");
        ctx.config = {
          ...testConfig,
          engine: "postgres",
          databaseUrl: urlAs("aios_app"),
          authDatabaseUrl: urlAs("aios_auth"),
          migrateDatabaseUrl: ctx.ownerUrl,
        };
        await migrate(ctx.config, opts);
        ctx.db = await openDatabase(ctx.config);
      });
      afterAll(async () => {
        await ctx.db?.close();
        await asSuperuser(superUrl, [
          `drop database if exists "${database}" with (force)`,
        ]);
      });
      body(ctx);
    });
  });
}

/** Makes the roles once per server, then the database. Parallel test files race here, hence the lock. */
async function createDatabase(
  superUrl: string,
  database: string,
): Promise<void> {
  const names = Object.keys(roles)
    .map((r) => `'${r}'`)
    .join(", ");
  const ensureRoles = Object.keys(roles).map(
    (r) =>
      `do $$ begin if not exists (select from pg_roles where rolname = '${r}') then create role ${r}; end if; end $$`,
  );
  const plain = "login nosuperuser nocreaterole nocreatedb noreplication";
  await asSuperuser(superUrl, [
    "select pg_advisory_lock(7301002)",
    ...ensureRoles,
    // Converges an existing role to the test settings too.
    `alter role aios_owner ${plain} bypassrls password '${roles.aios_owner}'`,
    `alter role aios_auth ${plain} nobypassrls password '${roles.aios_auth}'`,
    `alter role aios_app ${plain} nobypassrls password '${roles.aios_app}'`,
    // A membership would let one role act as another and void the RLS tests.
    // The harness grants none, so any is stale and must be removed by hand.
    `do $$ declare found text; begin
       select string_agg(m.rolname || ' in ' || r.rolname, ', ') into found
       from pg_auth_members a
       join pg_roles r on r.oid = a.roleid join pg_roles m on m.oid = a.member
       where r.rolname in (${names}) or m.rolname in (${names});
       if found is not null then
         raise exception 'Test roles have memberships (%). Revoke them or drop the roles.', found;
       end if;
     end $$`,
    `create database "${database}" owner aios_owner`,
    "select pg_advisory_unlock(7301002)",
  ]);
}

async function asSuperuser(url: string, statements: string[]): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const s of statements) await client.query(s);
  } finally {
    await client.end();
  }
}

/**
 * Creates, as aios_auth, the parts of Better Auth's tables that later SQL reads.
 * Core suites pass it as `authMigrations`; migrate sets the role on PGlite.
 */
export async function stubAuthTables(db: Db): Promise<void> {
  // Not destroyed: the dialect's pool or instance belongs to `db`.
  const auth = new Kysely<unknown>({ dialect: db.authDialect });
  for (const table of [
    sql`create table if not exists auth."user" (id text primary key, email text)`,
    sql`create table if not exists auth.member (id text primary key, "organizationId" text, "userId" text, role text)`,
    sql`create table if not exists auth.team (id text primary key, "organizationId" text, name text)`,
    sql`create table if not exists auth."teamMember" (id text primary key, "teamId" text, "userId" text)`,
  ]) {
    await table.execute(auth);
  }
}

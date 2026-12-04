import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Kysely, type RawBuilder } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe } from "vitest";
import type { Config } from "../config/config.js";
import { type Db, openDatabase } from "../db/connect.js";
import { migrate } from "../db/migrate.js";
import { testEnv } from "./env.js";

export type EngineCtx = { db: Db; config: Config; ownerUrl?: string };
type Opts = { authMigrations?: (db: Db) => Promise<string[]> };

const CONNECT_TIMEOUT_MS = 10_000;

const testConfig = {
  publicUrl: "http://localhost:8787",
  authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
  passwordLogin: true,
  oidcProviders: [],
  samlProviders: [],
  personalKeyPepper: Buffer.alloc(32),
  personalIdleSeconds: 900,
  clientIpHeader: "x-real-ip",
  clientIpTrustedProxies: [],
  oauthClientHosts: ["client.test"],
  oauthClients: [],
  desktopSignIn: true,
  passkeys: false,
  vault: true,
  recovery: { mode: "codes", modeSet: false, threshold: 2, custodians: [] },
  connectTimeoutMs: CONNECT_TIMEOUT_MS,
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

    const superUrl = testEnv("TEST_PG_URL");
    if (!superUrl) {
      describe.skip("postgres (TEST_PG_URL not set)", () =>
        body({} as EngineCtx));
      return;
    }
    describe("postgres", () => {
      const ctx = {} as EngineCtx;
      let test: TestDatabase | undefined;
      beforeAll(async () => {
        test = await createTestDatabase(superUrl);
        ctx.ownerUrl = test.config.migrateDatabaseUrl;
        ctx.config = { ...testConfig, ...test.config };
        await migrate(ctx.config, opts);
        ctx.db = await openDatabase(ctx.config);
      });
      afterAll(async () => {
        const closing = ctx.db?.close();
        try {
          // Vitest does not cancel a timed-out hook, and pg-pool's end() waits for every checked-out client.
          const settled =
            closing === undefined ||
            (await Promise.race([
              closing.then(
                () => true,
                () => true,
              ),
              delay(5_000, false, { ref: false }),
            ]));
          if (settled) {
            await closing;
          } else {
            // Its outcome stops mattering once the drop below ends the connections.
            closing?.catch(() => {});
            const database = new URL(ctx.ownerUrl ?? "").pathname.slice(1);
            const held = await asSuperuser(superUrl, [
              `select pid, usename, state, wait_event_type, wait_event,
                 (now() - xact_start)::text as xact_age, left(query, 200) as query
               from pg_stat_activity where datname = '${database}'`,
            ]);
            // Not console.error: Vitest loses intercepted output when the drop then crashes the worker.
            process.stderr.write(
              `${[
                `engines: the pools of ${database} did not close in 5 s, so a forced drop ends these connections:`,
                ...held.map((r) => JSON.stringify(r)),
              ].join("\n")}\n`,
            );
          }
        } finally {
          await test?.drop();
        }
      });
      body(ctx);
    });
  });
}

export type TestDatabase = {
  config: Pick<
    Config,
    "engine" | "databaseUrl" | "authDatabaseUrl" | "migrateDatabaseUrl"
  >;
  drop(): Promise<void>;
};

/**
 * A new, empty database `aios_test_<uuid>` on the server at `superUrl` (a
 * superuser URL), with the shared test roles and an `auth` schema, ready to
 * migrate. `drop()` removes the database; the roles stay for the next one.
 */
export async function createTestDatabase(
  superUrl: string,
): Promise<TestDatabase> {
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
  const drop = async () => {
    await asSuperuser(superUrl, [
      `drop database if exists "${database}" with (force)`,
    ]);
  };
  await createDatabase(superUrl, database);
  try {
    await asSuperuser(urlAs(), ["create schema auth authorization aios_auth"]);
  } catch (e) {
    await drop();
    throw e;
  }
  return {
    config: {
      engine: "postgres",
      databaseUrl: urlAs("aios_app"),
      authDatabaseUrl: urlAs("aios_auth"),
      migrateDatabaseUrl: urlAs("aios_owner"),
    },
    drop,
  };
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

/** Runs `statements` in order and returns the last one's rows. */
async function asSuperuser(
  url: string,
  statements: string[],
): Promise<unknown[]> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  await client.connect();
  try {
    let rows: unknown[] = [];
    for (const s of statements) ({ rows } = await client.query(s));
    return rows;
  } finally {
    await client.end();
  }
}

/**
 * The parts of Better Auth's tables that later SQL reads. Core suites pass it
 * as `authMigrations`, and migrate runs it as aios_auth.
 */
export async function stubAuthTables(): Promise<string[]> {
  return [
    `create table if not exists auth."user" (id text primary key, email text, role text, banned boolean, "createdAt" timestamptz default now())`,
    `create table if not exists auth.member (id text primary key, "organizationId" text, "userId" text, role text)`,
    `create table if not exists auth.team (id text primary key, "organizationId" text, name text)`,
    `create table if not exists auth."teamMember" (id text primary key, "teamId" text, "userId" text)`,
  ];
}

/** Runs `query` as the owner of the auth tables: aios_auth on PostgreSQL, the superuser on PGlite. */
export function asAuthOwner<T>(db: Db, query: RawBuilder<T>) {
  // Not destroyed: the dialect's pool or instance belongs to `db`.
  return query.execute(new Kysely<unknown>({ dialect: db.authDialect }));
}

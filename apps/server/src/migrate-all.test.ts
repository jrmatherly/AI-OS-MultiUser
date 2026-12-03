import { randomUUID } from "node:crypto";
import {
  type Db,
  latestMigration,
  loadMigrationConfig,
  openDatabase,
  sql,
} from "@aios/core";
import { asRawApp, createTestDatabase, testEnv } from "@aios/core/testing";
import { describe, expect, it } from "vitest";
import { authStatements, migrateAll } from "./migrate-all.js";

const create = 'create table "auth"."user" ("id" text not null primary key)';
const index = 'create index "user_idx" on "auth"."user" ("id")';

it("drops the leading create schema and keeps the rest", () => {
  expect(
    authStatements(
      `create schema if not exists "auth";\n\n${create};\n\n${index};`,
    ),
  ).toEqual([create, index]);
});

it("has nothing to run when Better Auth has nothing to do", () => {
  expect(authStatements(";")).toEqual([]);
});

it("refuses any other create schema", () => {
  expect(() => authStatements(`${create};\n\ncreate schema "other";`)).toThrow(
    /Unexpected/,
  );
});

it("refuses a statement outside schema auth", () => {
  expect(() =>
    authStatements('create table "public"."x" ("id" text);'),
  ).toThrow(/Unexpected/);
});

const noPepper = {
  PUBLIC_URL: "http://localhost:8787",
  BETTER_AUTH_SECRETS: "1:test-only-secret-not-for-deployment-0123456789",
};

async function recorded(db: Db): Promise<string[]> {
  const r = await asRawApp(
    db,
    sql<{ name: string }>`select name from public.aios_migrations`,
  );
  return r.rows.map((row) => row.name);
}

// A whole migration, which other suites run in a hook with the hook's 60 seconds.
// Beside them it passed the default 5 on some runs and not on others.
const MIGRATION_MS = 60_000;

describe("a migration runs from a configuration with no pepper", () => {
  it(
    "pglite",
    async () => {
      const config = loadMigrationConfig({
        ...noPepper,
        PGLITE_DIR: `memory://${randomUUID()}`,
      });
      // Opened first: an in-memory folder is freed when its last user closes.
      const db = await openDatabase(config);
      try {
        await migrateAll(config);
        expect(await recorded(db)).toContain(latestMigration);
      } finally {
        await db.close();
      }
    },
    MIGRATION_MS,
  );

  const superUrl = testEnv("TEST_PG_URL");
  it.skipIf(!superUrl)(
    "postgres",
    async () => {
      const test = await createTestDatabase(superUrl ?? "");
      try {
        const { databaseUrl, authDatabaseUrl, migrateDatabaseUrl } =
          test.config;
        const config = loadMigrationConfig({
          ...noPepper,
          DATABASE_URL: databaseUrl,
          AUTH_DATABASE_URL: authDatabaseUrl,
          MIGRATE_DATABASE_URL: migrateDatabaseUrl,
        });
        await migrateAll(config);
        const db = await openDatabase(config);
        try {
          expect(await recorded(db)).toContain(latestMigration);
        } finally {
          await db.close();
        }
      } finally {
        await test.drop();
      }
    },
    MIGRATION_MS,
  );
});

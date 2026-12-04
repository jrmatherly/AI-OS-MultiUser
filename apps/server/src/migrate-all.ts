import { fileURLToPath } from "node:url";
import {
  type Db,
  loadMigrationConfig,
  type MigrationConfig,
  migrate,
} from "@aios/core";
import { getMigrations } from "better-auth/db/migration";
import { createAuth } from "./auth/auth.js";

const CREATE_AUTH_SCHEMA = 'create schema if not exists "auth"';
// What Better Auth 1.7.29 emits for schema auth. Anything else stops the
// migration, so an upgrade that changes the shape is read before it runs.
const EXPECTED =
  /^(create table "auth"\.|alter table "auth"\.|create (unique )?index "[^"]+" on "auth"\.)/;

/**
 * Better Auth's statements, minus the `create schema` it opens with.
 * PostgreSQL checks CREATE on the database before it sees that schema auth
 * exists, and aios_auth holds no such grant. A superuser makes the schema.
 */
export function authStatements(compiled: string): string[] {
  // compileMigrations joins statements with ";\n\n" and ends with ";".
  if (!compiled.endsWith(";")) throw new Error("Unexpected auth migration SQL");
  const body = compiled.slice(0, -1);
  const statements = body === "" ? [] : body.split(";\n\n");
  if (statements[0] === CREATE_AUTH_SCHEMA) statements.shift();
  for (const s of statements) {
    // compile() drops parameters, and a ";" means the split went wrong.
    if (!EXPECTED.test(s) || s.includes(";") || /\$\d/.test(s)) {
      throw new Error(`Unexpected auth migration statement: ${s.slice(0, 80)}`);
    }
  }
  return statements;
}

// One organization per deployment, and one member row per user in it. Run on
// every start after Better Auth's own, hence "if not exists".
const AUTH_INDEXES = [
  "create unique index if not exists organization_single on auth.organization ((true))",
  'create unique index if not exists member_org_user on auth.member ("organizationId", "userId")',
];

/** Better Auth's own migrations and our indexes, for `migrate` to run as aios_auth. */
export function authMigrationsFor(
  config: MigrationConfig,
): (db: Db) => Promise<string[]> {
  return async (db) => {
    const auth = createAuth({
      config,
      db,
      keyBus: { dropSession() {}, dropUser() {} },
      audit: async () => {},
      // Migrations run no assistant.
      onAccessChange: () => {},
    });
    // Leaves its Kysely open: the dialect's pool or instance belongs to `db`.
    const { compileMigrations } = await getMigrations(auth.options);
    return [...authStatements(await compileMigrations()), ...AUTH_INDEXES];
  };
}

export function migrateAll(config: MigrationConfig): Promise<void> {
  return migrate(config, { authMigrations: authMigrationsFor(config) });
}

// `node dist/migrate-all.js`: the deployment's one-shot migration.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // As process 1, node ignores an unhandled SIGTERM. Each migration is a transaction, so stopping is safe.
  process.once("SIGTERM", () => process.exit(143));
  await migrateAll(loadMigrationConfig());
}

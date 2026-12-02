// Identity plan (2026-12-02): do the statements Better Auth 1.7.29 compiles for the new plugins pass the
// server's check in apps/server/src/migrate-all.ts? First on an empty database, then on one that already
// holds the tables of today's plugins and some rows. Run: node p4-plan-migrations.mjs
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { organization, admin } from "better-auth/plugins";
import { sso } from "@better-auth/sso";
import { scim } from "@better-auth/scim";
import { passkey } from "@better-auth/passkey";

// Copied from migrate-all.ts.
const EXPECTED = /^(create table "auth"\.|alter table "auth"\.|create (unique )?index "[^"]+" on "auth"\.)/;
const pg = new PGlite();
const make = (plugins) => betterAuth({
  baseURL: "http://localhost:3000",
  secret: "x".repeat(16) + "proto-secret-not-real-0123456789",
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  emailAndPassword: { enabled: true, disableSignUp: true },
  logger: { level: "error", log: () => {} },
  plugins,
});
const today = [organization({ teams: { enabled: true } }), admin(), sso({ providersLimit: 0 })];
const planned = [
  organization({ teams: { enabled: true } }), admin(),
  sso({ providersLimit: 1, schema: { ssoProvider: { additionalFields: {
    label: { type: "string", required: false }, joinRule: { type: "string", required: false },
    defaultRole: { type: "string", required: false }, trusted: { type: "boolean", required: false },
  } } } }),
  scim({ connections: [{ id: "directory", credentials: [{ type: "bearer", id: "t1", token: "static-scim-token-0123456789abcdef" }] }] }),
  passkey(),
];
const check = async (label, auth) => {
  const { compileMigrations, runMigrations } = await getMigrations(auth.options);
  const sql = await compileMigrations();
  const statements = sql === ";" || sql === "" ? [] : sql.slice(0, -1).split(";\n\n").filter((s) => s !== 'create schema if not exists "auth"');
  const refused = statements.filter((s) => !EXPECTED.test(s) || s.includes(";") || /\$\d/.test(s));
  console.log(`\n## ${label}\n`, JSON.stringify({ statements: statements.length, refused: refused.map((s) => s.slice(0, 120)),
    tables: statements.filter((s) => s.startsWith("create table")).map((s) => /^create table "auth"\."([^"]+)"/.exec(s)[1]),
    altered: statements.filter((s) => s.startsWith("alter table")).map((s) => s.slice(0, 90)) }, null, 1));
  await runMigrations();
};
await check("empty database, every planned plugin", make(planned));
const n = async () => (await pg.query(`select count(*)::int n from information_schema.tables where table_schema='auth'`)).rows[0].n;
console.log("\n## tables in schema auth afterwards\n", await n());

// A database that already holds data, made by today's plugins.
await pg.exec('drop schema auth cascade');
await check("empty database, today's plugins", make(today));
const old = make(today);
await old.api.createUser({ body: { email: "admin@example.org", password: "deploy-time-password-123", name: "Admin", role: "admin" } });
await check("a database that holds a user, upgraded to the planned plugins", make(planned));
console.log("\n## the user is still there, and the new provider columns exist\n", JSON.stringify({
  users: (await pg.query(`select email from auth."user"`)).rows,
  ssoProviderColumns: (await pg.query(`select column_name from information_schema.columns where table_schema='auth' and table_name='ssoProvider' order by 1`)).rows.map((r) => r.column_name),
  tables: await n(),
}, null, 1));
console.log("\n## a second run compiles nothing\n", JSON.stringify(await (await getMigrations(make(planned).options)).compileMigrations()));
process.exit(0);

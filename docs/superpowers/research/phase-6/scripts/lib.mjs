// Shared by the phase 6 prototypes. Imports the repo's built core; writes nothing in the repo.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
// Run `pnpm --filter @aios/core build` first.
export const REPO = fileURLToPath(new URL("../../../../..", import.meta.url));
const core = `${REPO}/packages/core`;
export const { openDatabase, handlesOf } = await import(`${core}/dist/db/connect.js`);
export const { migrate } = await import(`${core}/dist/db/migrate.js`);
export const { sql, withUser, withSystem, withOwnerTx } = await import(`${core}/dist/db/tx.js`);
const pg = createRequire(`${core}/package.json`)("pg");
const DB = "aios_p6_proto";

// Never printed.
const superUrl = (db) => {
  const env = JSON.parse(execFileSync("docker", ["inspect", "aios-test-pg", "--format", "{{json .Config.Env}}"], { encoding: "utf8" }));
  const pw = env.find((e) => e.startsWith("POSTGRES_PASSWORD=")).slice(18);
  return `postgres://postgres:${encodeURIComponent(pw)}@127.0.0.1:54329/${db}`;
};
async function su(db, ...stmts) {
  const c = new pg.Client({ connectionString: superUrl(db) });
  await c.connect();
  try { for (const s of stmts) await c.query(s); } finally { await c.end(); }
}
const as = (r) => `postgres://${r}:${r.replace("_", "-")}-test@127.0.0.1:54329/${DB}`; // the repo harness's fixed test passwords
export const pgConfig = { engine: "postgres", databaseUrl: as("aios_app"), authDatabaseUrl: as("aios_auth"), migrateDatabaseUrl: as("aios_owner"), connectTimeoutMs: 10000 };
export const createPg = async () => {
  await su("postgres", `create database ${DB} owner aios_owner`); // fails if it exists: never touches a database it did not make
  await su(DB, "create schema auth authorization aios_auth");
};
export const dropPg = () => su("postgres", `drop database ${DB} with (force)`);

const stubAuth = async () => [
  `create table if not exists auth."user" (id text primary key, email text, role text, banned boolean, "createdAt" timestamptz default now())`,
  `create table if not exists auth.member (id text primary key, "organizationId" text, "userId" text, role text)`,
  `create table if not exists auth.team (id text primary key, "organizationId" text, name text)`,
  `create table if not exists auth."teamMember" (id text primary key, "teamId" text, "userId" text)`,
];

export const DDL = [
  // Null when the zone is unknown or no day is chosen: the schedule pauses and cannot block other people's claims.
  `create function app.next_due(p_at time, p_days int[], p_zone text, p_after timestamptz) returns timestamptz
   language plpgsql stable set search_path = '' as $$ begin
     return (select min((d + p_at) at time zone p_zone)
       from (select (p_after at time zone p_zone)::date + g as d from generate_series(0, 8) g) x
       where extract(isodow from d)::int = any (p_days) and (d + p_at) at time zone p_zone > p_after);
   exception when invalid_parameter_value then return null;
   end $$`,
  `create table app.schedules (
     id uuid primary key default gen_random_uuid(), user_id text not null, prompt text not null,
     at_time time not null, days int[] not null, zone text not null, next_due_at timestamptz)`,
  `create index schedules_due on app.schedules (next_due_at)`,
  `create table app.schedule_runs (
     id uuid primary key default gen_random_uuid(),
     schedule_id uuid not null references app.schedules on delete cascade, user_id text not null,
     due_at timestamptz not null, claimed_at timestamptz not null, boot uuid not null,
     started_at timestamptz, ended_at timestamptz, outcome text,
     unique (schedule_id, due_at))`,
  ...["schedules", "schedule_runs"].flatMap((t) => [
    `alter table app.${t} enable row level security`, `alter table app.${t} force row level security`,
    `create policy ${t}_own on app.${t} using (user_id = (select app.current_user_id())) with check (user_id = (select app.current_user_id()))`]),
  `grant select, insert, delete on app.schedules to aios_app`,
  `grant select, update (started_at, ended_at, outcome) on app.schedule_runs to aios_app`,
  `create function app.claim_due(p_now timestamptz, p_boot uuid, p_limit int)
   returns table (run_id uuid, schedule_id uuid, user_id text)
   language sql volatile security definer set search_path = '' as $$
     with due as (
       select s.id, s.next_due_at from app.schedules s where s.next_due_at <= p_now
       order by s.next_due_at limit p_limit for update skip locked),
     moved as (
       update app.schedules s set next_due_at = app.next_due(s.at_time, s.days, s.zone, p_now)
       from due where s.id = due.id returning s.id, s.user_id, due.next_due_at)
     insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot)
     select m.id, m.user_id, m.next_due_at, p_now, p_boot from moved m
     returning id, schedule_id, user_id $$`,
  `create function app.interrupt_runs(p_now timestamptz, p_boot uuid) returns int
   language plpgsql security definer set search_path = '' as $$ declare n int; begin
     update app.schedule_runs set ended_at = p_now, outcome = 'interrupted' where ended_at is null and boot <> p_boot;
     get diagnostics n = row_count; return n; end $$`,
  ...["next_due(time, int[], text, timestamptz)", "claim_due(timestamptz, uuid, int)", "interrupt_runs(timestamptz, uuid)"].flatMap((f) => [
    `revoke execute on function app.${f} from public`, `grant execute on function app.${f} to aios_app`]),
];
/** The repo's real 13 migrations, then the prototype's DDL as aios_owner. `db` is open already on PGlite. */
export async function setUp(config) {
  let db;
  if (config.engine === "pglite") db = await openDatabase(config);
  await migrate(config, { authMigrations: stubAuth, until: "0013_budgets" });
  db ??= await openDatabase(config);
  await withOwnerTx(db, async (trx) => { for (const s of DDL) await sql.raw(s).execute(trx); });
  return db;
}
export const claim = (db, now, boot, limit) =>
  withSystem(db, async (trx) => (await sql`select * from app.claim_due(${now}, ${boot}, ${limit})`.execute(trx)).rows);
let failed = 0;
export const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++, (process.exitCode = 1);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

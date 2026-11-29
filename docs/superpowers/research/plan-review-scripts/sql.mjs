// Checks 1, 2, 4, 5, 6, 7: roles, RLS, policy functions, FOR UPDATE, FTS, audit, security definer on PGlite.
import { PGlite } from "@electric-sql/pglite";
const pg = new PGlite();
const q = async (label, sql, params) => {
  try { const r = await pg.query(sql, params); console.log(`OK   ${label}:`, JSON.stringify(r.rows)); return r; }
  catch (e) { console.log(`ERR  ${label}: ${e.message}`); }
};
const ex = async (label, sql) => { try { await pg.exec(sql); console.log(`OK   ${label}`); } catch (e) { console.log(`ERR  ${label}: ${e.message}`); } };

await q("whoami", "select current_user, session_user, (select rolsuper from pg_roles where rolname=current_user) su");
await ex("create roles", `create role aios_owner nologin; create role aios_auth nologin; create role aios_app nologin;`);
await ex("schemas", `create schema auth authorization aios_owner; create schema app authorization aios_owner;`);
await ex("grants", `grant usage on schema app to aios_app; grant usage on schema auth to aios_app; grant all on schema auth to aios_auth;`);
await ex("alter default privileges", `alter default privileges for role aios_owner in schema app revoke all on tables from public;`);
// stand-in Better Auth tables (real names checked later)
await ex("auth stubs", `set role aios_owner;
  create table auth.member (id text primary key, "userId" text, "organizationId" text, role text);
  create table auth."teamMember" (id text primary key, "teamId" text, "userId" text);
  grant select on auth.member, auth."teamMember" to aios_app; reset role;`);
await ex("app functions+table", `set role aios_owner;
  create function app.current_user_id() returns text language sql stable as $$ select nullif(current_setting('app.user_id', true), '') $$;
  create function app.is_member() returns boolean language sql stable security invoker as $$ select app.current_user_id() is not null and exists (select 1 from auth.member m where m."userId" = app.current_user_id()) $$;
  create function app.in_team(t text) returns boolean language sql stable security invoker as $$ select app.current_user_id() is not null and exists (select 1 from auth."teamMember" tm where tm."userId" = app.current_user_id() and tm."teamId" = t) $$;
  create table app.notes (id serial primary key, scope text, team_id text, owner_id text);
  alter table app.notes enable row level security; alter table app.notes force row level security;
  create policy sel on app.notes for select using ((scope='org' and app.is_member()) or (scope='team' and app.in_team(team_id)) or (scope='personal' and owner_id = app.current_user_id()));
  create policy ins on app.notes for insert with check (scope='personal' and owner_id = app.current_user_id());
  grant select, insert on app.notes to aios_app; grant usage on sequence app.notes_id_seq to aios_app;
  reset role;
  insert into app.notes(scope, team_id, owner_id) values ('org',null,null),('team','t1',null),('team','t2',null),('personal',null,'u1'),('personal',null,'u2');
  insert into auth.member values ('m1','u1','o1','member'),('m2','u2','o1','editor,admin');
  insert into auth."teamMember" values ('tm1','t1','u1');
  reset role;`);
await ex("owner (non-super) insert under FORCE RLS", "set role aios_owner; insert into app.notes(scope) values ('org'); reset role;");
await q("default ACL rows", "select defaclrole::regrole, defaclnamespace::regnamespace, defaclacl from pg_default_acl");

console.log("\n-- check 1/2: SET LOCAL ROLE + set_config in a transaction");
await pg.transaction(async (tx) => {
  await tx.query("set local role aios_app");
  await tx.query("select set_config('app.user_id', 'u1', true)");
  console.log("inside u1:", JSON.stringify((await tx.query("select current_user, app.current_user_id() uid, (select json_agg(n order by id) from app.notes n) rows")).rows));
  try { await tx.query("insert into app.notes(scope, owner_id) values ('org', null)"); } catch (e) { console.log("violating insert:", e.message); }
}).catch(e => console.log("tx aborted (expected after error):", e.message));
await pg.transaction(async (tx) => {
  await tx.query("set local role aios_app");
  await tx.query("select set_config('app.user_id', '', true)");
  console.log("empty setting:", JSON.stringify((await tx.query("select current_user, count(*)::int n from app.notes")).rows));
});
await q("after commit", "select current_user, current_setting('app.user_id', true) setting");
await q("as superuser, outside role (RLS bypass)", "select count(*)::int n from app.notes");

console.log("\n-- check 4: SELECT ... FOR UPDATE from two concurrent callers on one PGlite");
await ex("bootstrap_state", "create table app.bs(id int primary key, completed_at timestamptz); insert into app.bs values (1, null);");
const order = [];
const complete = (name) => pg.transaction(async (tx) => {
  order.push(name + ":begin");
  const r = await tx.query("select completed_at from app.bs where id=1 for update");
  order.push(name + ":locked completed=" + r.rows[0].completed_at);
  await new Promise(r => setTimeout(r, 50));
  if (r.rows[0].completed_at) throw new Error(name + " DONE");
  await tx.query("update app.bs set completed_at = now() where id=1");
  order.push(name + ":commit");
});
const res = await Promise.allSettled([complete("A"), complete("B")]);
console.log("order:", order.join(" | "));
console.log("results:", res.map(r => r.status + (r.reason ? " " + r.reason.message : "")).join(", "));

console.log("\n-- check 5: full-text search");
await ex("fts table", `create table app.fts(id serial primary key, title text, body text, search tsvector);
  create index fts_gin on app.fts using gin(search);
  insert into app.fts(title, body) values ('Onboarding', 'Welcome to the company. Read the onboarding guide first.'), ('Other', 'nothing here');
  update app.fts set search = to_tsvector('simple', title || ' ' || body);`);
await q("websearch + ts_headline", `select id, ts_headline('simple', body, websearch_to_tsquery('simple', $1)) snip from app.fts where search @@ websearch_to_tsquery('simple', $1)`, ["onboarding guide"]);
await q("empty query", `select websearch_to_tsquery('simple', ' ')::text q, count(*)::int from app.fts where search @@ websearch_to_tsquery('simple', ' ') group by 1`);
await q("one-char query", `select websearch_to_tsquery('simple', 'a')::text q`);
await q("ts_headline under RLS-ish role access", `select ts_headline('simple', 'x <b>y</b>', to_tsquery('simple','y'))`);

console.log("\n-- check 6: audit log");
await ex("audit", `set role aios_owner;
  create table app.audit_log(seq bigserial primary key, type text);
  alter table app.audit_log enable row level security; alter table app.audit_log force row level security;
  create policy a_sel on app.audit_log for select using (true); create policy a_ins on app.audit_log for insert with check (true);
  grant select, insert on app.audit_log to aios_app; grant usage on sequence app.audit_log_seq_seq to aios_app;
  revoke update, delete on app.audit_log from aios_app; reset role;`);
for (const stmt of ["select pg_advisory_xact_lock(42)", "insert into app.audit_log(type) values ('x')", "update app.audit_log set type='y'", "delete from app.audit_log"]) {
  await pg.transaction(async (tx) => { await tx.query("set local role aios_app"); await tx.query(stmt); console.log("OK  ", stmt); })
    .catch(e => console.log("ERR ", stmt, "->", e.message));
}
await q("audit rows", "select * from app.audit_log");
// advisory lock contention on one connection: two transactions
const al = [];
await Promise.all([1, 2].map(i => pg.transaction(async tx => { await tx.query("select pg_advisory_xact_lock(7)"); al.push("got" + i); await new Promise(r => setTimeout(r, 30)); al.push("rel" + i); })));
console.log("advisory lock order:", al.join(","));

console.log("\n-- check 7: security definer purge");
await ex("purge fn (no search_path)", `set role aios_owner;
  create function app.purge_personal(target text) returns int language plpgsql security definer as $$
  declare n int; begin
    if app.current_user_id() is null then raise exception 'no user'; end if;
    if exists (select 1 from auth.member where "userId" = target) then raise exception 'still a member'; end if;
    delete from app.notes where owner_id = target and scope='personal'; get diagnostics n = row_count;
    return n; end $$;
  revoke all on function app.purge_personal(text) from public; grant execute on function app.purge_personal(text) to aios_app;
  reset role;`);
await ex("remove u2 membership", "delete from auth.member where \"userId\"='u2'");
await pg.transaction(async (tx) => {
  await tx.query("set local role aios_app"); await tx.query("select set_config('app.user_id','u1',true)");
  console.log("caller sees u2 rows:", (await tx.query("select count(*)::int n from app.notes where owner_id='u2'")).rows[0].n);
  const r = await tx.query("select app.purge_personal('u2') deleted, current_user");
  console.log("purge result:", JSON.stringify(r.rows));
  console.log("inside definer, setting visible? probe:", JSON.stringify((await tx.query("select current_setting('app.user_id', true) s")).rows));
}).catch(e => console.log("purge ERR:", e.message));
await q("u2 rows left (superuser)", "select count(*)::int n from app.notes where owner_id='u2'");
await ex("definer setting probe fn", `set role aios_owner; create function app.probe() returns text language sql security definer as $$ select current_user || ':' || coalesce(app.current_user_id(),'NULL') $$; grant execute on function app.probe() to aios_app; reset role;`);
await pg.transaction(async (tx) => { await tx.query("set local role aios_app"); await tx.query("select set_config('app.user_id','u1',true)"); console.log("probe:", JSON.stringify((await tx.query("select app.probe() p")).rows)); });
// search_path hijack: aios_app creates a shadow function in a schema it controls? needs CREATE on some schema in path
await q("does aios_app have CREATE on public?", "select has_schema_privilege('aios_app','public','CREATE') c");
await q("server version", "select version()");

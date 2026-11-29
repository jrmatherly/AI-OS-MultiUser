// Order and owner checks: SQL function before auth.member exists; owner writes under FORCE RLS; owner UPDATE with no UPDATE policy.
import { PGlite } from "@electric-sql/pglite";
const pg = new PGlite();
const ex = async (l, s) => { try { const r = await pg.exec(s); console.log("OK  ", l, JSON.stringify(r.at(-1)?.rows ?? [])); } catch (e) { console.log("ERR ", l, "->", e.message); } };
await ex("schemas+roles", "create role aios_owner; create role aios_app; create schema auth; create schema app authorization aios_owner; grant create on schema auth to aios_owner;");
await ex("LANGUAGE sql function referencing auth.member before it exists", `create function app.is_member() returns boolean language sql stable as $$ select exists (select 1 from auth.member) $$;`);
await ex("same with check_function_bodies=off", `set check_function_bodies = off; create function app.is_member() returns boolean language sql stable as $$ select exists (select 1 from auth.member) $$; reset check_function_bodies;`);
await ex("grant select on auth.member before it exists", `grant select on auth.member to aios_app;`);
await ex("audit table as owner", `set role aios_owner; create table app.audit_log(seq bigserial primary key, data text);
  alter table app.audit_log enable row level security; alter table app.audit_log force row level security;
  create policy s on app.audit_log for select using (true); create policy i on app.audit_log for insert with check (true); reset role;
  insert into app.audit_log(data) values ('a'),('b');`);
await ex("owner UPDATE (tamper) with no update policy", `set role aios_owner; with u as (update app.audit_log set data='x' where seq=2 returning 1) select count(*)::int as updated from u;`);
await ex("reset", "reset role");
await ex("superuser UPDATE", `with u as (update app.audit_log set data='x' where seq=2 returning 1) select count(*)::int as updated from u;`);
await ex("owner with a permissive 'to aios_owner' policy", `create policy owner_all on app.audit_log for all to aios_owner using (true) with check (true); set role aios_owner; with u as (update app.audit_log set data='y' where seq=1 returning 1) select count(*)::int as updated from u;`);
await ex("reset", "reset role");
await ex("can a non-superuser be given BYPASSRLS? (as superuser)", "alter role aios_owner bypassrls; select rolbypassrls from pg_roles where rolname='aios_owner'");

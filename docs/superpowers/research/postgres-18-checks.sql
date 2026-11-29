-- Run against a throwaway PostgreSQL 18 container as the superuser:
--   docker run -d --name pg18-check -e POSTGRES_PASSWORD=x postgres:18
--   docker exec -i pg18-check psql -U postgres -X -q -A -t < postgres-18-checks.sql
-- Lines that print ERROR are expected where the comment above them says so.
-- Passwords here are throwaway test values.

\set ON_ERROR_STOP off
\echo == version
select version();
create role aios_owner login password 'o' bypassrls;
create role aios_owner_nobypass login password 'o';
create role aios_auth login password 'a';
create role aios_app login password 'p';
create schema app authorization aios_owner;
create schema auth authorization aios_auth;
grant usage on schema app, auth to aios_app; grant usage on schema auth to aios_owner;
set role aios_auth;
create table auth.member(id text primary key, "organizationId" text, "userId" text, role text);
create table auth."teamMember"(id text primary key, "teamId" text, "userId" text);
insert into auth.member values ('m1','o','alice','editor,admin'),('m2','o','bob','member'),('m3','o','adm','admin');
insert into auth."teamMember" values ('tm1','t1','alice'),('tm2','t2','bob');
grant select on auth.member, auth."teamMember" to aios_app, aios_owner;
reset role;
set role aios_owner;
create function app.current_user_id() returns text language sql stable security invoker as $$ select nullif(current_setting('app.user_id', true), '') $$;
create function app.org_roles() returns text[] language sql stable security invoker as $$ select coalesce((select string_to_array(role, ',') from auth.member where "userId" = app.current_user_id()), '{}') $$;
create function app.is_member() returns boolean language sql stable security invoker as $$ select exists(select 1 from auth.member where "userId" = app.current_user_id()) $$;
create function app.in_team(t text) returns boolean language sql stable security invoker as $$ select app.is_member() and exists(select 1 from auth."teamMember" where "teamId" = t and "userId" = app.current_user_id()) $$;
create table app.notes(id text primary key, scope text, team_id text, owner_id text, path text, deleted_at timestamptz, search tsvector);
create unique index on app.notes(scope, team_id, path) nulls not distinct where scope <> 'personal' and deleted_at is null;
create index on app.notes using gin(search);
alter table app.notes enable row level security; alter table app.notes force row level security;
create policy sel on app.notes for select to aios_app using ((scope='org' and app.is_member()) or (scope='team' and app.in_team(team_id)) or (scope='personal' and owner_id = app.current_user_id()));
create policy ins on app.notes for insert to aios_app with check ((scope='org' and app.org_roles() && array['owner','admin','editor']) or (scope='team' and app.in_team(team_id)) or (scope='personal' and owner_id = app.current_user_id()));
grant select, insert, update, delete on app.notes to aios_app;
\echo == owner with BYPASSRLS inserts fixtures under FORCE RLS
insert into app.notes values ('n1','org',null,null,'a.md',null,to_tsvector('simple','onboarding guide')),('n2','team','t1',null,'b.md',null,null),('n3','team','t2',null,'c.md',null,null),('n4','personal',null,'alice',null,null,null),('n5','personal',null,'bob',null,null,null);
select count(*) as owner_sees from app.notes;
\echo == second org note with same path must violate unique (nulls not distinct)
insert into app.notes values ('n6','org',null,null,'a.md',null,null);
reset role;
\echo == owner WITHOUT bypass cannot insert
grant usage on schema app to aios_owner_nobypass; grant insert, select on app.notes to aios_owner_nobypass;
set role aios_owner_nobypass; insert into app.notes values ('x','org',null,null,'z.md',null,null); select count(*) as nobypass_sees from app.notes; reset role;
\echo == as aios_app: alice sees 3, bob 3? (org + t2 + own), unset sees 0
begin; set local role aios_app; select set_config('app.user_id','alice',true); select current_user, count(*) from app.notes group by 1; commit;
begin; set local role aios_app; select set_config('app.user_id','bob',true); select array_agg(id order by id) from app.notes; commit;
begin; set local role aios_app; select set_config('app.user_id','',true); select count(*) as empty_sees from app.notes; commit;
set role aios_app; select count(*) as raw_no_setting_sees from app.notes; reset role;
\echo == bob (member) cannot insert org note; alice (editor,admin) can
begin; set local role aios_app; select set_config('app.user_id','bob',true); insert into app.notes values ('b1','org',null,null,'bob.md',null,null); rollback;
begin; set local role aios_app; select set_config('app.user_id','alice',true); insert into app.notes values ('a1','org',null,null,'alice.md',null,null); rollback;
\echo == aios_app cannot write auth.member
begin; set local role aios_app; insert into auth.member values ('zz','o','mallory','owner'); rollback;
\echo == search
select id, ts_headline('simple','onboarding guide', websearch_to_tsquery('simple','onboarding'), 'StartSel=' || chr(2) || ',StopSel=' || chr(3)) like '%'||chr(2)||'%' as marked from app.notes where search @@ websearch_to_tsquery('simple','onboarding');
\echo == security definer purge owned by BYPASSRLS owner
set role aios_owner;
create function app.purge_personal(target text) returns int language plpgsql security definer set search_path = pg_catalog, app as $$
declare n int; begin
  if not (app.org_roles() && array['owner','admin']) then raise exception 'forbidden'; end if;
  if exists(select 1 from auth.member where "userId" = target) then raise exception 'still a member'; end if;
  delete from app.notes where scope='personal' and owner_id = target; get diagnostics n = row_count; return n; end $$;
revoke all on function app.purge_personal(text) from public; grant execute on function app.purge_personal(text) to aios_app;
reset role;
delete from auth.member where "userId"='bob';
begin; set local role aios_app; select set_config('app.user_id','adm',true); select app.purge_personal('bob') as purged; commit;
select count(*) as bob_left from app.notes where owner_id='bob';
begin; set local role aios_app; select set_config('app.user_id','alice',true); select app.purge_personal('alice'); rollback;
begin; set local role aios_app; select set_config('app.user_id','mallory',true); select app.purge_personal('bob'); rollback;
\echo == audit: insert-only, advisory lock
set role aios_owner; create table app.audit_log(seq bigserial primary key, type text); alter table app.audit_log enable row level security; alter table app.audit_log force row level security; create policy i on app.audit_log for insert to aios_app with check (true); create policy s on app.audit_log for select to aios_app using (true); grant insert, select on app.audit_log to aios_app; grant usage on sequence app.audit_log_seq_seq to aios_app; reset role;
begin; set local role aios_app; select pg_advisory_xact_lock(42); insert into app.audit_log(type) values ('x'); commit;
begin; set local role aios_app; update app.audit_log set type='y'; rollback;
begin; set local role aios_app; delete from app.audit_log; rollback;

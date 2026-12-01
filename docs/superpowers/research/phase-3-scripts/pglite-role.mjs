import { PGlite } from "@electric-sql/pglite";
const db = new PGlite("memory://");
const one = async (q) => (await db.query(q)).rows;
await db.exec(`
  create role aios_auth nologin; create role aios_app nologin;
  create role aios_embedded nologin nosuperuser nobypassrls in role aios_app, aios_auth;
  create schema app; create schema auth;
  grant usage on schema app to aios_app; grant usage on schema auth to aios_auth;
  create table app.notes (owner text, body text);
  alter table app.notes enable row level security; alter table app.notes force row level security;
  create policy p on app.notes for all to aios_app using (owner = current_setting('app.user_id', true));
  grant select, insert on app.notes to aios_app;
  create table auth.session (id text); grant select, insert on auth.session to aios_auth;
  insert into app.notes values ('alice', 'secret'); insert into auth.session values ('s1');
`);
const out = {};
out.bareAsSuperuser = (await one("select count(*)::int n from app.notes"))[0].n;
await db.exec("set role aios_embedded");
out.bareAfterSessionRole = (await one("select count(*)::int n from app.notes"))[0].n;
out.authStillReadable = (await one("select count(*)::int n from auth.session"))[0].n;
await db.exec("begin; set local role aios_app; select set_config('app.user_id','alice',true);");
out.inTxAsAlice = (await one("select count(*)::int n from app.notes"))[0].n;
out.inTxUser = (await one("select current_user u"))[0].u;
try { await db.query("select count(*) from auth.session"); out.appRoleReadsAuth = true; } catch (e) { out.appRoleReadsAuth = e.message; }
await db.exec("rollback");
out.afterTxUser = (await one("select current_user u"))[0].u;
try { await db.exec("create table app.x (a int)"); out.ddlAfter = "allowed"; } catch (e) { out.ddlAfter = e.message; }
await db.exec("reset role");
out.afterResetRole = (await one("select current_user u"))[0].u;
console.log(JSON.stringify(out, null, 1));

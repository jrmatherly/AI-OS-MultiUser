import { sql, type Transaction } from "kysely";

export async function up(trx: Transaction<unknown>): Promise<void> {
  // On PostgreSQL a superuser made the roles and schema auth before migrations
  // ran, since aios_owner may not create a schema owned by aios_auth. On PGlite
  // the one connection is a superuser, so this block makes them.
  await sql`
    do $$ begin
      if not exists (select from pg_roles where rolname = 'aios_owner') then
        create role aios_owner nologin bypassrls;
      end if;
      if not exists (select from pg_roles where rolname = 'aios_auth') then
        create role aios_auth nologin;
      end if;
      if not exists (select from pg_roles where rolname = 'aios_app') then
        create role aios_app nologin;
      end if;
      if not exists (select from pg_namespace where nspname = 'auth') then
        create schema auth authorization aios_auth;
      end if;
    end $$`.execute(trx);
  // A temp table outlives the transaction on a pooled connection, so it would
  // carry data between users with no row-level security. The database owner
  // (aios_owner on PostgreSQL, the superuser on PGlite) may revoke it.
  await sql`
    do $$ begin
      execute format('revoke temporary on database %I from public', current_database());
    end $$`.execute(trx);
  await sql`create schema if not exists app authorization aios_owner`.execute(
    trx,
  );
  // So everything in schema app is owned by aios_owner on both engines.
  await sql`set local role aios_owner`.execute(trx);
  await sql`grant usage on schema app to aios_app`.execute(trx);
  await sql`
    create or replace function app.current_user_id() returns text
    language sql stable security invoker
    as $$ select nullif(current_setting('app.user_id', true), '') $$`.execute(
    trx,
  );
}

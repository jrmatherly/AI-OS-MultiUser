import { sql, type Transaction } from "kysely";

// Runs as aios_owner. One row per person: the notice they were last told.
const statements = [
  sql`
    create table app.assistant_notices (
      user_id text primary key,
      version text not null,
      host text not null,
      operator text not null,
      told_at timestamptz not null default now()
    )`,
  sql`alter table app.assistant_notices enable row level security`,
  sql`alter table app.assistant_notices force row level security`,
  sql`
    create policy assistant_notices_read on app.assistant_notices for select
    using (user_id = (select app.current_user_id()))`,
  sql`
    create policy assistant_notices_insert on app.assistant_notices for insert
    with check (user_id = (select app.current_user_id()))`,
  sql`
    create policy assistant_notices_update on app.assistant_notices for update
    using (user_id = (select app.current_user_id()))
    with check (user_id = (select app.current_user_id()))`,
  sql`grant select, insert, update on app.assistant_notices to aios_app`,
  sql`
    create or replace function app.purge_personal(target_user_id text) returns int
    language plpgsql security definer set search_path = ''
    as $$ declare
      purged int;
    begin
      if app.current_user_id() is null
        or not (app.org_roles() && array['owner', 'admin']) then
        raise exception 'Only an owner or admin may purge' using errcode = 'AIO01';
      end if;
      if exists (select 1 from auth.member m where m."userId" = target_user_id) then
        raise exception 'The user is still a member' using errcode = 'AIO02';
      end if;
      perform pg_advisory_xact_lock(7301016, hashtext(target_user_id));
      delete from app.notes n where n.scope = 'personal' and n.owner_id = target_user_id;
      get diagnostics purged = row_count;
      delete from app.user_keys k where k.user_id = target_user_id;
      delete from app.vault_keys k where k.user_id = target_user_id;
      delete from app.assistant_notices a where a.user_id = target_user_id;
      return purged;
    end $$`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

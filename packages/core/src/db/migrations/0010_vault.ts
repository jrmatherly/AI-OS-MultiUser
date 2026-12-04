import { sql, type Transaction } from "kysely";

// Runs as aios_owner. A vault note's ciphertext opens under no server key, so a
// note never moves into or out of the vault. Standard and automation may swap.
const statements = [
  sql`
    create or replace function app.notes_keep_scope() returns trigger
    language plpgsql security invoker set search_path = ''
    as $$ begin
      if new.scope is distinct from old.scope
        or new.team_id is distinct from old.team_id
        or new.owner_id is distinct from old.owner_id then
        raise exception 'A note''s scope, team and owner cannot change';
      end if;
      if new.tier is distinct from old.tier
        and 'vault' in (old.tier, new.tier) then
        raise exception 'A note''s tier cannot change into or out of vault';
      end if;
      if old.deleted_at is not null and new.deleted_at is null then
        raise exception 'A deleted note cannot be restored';
      end if;
      return new;
    end $$`,
  // One row per person: the check value a device tells the right vault key by.
  sql`
    create table app.vault_keys (
      user_id text primary key,
      check_value bytea not null check (octet_length(check_value) = 32),
      created_at timestamptz not null default now()
    )`,
  sql`alter table app.vault_keys enable row level security`,
  sql`alter table app.vault_keys force row level security`,
  sql`
    create policy vault_keys_read on app.vault_keys for select
    using (user_id = (select app.current_user_id()))`,
  sql`
    create policy vault_keys_insert on app.vault_keys for insert
    with check (user_id = (select app.current_user_id()))`,
  sql`grant select, insert on app.vault_keys to aios_app`,
  sql`
    create function app.vault_note_needs_key() returns trigger
    language plpgsql security invoker set search_path = ''
    as $$ begin
      if new.tier = 'vault' and not exists (
        select 1 from app.vault_keys k where k.user_id = new.owner_id) then
        raise exception 'A vault note needs its owner''s vault';
      end if;
      return new;
    end $$`,
  sql`
    create trigger notes_vault_key before insert on app.notes
    for each row execute function app.vault_note_needs_key()`,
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
      return purged;
    end $$`,
  // aios_app holds no DELETE, so this is the only way a member's vault goes.
  // The lock is lockPersonalSpace's, as in purge_personal.
  sql`
    create function app.vault_delete() returns int
    language plpgsql security definer set search_path = ''
    as $$ declare
      me text := app.current_user_id();
      live int;
    begin
      if me is null then
        raise exception 'No user is set';
      end if;
      perform pg_advisory_xact_lock(7301016, hashtext(me));
      select count(*) into live from app.notes n
      where n.scope = 'personal' and n.owner_id = me and n.tier = 'vault'
        and n.deleted_at is null;
      delete from app.notes n
      where n.scope = 'personal' and n.owner_id = me and n.tier = 'vault';
      delete from app.vault_keys k where k.user_id = me;
      return live;
    end $$`,
  sql`revoke execute on function app.vault_delete() from public`,
  sql`grant execute on function app.vault_delete() to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

import { sql, type Transaction } from "kysely";

// Runs as aios_owner, whose BYPASSRLS lets this delete rows the caller cannot
// see. aios_app holds no DELETE, so this is the only way a personal note or a
// key row goes. The errcodes are what the route maps: AIO01 not allowed, AIO02
// still a member. The lock is lockPersonalSpace's (PERSONAL_LOCK in
// keys/user-keys.ts), so a purge waits for any write, unlock or key change of
// that space and no caller can skip it.
const statements = [
  sql`
    create function app.purge_personal(target_user_id text) returns int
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
      -- Revisions and recovery codes go with their rows by cascade.
      delete from app.notes n where n.scope = 'personal' and n.owner_id = target_user_id;
      get diagnostics purged = row_count;
      delete from app.user_keys k where k.user_id = target_user_id;
      return purged;
    end $$`,
  sql`revoke execute on function app.purge_personal(text) from public`,
  sql`grant execute on function app.purge_personal(text) to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

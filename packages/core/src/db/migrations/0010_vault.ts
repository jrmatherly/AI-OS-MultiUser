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
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

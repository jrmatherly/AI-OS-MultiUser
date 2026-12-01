import { sql, type Transaction } from "kysely";

// Runs as aios_owner. The OAuth client a connector write came from, null for
// the web UI. Held fixed with the rest of a revision's identity.
const statements = [
  sql`alter table app.note_revisions add column via_client text`,
  sql`
    create or replace function app.revisions_keep_identity() returns trigger
    language plpgsql security invoker set search_path = ''
    as $$ begin
      if new.note_id is distinct from old.note_id
        or new.revision is distinct from old.revision
        or new.author_id is distinct from old.author_id
        or new.created_at is distinct from old.created_at
        or new.body is distinct from old.body
        or new.size is distinct from old.size
        or new.via_client is distinct from old.via_client then
        raise exception 'A revision''s note, number, author, time, body, size and client cannot change';
      end if;
      return new;
    end $$`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

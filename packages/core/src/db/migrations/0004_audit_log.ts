import { sql, type Transaction } from "kysely";

// Runs as aios_owner. Insert-only: aios_app gets INSERT and SELECT and no
// update or delete policy. Each row's hash covers the previous row's, so an
// edit made around the application (as the owner, or from a backup) shows.
const statements = [
  sql`
    create table app.audit_log (
      seq bigserial primary key,
      at timestamptz not null,
      type text not null,
      actor_id text,
      subject_id text,
      data jsonb not null default '{}',
      prev_hash bytea not null,
      hash bytea not null
    )`,
  sql`alter table app.audit_log enable row level security`,
  sql`alter table app.audit_log force row level security`,
  sql`
    create policy audit_insert on app.audit_log for insert to aios_app
    with check (true)`,
  sql`
    create policy audit_read on app.audit_log for select to aios_app
    using (app.org_roles() && array['owner', 'admin']
      or app.in_team(data->>'teamId'))`,
  // An append chains onto the newest row, which the read policy may hide from
  // the appender. This returns only that row's hash, and aios_owner bypasses
  // row-level security.
  sql`
    create function app.audit_head() returns bytea
    language sql stable security definer set search_path = ''
    as $$ select hash from app.audit_log order by seq desc limit 1 $$`,
  sql`revoke execute on function app.audit_head() from public`,
  sql`grant execute on function app.audit_head() to aios_app`,
  sql`grant select, insert on app.audit_log to aios_app`,
  // The application draws seq itself, because the hash covers it.
  sql`grant usage on sequence app.audit_log_seq_seq to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

import { sql, type Transaction } from "kysely";

// Runs as aios_owner. Failed sign-in and reset-request counters, keyed by a
// keyed hash of an email or a device cookie's id, never the email. Only the
// system context reads or writes them: a member's own transaction could
// otherwise clear the counter on an account they are guessing.
const system = sql`app.current_user_id() is null`;

const statements = [
  sql`
    create table app.attempt_counts (
      key text primary key,
      count int not null,
      expires_at timestamptz not null
    )`,
  sql`create index attempt_counts_expires_at on app.attempt_counts (expires_at)`,
  sql`alter table app.attempt_counts enable row level security`,
  sql`alter table app.attempt_counts force row level security`,
  sql`
    create policy attempt_counts_system on app.attempt_counts for all to aios_app
    using (${system}) with check (${system})`,
  sql`grant select, insert, update, delete on app.attempt_counts to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

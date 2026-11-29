import { sql, type Transaction } from "kysely";

// Runs as aios_owner. One row that says whether the first administrator has
// been set up. It holds no user data, so every aios_app caller may read it.
const statements = [
  sql`
    create table app.bootstrap_state (
      id int primary key check (id = 1),
      claimed_at timestamptz,
      completed_at timestamptz,
      token_hash text,
      token_expires_at timestamptz
    )`,
  sql`insert into app.bootstrap_state (id) values (1)`,
  sql`alter table app.bootstrap_state enable row level security`,
  sql`alter table app.bootstrap_state force row level security`,
  sql`
    create policy bootstrap_all on app.bootstrap_state for all to aios_app
    using (true) with check (true)`,
  sql`grant select, update on app.bootstrap_state to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

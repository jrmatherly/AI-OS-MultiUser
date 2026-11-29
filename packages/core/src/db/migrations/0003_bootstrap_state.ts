import { sql, type Transaction } from "kysely";

// Runs as aios_owner. One row that says whether the first administrator has
// been set up. It holds no user data, so every aios_app caller may read it,
// but only the system context may change it: a user who reset completed_at
// would reopen organization creation.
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
    create policy bootstrap_read on app.bootstrap_state for select to aios_app
    using (true)`,
  sql`
    create policy bootstrap_update on app.bootstrap_state for update to aios_app
    using (app.current_user_id() is null)
    with check (app.current_user_id() is null)`,
  sql`grant select, update on app.bootstrap_state to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

import { sql, type Transaction } from "kysely";

// Runs as aios_owner. 0014's index lets one run of a person's go, second parts included.
const statements = [
  // The person wants a second part that reads their other personal notes.
  sql`alter table app.schedules add column personal boolean not null default false`,
  // The first part's run. No foreign key: its check goes round row-level security.
  sql`alter table app.schedule_runs add column part_of uuid`,
  sql`alter table app.schedule_runs drop constraint schedule_runs_kind_check`,
  sql`
    alter table app.schedule_runs add constraint schedule_runs_kind_check
    check (kind in ('due', 'now', 'finish'))`,
  sql`
    alter table app.schedule_runs add constraint schedule_runs_part_check
    check ((kind = 'finish') = (part_of is not null))`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

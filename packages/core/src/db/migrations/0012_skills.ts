import { sql, type Transaction } from "kysely";

// Runs as aios_owner. Versions never change; one row per name says which is in use, and only an owner writes it.
const statements = [
  sql`
    create table app.skill_versions (
      name text not null check (name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(name) <= 64),
      version int not null check (version >= 1),
      description text not null check (length(description) between 1 and 1024),
      body text not null check (octet_length(body) <= 65536),
      personal boolean not null,
      audience text not null check (audience in ('everyone', 'org-writers')),
      author_id text not null,
      created_at timestamptz not null default now(),
      primary key (name, version)
    )`,
  sql`
    create table app.skills (
      name text primary key,
      state text not null check (state in ('version', 'shipped', 'withdrawn')),
      version int,
      decided int not null default 0,
      decided_by text not null,
      decided_at timestamptz not null default now(),
      check ((state = 'version') = (version is not null)),
      foreign key (name, version) references app.skill_versions (name, version)
    )`,
  sql`alter table app.skill_versions enable row level security`,
  sql`alter table app.skill_versions force row level security`,
  sql`alter table app.skills enable row level security`,
  sql`alter table app.skills force row level security`,
  sql`
    create policy skill_versions_read on app.skill_versions for select
    using ((select app.is_member()))`,
  sql`
    create policy skill_versions_insert on app.skill_versions for insert
    with check (author_id = (select app.current_user_id())
      and (select app.org_roles()) && array['owner', 'admin', 'editor'])`,
  sql`grant select, insert on app.skill_versions to aios_app`,
  sql`
    create policy skills_read on app.skills for select
    using ((select app.is_member()))`,
  sql`
    create policy skills_insert on app.skills for insert
    with check (decided_by = (select app.current_user_id())
      and (select app.org_roles()) && array['owner'])`,
  // No decided_by in using: an owner may change a row another owner decided.
  sql`
    create policy skills_update on app.skills for update
    using ((select app.org_roles()) && array['owner'])
    with check (decided_by = (select app.current_user_id())
      and (select app.org_roles()) && array['owner'])`,
  sql`grant select, insert, update on app.skills to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

import { sql, type Transaction } from "kysely";

// Runs as aios_owner. Money is whole micro-dollars. A usage row never changes.
const statements = [
  sql`
    create table app.assistant_usage (
      id uuid primary key default gen_random_uuid(),
      user_id text not null,
      run_id uuid not null,
      at timestamptz not null,
      model text check (length(model) <= 200),
      input_tokens bigint not null check (input_tokens >= 0),
      output_tokens bigint not null check (output_tokens >= 0),
      cache_read_tokens bigint not null check (cache_read_tokens >= 0),
      cache_write_5m_tokens bigint not null check (cache_write_5m_tokens >= 0),
      cache_write_1h_tokens bigint not null check (cache_write_1h_tokens >= 0),
      cost_micros bigint not null check (cost_micros >= 0),
      estimated boolean not null
    )`,
  sql`create index assistant_usage_user_at on app.assistant_usage (user_id, at)`,
  sql`
    create table app.assistant_limits (
      user_id text primary key, -- '' is the default for everyone
      limit_micros bigint not null check (limit_micros between 0 and 1000000000000),
      set_by text not null,
      set_at timestamptz not null default now()
    )`,
  sql`
    create table app.model_prices (
      model text primary key check (length(model) <= 200 and model !~ '[[:cntrl:]]'), -- '' is any other model
      input_micros bigint not null check (input_micros between 0 and 1000000000000),
      output_micros bigint not null check (output_micros between 0 and 1000000000000),
      cache_read_micros bigint not null check (cache_read_micros between 0 and 1000000000000),
      cache_write_5m_micros bigint not null check (cache_write_5m_micros between 0 and 1000000000000),
      cache_write_1h_micros bigint not null check (cache_write_1h_micros between 0 and 1000000000000),
      set_by text not null,
      set_at timestamptz not null default now()
    )`,
  sql`alter table app.assistant_usage enable row level security`,
  sql`alter table app.assistant_usage force row level security`,
  sql`alter table app.assistant_limits enable row level security`,
  sql`alter table app.assistant_limits force row level security`,
  sql`alter table app.model_prices enable row level security`,
  sql`alter table app.model_prices force row level security`,
  sql`
    create policy assistant_usage_read on app.assistant_usage for select
    using (user_id = (select app.current_user_id())
      or (select app.org_roles()) && array['owner', 'admin'])`,
  // No membership test: a row for a person removed mid-run is still recorded.
  sql`
    create policy assistant_usage_insert on app.assistant_usage for insert
    with check (user_id = (select app.current_user_id()))`,
  sql`grant select, insert on app.assistant_usage to aios_app`,
  sql`
    create policy assistant_limits_read on app.assistant_limits for select
    using ((select app.current_user_id()) is not null
        and user_id in ((select app.current_user_id()), '')
      or (select app.org_roles()) && array['owner', 'admin'])`,
  sql`
    create policy assistant_limits_insert on app.assistant_limits for insert
    with check (set_by = (select app.current_user_id())
      and (select app.org_roles()) && array['owner', 'admin'])`,
  sql`
    create policy assistant_limits_update on app.assistant_limits for update
    using ((select app.org_roles()) && array['owner', 'admin'])
    with check (set_by = (select app.current_user_id())
      and (select app.org_roles()) && array['owner', 'admin'])`,
  sql`
    create policy assistant_limits_delete on app.assistant_limits for delete
    using ((select app.org_roles()) && array['owner', 'admin'])`,
  sql`grant select, insert, update, delete on app.assistant_limits to aios_app`,
  // A price is no secret, and a late row for a removed person must still find it.
  sql`
    create policy model_prices_read on app.model_prices for select
    using ((select app.current_user_id()) is not null)`,
  sql`
    create policy model_prices_insert on app.model_prices for insert
    with check (set_by = (select app.current_user_id())
      and (select app.org_roles()) && array['owner', 'admin'])`,
  sql`
    create policy model_prices_update on app.model_prices for update
    using ((select app.org_roles()) && array['owner', 'admin'])
    with check (set_by = (select app.current_user_id())
      and (select app.org_roles()) && array['owner', 'admin'])`,
  sql`
    create policy model_prices_delete on app.model_prices for delete
    using ((select app.org_roles()) && array['owner', 'admin'])`,
  sql`grant select, insert, update, delete on app.model_prices to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

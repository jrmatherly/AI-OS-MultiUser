import { sql, type Transaction } from "kysely";

// Runs as aios_owner. Each user reads and writes only their own rows, and every
// policy fails closed when the user id is unset. aios_app holds no DELETE, so
// only aios_owner removes key material. Every wrapped key here is also wrapped
// under the pepper, which the database never holds.
const own = sql`user_id = (select app.current_user_id())`;

const statements = [
  sql`
    create table app.user_keys (
      user_id text primary key,
      wrapped_dek bytea not null,
      kdf_salt bytea not null,
      kdf_params jsonb not null,
      verifier bytea not null,
      verifier_nonce bytea not null check (octet_length(verifier_nonce) = 12),
      created_at timestamptz not null default now(),
      rotated_at timestamptz
    )`,
  sql`
    create table app.recovery_codes (
      user_id text not null references app.user_keys (user_id) on delete cascade,
      idx int not null check (idx >= 0),
      wrapped_dek bytea not null,
      proof_hash bytea not null check (octet_length(proof_hash) = 32),
      used_at timestamptz,
      primary key (user_id, idx)
    )`,
  sql`alter table app.user_keys enable row level security`,
  sql`alter table app.user_keys force row level security`,
  sql`create policy user_keys_read on app.user_keys for select using (${own})`,
  sql`create policy user_keys_insert on app.user_keys for insert with check (${own})`,
  sql`
    create policy user_keys_update on app.user_keys for update
    using (${own}) with check (${own})`,
  sql`alter table app.recovery_codes enable row level security`,
  sql`alter table app.recovery_codes force row level security`,
  sql`create policy recovery_codes_read on app.recovery_codes for select using (${own})`,
  sql`create policy recovery_codes_insert on app.recovery_codes for insert with check (${own})`,
  sql`
    create policy recovery_codes_update on app.recovery_codes for update
    using (${own}) with check (${own})`,
  sql`grant select, insert, update on app.user_keys, app.recovery_codes to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

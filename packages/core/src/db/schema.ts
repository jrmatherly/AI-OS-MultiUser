import type { ColumnType, Generated } from "kysely";

type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export type NotesTable = {
  id: Generated<string>;
  scope: "org" | "team" | "personal";
  team_id: string | null;
  owner_id: string | null;
  tier: "standard" | "automation" | "vault" | null;
  /** Null for personal notes, whose path and title are inside the ciphertext. */
  path: string | null;
  title: string | null;
  head_revision: number;
  search: string | null;
  created_at: CreatedAt;
  updated_at: Timestamp;
  deleted_at: ColumnType<
    Date | null,
    Date | string | null,
    Date | string | null
  >;
};

/** Exactly one of `body` and `ciphertext` is set; `nonce` goes with `ciphertext`. */
export type NoteRevisionsTable = {
  note_id: string;
  revision: number;
  author_id: string;
  created_at: CreatedAt;
  body: string | null;
  ciphertext: Uint8Array | null;
  nonce: Uint8Array | null;
  size: number;
  via_client: string | null;
};

/** Every `wrapped_dek` is the client's wrap of the data key, wrapped again under the pepper. */
export type UserKeysTable = {
  user_id: string;
  wrapped_dek: Uint8Array;
  kdf_salt: Uint8Array;
  /** `KdfParams` as JSON. */
  kdf_params: unknown;
  verifier: Uint8Array;
  verifier_nonce: Uint8Array;
  created_at: CreatedAt;
  rotated_at: ColumnType<
    Date | null,
    Date | string | null,
    Date | string | null
  >;
  /** Set by a key rotation only; a passphrase change leaves it. */
  dek_changed_at: ColumnType<
    Date | null,
    Date | string | null,
    Date | string | null
  >;
};

/** `proof_hash` is the SHA-256 of the code's proof. */
export type RecoveryCodesTable = {
  user_id: string;
  idx: number;
  wrapped_dek: Uint8Array;
  proof_hash: Uint8Array;
  used_at: ColumnType<Date | null, Date | string | null, Date | string | null>;
};

/** `check_value` is one-way from the vault key, which the server never holds. */
export type VaultKeysTable = {
  user_id: string;
  check_value: Uint8Array;
  created_at: CreatedAt;
};

export type AssistantNoticesTable = {
  user_id: string;
  version: string;
  host: string;
  operator: string;
  told_at: Timestamp;
};

/** `key` is `<kind>:<id>`, where the id is a keyed hash of an email or a device cookie's id. */
export type AttemptCountsTable = {
  key: string;
  count: number;
  expires_at: Timestamp;
};

/** A version never changes once written. */
export type SkillVersionsTable = {
  name: string;
  version: number;
  description: string;
  body: string;
  personal: boolean;
  audience: "everyone" | "org-writers";
  author_id: string;
  created_at: CreatedAt;
};

/** One row per name an owner has decided. `decided` is the highest version approved or turned down. */
export type SkillsTable = {
  name: string;
  state: "version" | "shipped" | "withdrawn";
  version: number | null;
  decided: Generated<number>;
  decided_by: string;
  decided_at: Timestamp;
};

/** A bigint column, written as a number and read only through a `::text` cast, since the two drivers hand bigint back differently. */
type Bigint = ColumnType<never, number, number>;

/** One row per model response, priced when written. A row never changes. */
export type AssistantUsageTable = {
  id: Generated<string>;
  user_id: string;
  run_id: string;
  at: ColumnType<Date, Date | string, never>;
  model: string | null;
  input_tokens: Bigint;
  output_tokens: Bigint;
  cache_read_tokens: Bigint;
  cache_write_5m_tokens: Bigint;
  cache_write_1h_tokens: Bigint;
  cost_micros: Bigint;
  estimated: boolean;
};

/** A monthly limit in micro-dollars. `user_id` '' is the default for everyone. */
export type AssistantLimitsTable = {
  user_id: string;
  limit_micros: Bigint;
  set_by: string;
  set_at: Timestamp;
};

/** Micro-dollars for a million tokens. `model` '' is every model with no row of its own. */
export type ModelPricesTable = {
  model: string;
  input_micros: Bigint;
  output_micros: Bigint;
  cache_read_micros: Bigint;
  cache_write_5m_micros: Bigint;
  cache_write_1h_micros: Bigint;
  set_by: string;
  set_at: Timestamp;
};

/** The application's tables for Kysely, keyed `"app.<table>"`. */
export type AppSchema = {
  "app.assistant_limits": AssistantLimitsTable;
  "app.assistant_notices": AssistantNoticesTable;
  "app.assistant_usage": AssistantUsageTable;
  "app.attempt_counts": AttemptCountsTable;
  "app.model_prices": ModelPricesTable;
  "app.notes": NotesTable;
  "app.note_revisions": NoteRevisionsTable;
  "app.user_keys": UserKeysTable;
  "app.recovery_codes": RecoveryCodesTable;
  "app.skills": SkillsTable;
  "app.skill_versions": SkillVersionsTable;
  "app.vault_keys": VaultKeysTable;
};

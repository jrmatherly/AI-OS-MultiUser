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
};

/** The application's tables for Kysely, keyed `"app.<table>"`. */
export type AppSchema = {
  "app.notes": NotesTable;
  "app.note_revisions": NoteRevisionsTable;
};

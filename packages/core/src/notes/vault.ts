import { sql, type Tx } from "../db/tx.js";
import { lockPersonalSpace } from "../keys/user-keys.js";
import { NotFoundError } from "./repo.js";
import {
  MAX_VAULT_BYTES,
  MAX_VAULT_NOTES,
  VAULT_DELETED_DAYS,
  VAULT_DELETED_SHOWN,
  VAULT_PAGE_BYTES,
} from "./vault-limits.js";

export {
  MAX_VAULT_BYTES,
  MAX_VAULT_CIPHERTEXT,
  MAX_VAULT_NOTES,
  VAULT_DELETED_DAYS,
  VAULT_DELETED_SHOWN,
  VAULT_PAGE_BYTES,
} from "./vault-limits.js";

// The vault's rows hold ciphertext only. Every query here filters by owner,
// scope and tier itself, so each holds with row-level security bypassed.

export class VaultExistsError extends Error {
  constructor() {
    super("A vault already exists for this account");
  }
}

export class VaultMissingError extends Error {
  constructor() {
    super("This account has no vault");
  }
}

export class VaultFullError extends Error {
  constructor() {
    super("The vault is full");
  }
}

export class NoteExistsError extends Error {
  constructor() {
    super("A note with this id already exists");
  }
}

export class VaultStaleError extends Error {
  constructor(readonly current: number) {
    super("The note has a newer revision");
  }
}

export type VaultHead = {
  id: string;
  revision: number;
  nonce: Buffer;
  ciphertext: Buffer;
  updatedAt: Date;
  deleted: boolean;
};

type Sealed = { nonce: Buffer; ciphertext: Buffer };

const PAGE_HEADS = 500;
const bytesOf = (b: Uint8Array | null) =>
  b === null ? Buffer.alloc(0) : Buffer.from(b);

export async function vaultState(
  trx: Tx,
  userId: string,
): Promise<{ checkValue: Buffer | null; notes: number }> {
  const key = await trx
    .selectFrom("app.vault_keys")
    .select("check_value")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  const r = await sql<{ n: number }>`
    select count(*)::int as n from app.notes
    where owner_id = ${userId} and scope = 'personal' and tier = 'vault'
      and deleted_at is null`.execute(trx);
  return {
    checkValue: key === undefined ? null : Buffer.from(key.check_value),
    notes: r.rows[0]?.n ?? 0,
  };
}

export async function createVault(
  trx: Tx,
  userId: string,
  checkValue: Buffer,
): Promise<void> {
  await lockPersonalSpace(trx, userId);
  const made = await trx
    .insertInto("app.vault_keys")
    .values({ user_id: userId, check_value: checkValue })
    .onConflict((oc) => oc.column("user_id").doNothing())
    .returning("user_id")
    .executeTakeFirst();
  if (made === undefined) throw new VaultExistsError();
}

/** Refuses a write that would take the live notes past the count or the bytes. `except` is the note a revision replaces the head of. */
async function requireRoom(
  trx: Tx,
  userId: string,
  add: { notes: number; bytes: number; except?: string },
): Promise<void> {
  const r = await sql<{ notes: number; bytes: number }>`
    select count(*)::int as notes,
      coalesce(sum(octet_length(r.ciphertext)), 0)::float8 as bytes
    from app.notes n
    join app.note_revisions r on r.note_id = n.id and r.revision = n.head_revision
    where n.owner_id = ${userId} and n.scope = 'personal' and n.tier = 'vault'
      and n.deleted_at is null and n.id is distinct from ${add.except ?? null}::uuid`.execute(
    trx,
  );
  const live = r.rows[0] ?? { notes: 0, bytes: 0 };
  if (
    live.notes + add.notes > MAX_VAULT_NOTES ||
    live.bytes + add.bytes > MAX_VAULT_BYTES
  ) {
    throw new VaultFullError();
  }
}

const insertRevision = (
  trx: Tx,
  userId: string,
  id: string,
  revision: number,
  s: Sealed,
) =>
  trx
    .insertInto("app.note_revisions")
    .values({
      note_id: id,
      revision,
      author_id: userId,
      nonce: s.nonce,
      ciphertext: s.ciphertext,
      size: s.ciphertext.length,
    })
    .execute();

const noteExists = (e: unknown): never => {
  const { code, constraint } = (e ?? {}) as {
    code?: unknown;
    constraint?: unknown;
  };
  throw code === "23505" && constraint === "notes_pkey"
    ? new NoteExistsError()
    : e;
};

export async function insertVaultNote(
  trx: Tx,
  userId: string,
  note: { id: string } & Sealed,
): Promise<{ revision: 1; updatedAt: Date }> {
  await lockPersonalSpace(trx, userId);
  const vault = await trx
    .selectFrom("app.vault_keys")
    .select("user_id")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  if (vault === undefined) throw new VaultMissingError();
  await requireRoom(trx, userId, { notes: 1, bytes: note.ciphertext.length });
  const row = await trx
    .insertInto("app.notes")
    .values({
      id: note.id,
      scope: "personal",
      owner_id: userId,
      tier: "vault",
      head_revision: 1,
    })
    .returning("updated_at")
    .executeTakeFirstOrThrow()
    .catch(noteExists);
  await insertRevision(trx, userId, note.id, 1, note);
  return { revision: 1, updatedAt: row.updated_at };
}

export async function appendVaultRevision(
  trx: Tx,
  userId: string,
  id: string,
  rev: { baseRevision: number } & Sealed,
): Promise<{ revision: number; updatedAt: Date }> {
  await lockPersonalSpace(trx, userId);
  const row = await trx
    .selectFrom("app.notes")
    .select("head_revision")
    .where("id", "=", id)
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (row === undefined) throw new NotFoundError();
  if (row.head_revision !== rev.baseRevision) {
    throw new VaultStaleError(row.head_revision);
  }
  await requireRoom(trx, userId, {
    notes: 0,
    bytes: rev.ciphertext.length,
    except: id,
  });
  const revision = rev.baseRevision + 1;
  // The lock above keeps the head where it was read.
  const moved = await trx
    .updateTable("app.notes")
    .set({ head_revision: revision, updated_at: sql`now()` })
    .where("id", "=", id)
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .where("head_revision", "=", rev.baseRevision)
    .where("deleted_at", "is", null)
    .returning("updated_at")
    .executeTakeFirstOrThrow();
  await insertRevision(trx, userId, id, revision, rev);
  return { revision, updatedAt: moved.updated_at };
}

/** Sets deleted_at, and updated_at so a listing since an earlier time sees the delete. */
export async function deleteVaultNote(
  trx: Tx,
  userId: string,
  id: string,
): Promise<void> {
  await lockPersonalSpace(trx, userId);
  const gone = await trx
    .updateTable("app.notes")
    .set({ deleted_at: sql`now()`, updated_at: sql`now()` })
    .where("id", "=", id)
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .where("deleted_at", "is", null)
    .returning("id")
    .executeTakeFirst();
  if (gone === undefined) throw new NotFoundError();
}

/** Deletes every vault note of the person, deleted ones included, and the vault's row. Returns how many were live. */
export async function deleteVault(trx: Tx, userId: string): Promise<number> {
  await lockPersonalSpace(trx, userId);
  const r = await sql<{ n: number }>`
    select app.vault_delete() as n`.execute(trx);
  return r.rows[0]?.n ?? 0;
}

type Listed = {
  id: string;
  head_revision: number;
  at: Date;
  deleted: boolean;
  size: number;
};

/** The first rows up to and including the one that takes the page to VAULT_PAGE_BYTES, at most PAGE_HEADS. */
function pageOf(rows: Listed[]): Listed[] {
  const taken: Listed[] = [];
  let bytes = 0;
  for (const r of rows) {
    if (taken.length === PAGE_HEADS || bytes >= VAULT_PAGE_BYTES) break;
    taken.push(r);
    bytes += r.size;
  }
  return taken;
}

/** The heads of `taken` with the ciphertext of the revision each was listed at. A deleted one is a mark. */
async function withCiphertext(
  trx: Tx,
  userId: string,
  taken: Listed[],
  marks: boolean,
): Promise<VaultHead[]> {
  const wanted = marks ? taken.filter((r) => !r.deleted) : taken;
  const bodies =
    wanted.length === 0
      ? []
      : await trx
          .selectFrom("app.note_revisions")
          .innerJoin("app.notes", "app.notes.id", "app.note_revisions.note_id")
          .select(["note_id", "nonce", "ciphertext"])
          .where("owner_id", "=", userId)
          .where("scope", "=", "personal")
          .where("tier", "=", "vault")
          .where((eb) =>
            eb.or(
              wanted.map((r) =>
                eb.and([
                  eb("note_id", "=", r.id),
                  eb("revision", "=", r.head_revision),
                ]),
              ),
            ),
          )
          .execute();
  const byId = new Map(bodies.map((b) => [b.note_id, b]));
  return taken.map((r) => {
    const b = byId.get(r.id);
    return {
      id: r.id,
      revision: r.head_revision,
      nonce: bytesOf(b?.nonce ?? null),
      ciphertext: bytesOf(b?.ciphertext ?? null),
      updatedAt: r.at,
      deleted: r.deleted,
    };
  });
}

const nextOf = (rows: Listed[], taken: Listed[]) =>
  rows.length > taken.length ? (taken.at(-1)?.id ?? null) : null;

/**
 * A page of heads, ordered by id. With no `since`, live notes only. With
 * `since`, every note changed at or after it, a deleted one as a mark with an empty
 * nonce and ciphertext.
 */
export async function vaultHeads(
  trx: Tx,
  userId: string,
  page: { since?: Date; after?: string },
): Promise<{ notes: VaultHead[]; next: string | null }> {
  let q = trx
    .selectFrom("app.notes")
    .innerJoin("app.note_revisions", (j) =>
      j
        .onRef("app.note_revisions.note_id", "=", "app.notes.id")
        .onRef("app.note_revisions.revision", "=", "app.notes.head_revision"),
    )
    .select([
      "id",
      "head_revision",
      "updated_at as at",
      sql<boolean>`deleted_at is not null`.as("deleted"),
      sql<number>`case when deleted_at is null then octet_length(ciphertext) else 0 end`.as(
        "size",
      ),
    ])
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .orderBy("id")
    .limit(PAGE_HEADS + 1);
  if (page.after !== undefined) q = q.where("id", ">", page.after);
  // Inclusive: a change in the same clock tick as `since` comes again rather than never.
  q =
    page.since === undefined
      ? q.where("deleted_at", "is", null)
      : q.where("updated_at", ">=", page.since);
  const rows = await q.execute();
  const taken = pageOf(rows);
  return {
    notes: await withCiphertext(trx, userId, taken, true),
    next: nextOf(rows, taken),
  };
}

/**
 * The newest VAULT_DELETED_SHOWN notes deleted in the last VAULT_DELETED_DAYS,
 * newest first, with ciphertext. `updatedAt` is the time of the delete.
 */
export async function deletedVaultNotes(
  trx: Tx,
  userId: string,
  page: { after?: string },
): Promise<{ notes: VaultHead[]; next: string | null }> {
  const shown = await trx
    .selectFrom("app.notes")
    .innerJoin("app.note_revisions", (j) =>
      j
        .onRef("app.note_revisions.note_id", "=", "app.notes.id")
        .onRef("app.note_revisions.revision", "=", "app.notes.head_revision"),
    )
    .select([
      "id",
      "head_revision",
      sql<Date>`deleted_at`.as("at"),
      sql<boolean>`true`.as("deleted"),
      sql<number>`octet_length(ciphertext)`.as("size"),
    ])
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .where(
      "deleted_at",
      ">",
      sql<Date>`now() - make_interval(days => ${VAULT_DELETED_DAYS})`,
    )
    .orderBy("deleted_at", "desc")
    .orderBy("id", "desc")
    .limit(VAULT_DELETED_SHOWN)
    .execute();
  // A cursor no longer among the shown ends the listing.
  const start =
    page.after === undefined
      ? 0
      : shown.findIndex((r) => r.id === page.after) + 1 || shown.length;
  const rows = shown.slice(start);
  const taken = pageOf(rows);
  return {
    notes: await withCiphertext(trx, userId, taken, false),
    next: nextOf(rows, taken),
  };
}

/** Newest first, at most 100. */
export async function vaultRevisions(
  trx: Tx,
  userId: string,
  id: string,
): Promise<{ revision: number; createdAt: Date; size: number }[]> {
  const rows = await trx
    .selectFrom("app.note_revisions")
    .innerJoin("app.notes", "app.notes.id", "app.note_revisions.note_id")
    .select(["revision", "app.note_revisions.created_at", "size"])
    .where("note_id", "=", id)
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .where("deleted_at", "is", null)
    .orderBy("revision", "desc")
    .limit(100)
    .execute();
  // A live note has at least one revision.
  if (rows.length === 0) throw new NotFoundError();
  return rows.map((r) => ({
    revision: r.revision,
    createdAt: r.created_at,
    size: r.size,
  }));
}

export async function vaultRevision(
  trx: Tx,
  userId: string,
  id: string,
  revision: number,
): Promise<Sealed> {
  const r = await trx
    .selectFrom("app.note_revisions")
    .innerJoin("app.notes", "app.notes.id", "app.note_revisions.note_id")
    .select(["nonce", "ciphertext"])
    .where("note_id", "=", id)
    .where("revision", "=", revision)
    .where("owner_id", "=", userId)
    .where("scope", "=", "personal")
    .where("tier", "=", "vault")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (r === undefined) throw new NotFoundError();
  return { nonce: bytesOf(r.nonce), ciphertext: bytesOf(r.ciphertext) };
}

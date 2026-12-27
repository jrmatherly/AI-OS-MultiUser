import { randomUUID } from "node:crypto";
import {
  DecryptError,
  openNote,
  type PersonalPayload,
  sealNote,
} from "../crypto/aead.js";
import { type RawBuilder, sql, type Tx } from "../db/tx.js";
import { folderIsOn, ownFolderKey } from "../keys/folder-key.js";
import { resealRevisions } from "../keys/reseal.js";
import { checkDek, hasUserKey, lockPersonalSpace } from "../keys/user-keys.js";
import type { Actor } from "../policy/actor.js";
import { decide, type Target } from "../policy/policy.js";
import { normalizePath } from "./path.js";

export { InvalidPathError, normalizePath } from "./path.js";

export type NoteView = {
  id: string;
  scope: "org" | "team" | "personal";
  teamId?: string;
  path: string;
  title: string;
  tags: string[];
  body: string;
  revision: number;
  updatedAt: string;
  /** In the Automation folder. */
  automation?: true;
};

export type NoteSummary = Omit<NoteView, "body">;

export type RevisionView = {
  revision: number;
  authorId: string;
  createdAt: string;
  size: number;
  /** The OAuth client a connector write came from. */
  client?: string;
};

/** The note is absent, deleted, or hidden from the actor: the three look the same. */
export class NotFoundError extends Error {
  constructor() {
    super("Not found");
  }
}

/** A write to a note the actor can read. */
export class ForbiddenError extends Error {
  constructor() {
    super("Not allowed");
  }
}

export class StaleRevisionError extends Error {
  constructor(readonly current: NoteView) {
    super("The note has a newer revision");
  }
}

export class TooLargeError extends Error {
  constructor() {
    super("A note body is at most 1 MiB");
  }
}

export class PathTakenError extends Error {
  constructor() {
    super("Another note has this path");
  }
}

/** What was asked needs a key of the personal space that the caller does not hold. */
export class LockedError extends Error {
  constructor() {
    super("The personal space is locked");
  }
}

/** A personal list or create by a user who has not set the space up. */
export class NotConfiguredError extends Error {
  constructor() {
    super("The personal space is not set up");
  }
}

/** No run would read the folder now: the server has no copy of its key, or the person has not agreed to the notice of now. */
export class FolderOffError extends Error {
  constructor() {
    super("The Automation folder is off. Turn it on first.");
  }
}

export const MAX_BODY_BYTES = 1_048_576;

const NOTE_COLUMNS = [
  "id",
  "scope",
  "team_id",
  "owner_id",
  "tier",
  "path",
  "title",
  "head_revision",
  "updated_at",
] as const;

const REVISION_COLUMNS = [
  "revision",
  "author_id",
  "app.note_revisions.created_at",
  "size",
  "via_client",
] as const;

type NoteRow = {
  id: string;
  scope: NoteView["scope"];
  team_id: string | null;
  owner_id: string | null;
  tier: "standard" | "automation" | "vault" | null;
  path: string | null;
  title: string | null;
  head_revision: number;
  updated_at: Date;
};

type StoredText = {
  body: string | null;
  ciphertext: Uint8Array | null;
  nonce: Uint8Array | null;
};

/** The live note without its body, or undefined. It does not decide: every caller does, so access holds with row-level security bypassed. */
function load(trx: Tx, id: string): Promise<NoteRow | undefined> {
  return trx
    .selectFrom("app.notes")
    .select(NOTE_COLUMNS)
    .where("id", "=", id)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
}

function targetOf(row: NoteRow): Target {
  if (row.scope === "personal") {
    return { scope: "personal", ownerId: String(row.owner_id) };
  }
  if (row.scope === "team")
    return { scope: "team", teamId: String(row.team_id) };
  return { scope: "org" };
}

type OwnSource = Buffer | (() => Buffer | undefined);
/** The person's own key, or the Automation folder's alone. */
export type HeldKey = Buffer | { folder: Buffer };

/**
 * The person's key, or a getter called only when a personal note needs it,
 * since reading the key refreshes its idle time. It opens both tiers. `folder`
 * alone opens the Automation folder's notes and writes nothing.
 */
export type DekSource = OwnSource | { folder: Buffer };

/** The keys a caller holds, by tier. A reader leaves out a tier without one. No key here opens the vault. */
export type TierKeys = { standard?: Buffer; automation?: Buffer };

function keyOf(dek: OwnSource | undefined): Buffer | undefined;
function keyOf(dek: DekSource | undefined): HeldKey | undefined;
function keyOf(dek: DekSource | undefined) {
  return typeof dek === "function" ? dek() : dek;
}

/** Refuses every write with the folder's key, to a shared note too. */
function assertOwnKey(
  dek: DekSource | undefined,
): asserts dek is OwnSource | undefined {
  if (typeof dek === "object" && !Buffer.isBuffer(dek)) throw new LockedError();
}

/** The key a personal note needs. Without one its id answers as a hidden note's does. */
function requireKey(
  row: NoteRow,
  dek: OwnSource | undefined,
): Buffer | undefined;
function requireKey(
  row: NoteRow,
  dek: DekSource | undefined,
): HeldKey | undefined;
function requireKey(row: NoteRow, dek: DekSource | undefined) {
  if (row.scope !== "personal") return undefined;
  if (row.tier !== "standard" && row.tier !== "automation") {
    throw new NotFoundError();
  }
  const key = keyOf(dek);
  if (key === undefined || (row.tier === "standard" && !Buffer.isBuffer(key))) {
    throw new NotFoundError();
  }
  return key;
}

/** Runs `fn` with the key of each tier that `dek` opens. The folder's key, when opened here, is zero-filled after. */
export async function withKeys<T>(
  trx: Tx,
  ownerId: string,
  dek: HeldKey,
  fn: (keys: TierKeys) => Promise<T>,
): Promise<T> {
  if (!Buffer.isBuffer(dek)) return fn({ automation: dek.folder });
  const automation = await ownFolderKey(trx, ownerId, dek);
  try {
    return await fn({ standard: dek, ...(automation && { automation }) });
  } finally {
    automation?.fill(0);
  }
}

const tiersOf = (keys: TierKeys) =>
  (["standard", "automation"] as const).filter((t) => keys[t] !== undefined);

/** The key of the tier `row` was read with. */
function keyFor(row: NoteRow, keys: TierKeys): Buffer {
  const key =
    row.tier === "standard" || row.tier === "automation"
      ? keys[row.tier]
      : undefined;
  if (key === undefined) throw new NotFoundError();
  return key;
}

type Fields = Omit<PersonalPayload, "body">;

const summary = (row: NoteRow, f: Fields): NoteSummary => ({
  id: row.id,
  scope: row.scope,
  ...(row.team_id !== null && { teamId: row.team_id }),
  path: f.path,
  title: f.title,
  tags: f.tags,
  revision: row.head_revision,
  updatedAt: row.updated_at.toISOString(),
  ...(row.tier === "automation" && { automation: true as const }),
});

const view = (row: NoteRow, p: PersonalPayload): NoteView => ({
  ...summary(row, p),
  body: p.body,
});

// The database requires a path and a title on every shared note. Tags are kept for personal notes only.
function sharedFields(row: NoteRow): Fields {
  if (row.path === null || row.title === null) {
    throw new Error("A shared note has no path or title");
  }
  return { path: row.path, title: row.title, tags: [] };
}

const aadOf = (row: NoteRow, revision: number) => ({
  ownerId: String(row.owner_id),
  noteId: row.id,
  revision,
});

/**
 * A revision's text. The database holds a personal revision as ciphertext
 * only, opened here under its tier's key, and a shared one as a body only.
 */
function textOf(
  row: NoteRow,
  revision: number,
  r: StoredText,
  keys: TierKeys,
): Promise<PersonalPayload> | PersonalPayload {
  if (row.scope === "personal") {
    const key = keyFor(row, keys);
    if (r.ciphertext === null || r.nonce === null) throw new DecryptError();
    return openNote(key, aadOf(row, revision), {
      ciphertext: Buffer.from(r.ciphertext),
      nonce: Buffer.from(r.nonce),
    });
  }
  if (r.body === null) throw new Error("A shared revision has no body");
  return { ...sharedFields(row), body: r.body };
}

/**
 * The live note and one revision's text, its head's unless `revision` says
 * another, in one statement: a move between two would part the tier from the
 * text. It does not decide: every caller does.
 */
function loadText(trx: Tx, id: string, revision?: number) {
  return trx
    .selectFrom("app.notes")
    .innerJoin(
      "app.note_revisions",
      "app.note_revisions.note_id",
      "app.notes.id",
    )
    .select([
      ...NOTE_COLUMNS,
      ...REVISION_COLUMNS,
      "body",
      "ciphertext",
      "nonce",
    ])
    .where("id", "=", id)
    .where("revision", "=", revision ?? sql.ref<number>("head_revision"))
    .where((eb) =>
      eb.or([
        eb("tier", "is", null),
        eb("tier", "in", ["standard", "automation"]),
      ]),
    )
    .where("deleted_at", "is", null)
    .executeTakeFirst();
}

/** Opens what loadText read. */
async function openText(
  trx: Tx,
  row: NoteRow & StoredText,
  revision: number,
  dek: DekSource | undefined,
): Promise<PersonalPayload> {
  const key = requireKey(row, dek);
  if (key === undefined) return textOf(row, revision, row, {});
  // A standard note needs no folder key, which a change of keys may just have replaced.
  if (row.tier === "standard" && Buffer.isBuffer(key)) {
    return textOf(row, revision, row, { standard: key });
  }
  return withKeys(trx, String(row.owner_id), key, async (keys) =>
    textOf(row, revision, row, keys),
  );
}

const revisionView = (r: {
  revision: number;
  author_id: string;
  created_at: Date;
  size: number;
  via_client: string | null;
}): RevisionView => ({
  revision: r.revision,
  authorId: r.author_id,
  createdAt: r.created_at.toISOString(),
  size: r.size,
  ...(r.via_client !== null && { client: r.via_client }),
});

/** UTF-8 bytes, which is also a shared revision's stored size. */
function sizeOf(body: string): number {
  const size = Buffer.byteLength(body, "utf8");
  if (size > MAX_BODY_BYTES) throw new TooLargeError();
  return size;
}

// The database's message names the index and the value, so only the type passes on.
// The code matters too: an oversized index row (54000) also names notes_path.
const pathTaken = (e: unknown): never => {
  const { code, constraint } = (e ?? {}) as {
    code?: unknown;
    constraint?: unknown;
  };
  throw code === "23505" && constraint === "notes_path"
    ? new PathTakenError()
    : e;
};

// shortcut: only the first SEARCH_CHARS characters are searchable, until long notes are indexed in parts.
// A tsvector holds under 1 MiB of lexemes and positions, which a 1 MiB body of distinct
// short words exceeds. A hyphenated word is indexed whole and by part, so a character
// can cost near 8 bytes, and this many leaves margin under the 1,048,575-byte limit.
export const SEARCH_CHARS = 100_000;

const searchOf = (title: string | RawBuilder<unknown>, body: string) =>
  sql<string>`to_tsvector('simple', left(${title}::text || ' ' || ${body}::text, ${SEARCH_CHARS}))`;

const insertRevision = (
  trx: Tx,
  actor: Actor,
  noteId: string,
  revision: number,
  body: string,
  size: number,
) =>
  trx
    .insertInto("app.note_revisions")
    .values({
      note_id: noteId,
      revision,
      author_id: actor.userId,
      body,
      size,
      via_client: actor.client ?? null,
    })
    .execute();

/** Seals `p` to the note, its owner and `revision`. The stored size is the ciphertext's. */
async function insertSealed(
  trx: Tx,
  actor: Actor,
  row: NoteRow,
  revision: number,
  dek: Buffer,
  p: PersonalPayload,
): Promise<void> {
  const { ciphertext, nonce } = await sealNote(dek, aadOf(row, revision), p);
  await trx
    .insertInto("app.note_revisions")
    .values({
      note_id: row.id,
      revision,
      author_id: actor.userId,
      ciphertext,
      nonce,
      size: ciphertext.length,
      via_client: actor.client ?? null,
    })
    .execute();
}

/** A personal list or create without a key: locked, or never set up. */
async function keyMissing(trx: Tx, ownerId: string): Promise<never> {
  throw (await hasUserKey(trx, ownerId))
    ? new LockedError()
    : new NotConfiguredError();
}

// A page bounds memory: one head can be 1 MiB of ciphertext and as much again opened.
const PAGE = 20;

/**
 * The owner's live notes of each tier in `keys`, with their head revision
 * opened, newest first, at most `limit`, a page at a time. It does not decide:
 * every caller does.
 */
export async function* personalHeads(
  trx: Tx,
  ownerId: string,
  keys: TierKeys,
  limit?: number,
): AsyncGenerator<{ row: NoteRow; text: PersonalPayload }> {
  let ids = trx
    .selectFrom("app.notes")
    .select("id")
    .where("scope", "=", "personal")
    .where("owner_id", "=", ownerId)
    .where("tier", "in", tiersOf(keys))
    .where("deleted_at", "is", null)
    .orderBy("updated_at", "desc")
    .orderBy("id");
  if (limit !== undefined) ids = ids.limit(limit);
  yield* openHeads(
    trx,
    (await ids.execute()).map((r) => r.id),
    keys,
  );
}

/** Each of `order` still live, with its head revision opened, a page at a time. */
async function* openHeads(
  trx: Tx,
  order: string[],
  keys: TierKeys,
): AsyncGenerator<{ row: NoteRow; text: PersonalPayload }> {
  for (let i = 0; i < order.length; i += PAGE) {
    const page = order.slice(i, i + PAGE);
    const rows = await trx
      .selectFrom("app.notes")
      .innerJoin("app.note_revisions", (j) =>
        j
          .onRef("app.note_revisions.note_id", "=", "app.notes.id")
          .onRef("app.note_revisions.revision", "=", "app.notes.head_revision"),
      )
      .select([...NOTE_COLUMNS, "body", "ciphertext", "nonce"])
      .where("id", "in", page)
      .where("tier", "in", tiersOf(keys))
      .where("deleted_at", "is", null)
      .execute();
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of page) {
      const r = byId.get(id);
      // Deleted, or saved without its revision yet, since the ids were read.
      if (r === undefined) continue;
      yield { row: r, text: await textOf(r, r.head_revision, r, keys) };
    }
  }
}

/**
 * Takes the owner's personal lock, then refuses a key the key row no longer
 * verifies: a rotation that committed while this write waited replaced it.
 */
async function lockWithKey(
  trx: Tx,
  ownerId: string,
  dek: Buffer,
): Promise<void> {
  await lockPersonalSpace(trx, ownerId);
  if (!(await checkDek(trx, ownerId, dek))) throw new LockedError();
}

/**
 * Refuses `path` when another of the owner's notes has it. The caller holds
 * the personal lock, which makes one personal path write per owner at a time,
 * since no index can see an encrypted path.
 */
async function claimPath(
  trx: Tx,
  ownerId: string,
  keys: TierKeys,
  path: string,
  self?: string,
): Promise<void> {
  for await (const { row, text } of personalHeads(trx, ownerId, keys)) {
    if (text.path === path && row.id !== self) throw new PathTakenError();
  }
}

export async function listNotes(
  trx: Tx,
  actor: Actor,
  target: Target,
  dek?: DekSource,
): Promise<NoteSummary[]> {
  if (!decide(actor, "read", target)) throw new NotFoundError();
  if (target.scope === "personal") {
    const key = keyOf(dek);
    if (key === undefined) return keyMissing(trx, target.ownerId);
    const { ownerId } = target;
    return withKeys(trx, ownerId, key, async (keys) => {
      const notes: NoteSummary[] = [];
      for await (const { row, text } of personalHeads(trx, ownerId, keys)) {
        notes.push(summary(row, text));
      }
      return notes.sort((a, b) => (a.path < b.path ? -1 : 1));
    });
  }
  const rows = await trx
    .selectFrom("app.notes")
    .select(NOTE_COLUMNS)
    .where("scope", "=", target.scope)
    .where(
      "team_id",
      "is not distinct from",
      target.scope === "team" ? target.teamId : null,
    )
    .where("deleted_at", "is", null)
    .orderBy("path")
    .execute();
  return rows.map((r) => summary(r, sharedFields(r)));
}

export async function getNote(
  trx: Tx,
  actor: Actor,
  id: string,
  dek?: DekSource,
): Promise<NoteView> {
  const row = await loadText(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  return view(row, await openText(trx, row, row.head_revision, dek));
}

type PersonalInput = {
  path: string;
  title: string;
  body: string;
  tags?: string[];
  /** Puts a personal note in the Automation folder. FolderOffError while it is off. */
  automation?: true;
};

export async function createNote(
  trx: Tx,
  actor: Actor,
  target: Target,
  input: PersonalInput,
  dek?: DekSource,
): Promise<NoteView> {
  assertOwnKey(dek);
  if (!decide(actor, "read", target)) throw new NotFoundError();
  if (!decide(actor, "write", target)) throw new ForbiddenError();
  if (target.scope === "personal") {
    const key = keyOf(dek);
    if (key === undefined) return keyMissing(trx, target.ownerId);
    return createPersonal(trx, actor, target.ownerId, key, input);
  }
  if (input.automation) {
    throw new Error("Only a personal note goes in the Automation folder");
  }
  const path = normalizePath(input.path);
  const size = sizeOf(input.body);
  const row = await trx
    .insertInto("app.notes")
    .values({
      scope: target.scope,
      team_id: target.scope === "team" ? target.teamId : null,
      path,
      title: input.title,
      head_revision: 1,
      search: searchOf(input.title, input.body),
    })
    .returning(NOTE_COLUMNS)
    .executeTakeFirstOrThrow()
    .catch(pathTaken);
  await insertRevision(trx, actor, row.id, 1, input.body, size);
  return view(row, { ...sharedFields(row), body: input.body });
}

// The id is made here, not by the database, because the ciphertext is bound to it.
async function createPersonal(
  trx: Tx,
  actor: Actor,
  ownerId: string,
  dek: Buffer,
  input: PersonalInput,
): Promise<NoteView> {
  const text = {
    path: normalizePath(input.path),
    title: input.title,
    tags: input.tags ?? [],
    body: input.body,
  };
  sizeOf(text.body);
  await lockWithKey(trx, ownerId, dek);
  return withKeys(trx, ownerId, dek, async (keys) => {
    const tier = input.automation ? "automation" : "standard";
    const key = await keyInto(trx, ownerId, tier, keys);
    await claimPath(trx, ownerId, keys, text.path);
    return insertPersonal(trx, actor, ownerId, tier, key, text);
  });
}

/** The key a note is sealed under when it goes into `tier`. The caller holds the personal lock. */
async function keyInto(
  trx: Tx,
  ownerId: string,
  tier: keyof TierKeys,
  keys: TierKeys,
): Promise<Buffer> {
  const key = keys[tier];
  if (
    key === undefined ||
    (tier === "automation" && !(await folderIsOn(trx, ownerId)))
  ) {
    throw new FolderOffError();
  }
  return key;
}

/** The caller holds the personal lock and has claimed the path. */
async function insertPersonal(
  trx: Tx,
  actor: Actor,
  ownerId: string,
  tier: keyof TierKeys,
  key: Buffer,
  text: PersonalPayload,
): Promise<NoteView> {
  const row = await trx
    .insertInto("app.notes")
    .values({
      id: randomUUID(),
      scope: "personal",
      owner_id: ownerId,
      tier,
      head_revision: 1,
    })
    .returning(NOTE_COLUMNS)
    .executeTakeFirstOrThrow();
  await insertSealed(trx, actor, row, 1, key, text);
  return view(row, text);
}

/**
 * Saves a new revision on top of `baseRevision`. Moving the head first, in one
 * conditional update, takes the row lock, so a concurrent save on the same base
 * finds no row and is stale rather than failing on the revision's key.
 */
export async function updateNote(
  trx: Tx,
  actor: Actor,
  id: string,
  input: {
    baseRevision: number;
    path?: string;
    title?: string;
    body: string;
    tags?: string[];
  },
  dek?: DekSource,
): Promise<NoteView> {
  assertOwnKey(dek);
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const key = requireKey(row, dek);
  if (!decide(actor, "write", targetOf(row))) throw new ForbiddenError();
  const path = input.path === undefined ? undefined : normalizePath(input.path);
  const size = sizeOf(input.body);
  if (key !== undefined) await lockWithKey(trx, String(row.owner_id), key);
  const revision = input.baseRevision + 1;
  const moved = await trx
    .updateTable("app.notes")
    .set({
      head_revision: revision,
      updated_at: sql`now()`,
      ...(key === undefined && {
        ...(path !== undefined && { path }),
        ...(input.title !== undefined && { title: input.title }),
        // A SET expression reads the old row, so an omitted title is the stored one.
        search: searchOf(input.title ?? sql.ref("title"), input.body),
      }),
    })
    .where("id", "=", id)
    .where("head_revision", "=", input.baseRevision)
    .where("deleted_at", "is", null)
    .returning(NOTE_COLUMNS)
    .executeTakeFirst()
    .catch(pathTaken);
  if (moved === undefined) {
    throw new StaleRevisionError(await getNote(trx, actor, id, key));
  }
  if (key === undefined) {
    await insertRevision(trx, actor, id, revision, input.body, size);
    return view(moved, { ...sharedFields(moved), body: input.body });
  }
  const ownerId = String(moved.owner_id);
  // By the tier the update returned: the note may have moved while this waited for the lock.
  return withKeys(trx, ownerId, key, async (keys) => {
    const stored = await trx
      .selectFrom("app.note_revisions")
      .select(["body", "ciphertext", "nonce"])
      .where("note_id", "=", id)
      .where("revision", "=", input.baseRevision)
      .executeTakeFirstOrThrow();
    // Omitted fields are the base revision's, which the head was until the update above.
    const base = await textOf(moved, input.baseRevision, stored, keys);
    const text = {
      path: path ?? base.path,
      title: input.title ?? base.title,
      tags: input.tags ?? base.tags,
      body: input.body,
    };
    if (text.path !== base.path) {
      await claimPath(trx, ownerId, keys, text.path, id);
    }
    await insertSealed(trx, actor, moved, revision, keyFor(moved, keys), text);
    return view(moved, text);
  });
}

/**
 * Moves the actor's own personal note into the Automation folder or out of it:
 * every revision is sealed again under the other key. It adds no revision and
 * leaves the note's time. A note that is there already does not change.
 */
export async function moveNote(
  trx: Tx,
  actor: Actor,
  id: string,
  to: "automation" | "standard",
  dek: DekSource | undefined,
): Promise<NoteView> {
  assertOwnKey(dek);
  const key = keyOf(dek);
  if (key === undefined) throw new NotFoundError();
  const ownerId = actor.userId;
  // Before the note is read, so its tier stays what it is here.
  await lockWithKey(trx, ownerId, key);
  const row = await load(trx, id);
  if (
    row?.scope !== "personal" ||
    row.tier === "vault" ||
    !decide(actor, "read", targetOf(row))
  ) {
    throw new NotFoundError();
  }
  if (!decide(actor, "write", targetOf(row))) throw new ForbiddenError();
  if (row.tier !== to) {
    await withKeys(trx, ownerId, key, async (keys) => {
      const into = await keyInto(trx, ownerId, to, keys);
      await resealRevisions(
        trx,
        ownerId,
        { noteId: id },
        keyFor(row, keys),
        into,
      );
    });
    await trx
      .updateTable("app.notes")
      .set({ tier: to })
      .where("id", "=", id)
      .execute();
  }
  return getNote(trx, actor, id, key);
}

/**
 * Each of an owner's personal notes, by id, with its tier, and its path at the
 * head revision and nonce it was read at. A move gives a new nonce. One import
 * keeps it across its batches, and only while every batch that filled it has
 * committed.
 */
export type PathCache = Map<
  string,
  {
    path: string;
    tier: NoteRow["tier"];
    revision: number;
    nonce: Uint8Array | null;
  }
>;

/**
 * Live notes of each tier in `keys` with their head revision's nonce. A batch
 * that rolled back can leave a revision number another writer then reuses, but
 * not its nonce.
 */
const headNonces = (trx: Tx, keys: TierKeys) =>
  trx
    .selectFrom("app.notes")
    .innerJoin("app.note_revisions", (j) =>
      j
        .onRef("app.note_revisions.note_id", "=", "app.notes.id")
        .onRef("app.note_revisions.revision", "=", "app.notes.head_revision"),
    )
    .select(["id", "head_revision", "nonce"])
    .where("tier", "in", tiersOf(keys))
    .where("deleted_at", "is", null);

const sameNonce = (a: Uint8Array | null, b: Uint8Array | null | undefined) =>
  a !== null && b != null && Buffer.compare(a, b) === 0;

/**
 * Brings `paths` to the owner's live notes, under the personal lock the
 * caller holds: drops a note that is gone or whose head moved, and opens only
 * the heads it does not hold.
 */
async function refreshPaths(
  trx: Tx,
  ownerId: string,
  keys: TierKeys,
  paths: PathCache,
): Promise<void> {
  const live = await headNonces(trx, keys)
    .where("scope", "=", "personal")
    .where("owner_id", "=", ownerId)
    .execute();
  const heads = new Map(live.map((r) => [r.id, r]));
  for (const [id, p] of paths) {
    const head = heads.get(id);
    if (head?.head_revision !== p.revision || !sameNonce(p.nonce, head.nonce)) {
      paths.delete(id);
    }
  }
  const missing = live.filter((r) => !paths.has(r.id)).map((r) => r.id);
  for await (const { row, text } of openHeads(trx, missing, keys)) {
    paths.set(row.id, {
      path: text.path,
      tier: row.tier,
      revision: row.head_revision,
      nonce: heads.get(row.id)?.nonce ?? null,
    });
  }
}

/**
 * Saves each note at its path: a revision on the live note there, else a new
 * note, so a deleted note's path is not revived. A personal batch takes the
 * owner's lock first and checks every path in it against `paths`, which opens
 * only the heads that are new or moved since an earlier batch filled it. A
 * path that a note in the Automation folder has is not saved: `refused` holds it.
 */
export async function saveByPath(
  trx: Tx,
  actor: Actor,
  target: Target,
  notes: { path: string; title: string; body: string }[],
  dek?: DekSource,
  paths: PathCache = new Map(),
): Promise<{ created: number; revised: number; refused: string[] }> {
  assertOwnKey(dek);
  if (!decide(actor, "read", target)) throw new NotFoundError();
  if (!decide(actor, "write", target)) throw new ForbiddenError();
  const counts = { created: 0, revised: 0, refused: [] as string[] };
  if (notes.length === 0) return counts;
  const heads = new Map<
    string,
    { id: string; revision: number; tier?: NoteRow["tier"] }
  >();
  let key: Buffer | undefined;
  if (target.scope === "personal") {
    key = keyOf(dek);
    if (key === undefined) return keyMissing(trx, target.ownerId);
    await lockWithKey(trx, target.ownerId, key);
    await withKeys(trx, target.ownerId, key, (keys) =>
      refreshPaths(trx, target.ownerId, keys, paths),
    );
    for (const [id, p] of paths) heads.set(p.path, { id, ...p });
  } else {
    const live = await trx
      .selectFrom("app.notes")
      .select(["id", "path", "head_revision"])
      .where("scope", "=", target.scope)
      .where(
        "team_id",
        "is not distinct from",
        target.scope === "team" ? target.teamId : null,
      )
      .where("deleted_at", "is", null)
      .where(
        "path",
        "in",
        notes.map((n) => normalizePath(n.path)),
      )
      .execute();
    for (const r of live) {
      heads.set(String(r.path), { id: r.id, revision: r.head_revision });
    }
  }
  const written = new Map<string, string>();
  for (const n of notes) {
    const path = normalizePath(n.path);
    const head = heads.get(path);
    if (head?.tier === "automation") {
      counts.refused.push(path);
      continue;
    }
    let saved: NoteView;
    if (head !== undefined) {
      saved = await updateNote(
        trx,
        actor,
        head.id,
        { baseRevision: head.revision, title: n.title, body: n.body },
        key,
      );
      counts.revised += 1;
    } else if (target.scope === "personal" && key !== undefined) {
      sizeOf(n.body);
      const text = { path, title: n.title, tags: [], body: n.body };
      const { ownerId } = target;
      saved = await insertPersonal(trx, actor, ownerId, "standard", key, text);
      counts.created += 1;
    } else {
      saved = await createNote(trx, actor, target, { ...n, path });
      counts.created += 1;
    }
    heads.set(path, { id: saved.id, revision: saved.revision });
    written.set(saved.id, path);
  }
  if (key !== undefined && written.size > 0) {
    for (const r of await headNonces(trx, { standard: key })
      .where("id", "in", [...written.keys()])
      .execute()) {
      paths.set(r.id, {
        path: written.get(r.id) as string,
        tier: "standard",
        revision: r.head_revision,
        nonce: r.nonce,
      });
    }
  }
  return counts;
}

/**
 * Sets deleted_at. The revisions stay, and the database refuses a restore. A
 * folder note is moved out first: once deleted it cannot be, and would stay
 * open to the server.
 */
export async function deleteNote(
  trx: Tx,
  actor: Actor,
  id: string,
  dek?: DekSource,
): Promise<void> {
  assertOwnKey(dek);
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const key = requireKey(row, dek);
  if (!decide(actor, "write", targetOf(row))) throw new ForbiddenError();
  if (key !== undefined) {
    await lockPersonalSpace(trx, String(row.owner_id));
    // Read again: it may have moved while this waited for the lock.
    if ((await load(trx, id))?.tier === "automation") {
      await moveNote(trx, actor, id, "standard", key);
    }
  }
  await trx
    .updateTable("app.notes")
    .set({ deleted_at: sql`now()` })
    .where("id", "=", id)
    .where("deleted_at", "is", null)
    .execute();
}

export async function listRevisions(
  trx: Tx,
  actor: Actor,
  id: string,
  dek?: DekSource,
): Promise<RevisionView[]> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  requireKey(row, dek);
  const rows = await trx
    .selectFrom("app.note_revisions")
    .select(REVISION_COLUMNS)
    .where("note_id", "=", id)
    .orderBy("revision")
    .execute();
  return rows.map(revisionView);
}

export async function getRevision(
  trx: Tx,
  actor: Actor,
  id: string,
  revision: number,
  dek?: DekSource,
): Promise<RevisionView & { body: string }> {
  const row = await loadText(trx, id, revision);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const { body } = await openText(trx, row, revision, dek);
  return { ...revisionView(row), body };
}

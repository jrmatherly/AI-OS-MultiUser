import { randomUUID } from "node:crypto";
import {
  DecryptError,
  openNote,
  type PersonalPayload,
  sealNote,
} from "../crypto/aead.js";
import { type RawBuilder, sql, type Tx } from "../db/tx.js";
import { checkDek, hasUserKey, lockPersonalSpace } from "../keys/user-keys.js";
import type { Actor } from "../policy/actor.js";
import { decide, type Target } from "../policy/policy.js";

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

export class InvalidPathError extends Error {
  constructor() {
    super(
      "A path is at most 1024 bytes of names joined by /, ends in .md, and has no backslash, no NUL, no .. and no empty or . name",
    );
  }
}

/** A personal list or create without the key, by a user who has set the space up. */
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

export const MAX_BODY_BYTES = 1_048_576;
const MAX_PATH_BYTES = 1024;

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
  "created_at",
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

/**
 * The key, or a getter called only when a personal note needs it, since
 * reading the key refreshes its idle time.
 */
export type DekSource = Buffer | (() => Buffer | undefined);

const keyOf = (dek: DekSource | undefined) =>
  typeof dek === "function" ? dek() : dek;

/** The key a personal note needs. Without one its id answers as a hidden note's does. */
function requireKey(
  row: NoteRow,
  dek: DekSource | undefined,
): Buffer | undefined {
  if (row.scope !== "personal") return undefined;
  if (row.tier !== "standard") throw new NotFoundError();
  const key = keyOf(dek);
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
 * only, opened here under the key, and a shared one as a body only.
 */
function textOf(
  row: NoteRow,
  revision: number,
  r: StoredText,
  dek: Buffer | undefined,
): Promise<PersonalPayload> | PersonalPayload {
  if (row.scope === "personal") {
    if (dek === undefined) throw new NotFoundError();
    if (r.ciphertext === null || r.nonce === null) throw new DecryptError();
    return openNote(dek, aadOf(row, revision), {
      ciphertext: Buffer.from(r.ciphertext),
      nonce: Buffer.from(r.nonce),
    });
  }
  if (r.body === null) throw new Error("A shared revision has no body");
  return { ...sharedFields(row), body: r.body };
}

async function readText(
  trx: Tx,
  row: NoteRow,
  revision: number,
  dek: Buffer | undefined,
): Promise<PersonalPayload> {
  const r = await trx
    .selectFrom("app.note_revisions")
    .select(["body", "ciphertext", "nonce"])
    .where("note_id", "=", row.id)
    .where("revision", "=", revision)
    .executeTakeFirstOrThrow();
  return textOf(row, revision, r, dek);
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

/** The path as stored: NFC, or InvalidPathError. */
export function normalizePath(raw: string): string {
  const path = raw.normalize("NFC");
  const names = path.split("/");
  if (
    !path.endsWith(".md") ||
    Buffer.byteLength(path, "utf8") > MAX_PATH_BYTES ||
    path.includes("..") ||
    path.includes("\\") ||
    path.includes("\u0000") ||
    names.some((n) => n === "" || n === ".")
  ) {
    throw new InvalidPathError();
  }
  return path;
}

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
 * The owner's live notes with their head revision opened, newest first, at
 * most `limit`, a page at a time. It does not decide: every caller does.
 */
export async function* personalHeads(
  trx: Tx,
  ownerId: string,
  dek: Buffer,
  limit?: number,
): AsyncGenerator<{ row: NoteRow; text: PersonalPayload }> {
  let ids = trx
    .selectFrom("app.notes")
    .select("id")
    .where("scope", "=", "personal")
    .where("owner_id", "=", ownerId)
    .where("tier", "=", "standard")
    .where("deleted_at", "is", null)
    .orderBy("updated_at", "desc")
    .orderBy("id");
  if (limit !== undefined) ids = ids.limit(limit);
  yield* openHeads(
    trx,
    (await ids.execute()).map((r) => r.id),
    dek,
  );
}

/** Each of `order` still live, with its head revision opened, a page at a time. */
async function* openHeads(
  trx: Tx,
  order: string[],
  dek: Buffer,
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
      .where("tier", "=", "standard")
      .where("deleted_at", "is", null)
      .execute();
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of page) {
      const r = byId.get(id);
      // Deleted, or saved without its revision yet, since the ids were read.
      if (r === undefined) continue;
      yield { row: r, text: await textOf(r, r.head_revision, r, dek) };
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
  dek: Buffer,
  path: string,
  self?: string,
): Promise<void> {
  for await (const { row, text } of personalHeads(trx, ownerId, dek)) {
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
    const notes: NoteSummary[] = [];
    for await (const { row, text } of personalHeads(trx, target.ownerId, key)) {
      notes.push(summary(row, text));
    }
    return notes.sort((a, b) => (a.path < b.path ? -1 : 1));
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
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const key = requireKey(row, dek);
  return view(row, await readText(trx, row, row.head_revision, key));
}

export async function createNote(
  trx: Tx,
  actor: Actor,
  target: Target,
  input: { path: string; title: string; body: string; tags?: string[] },
  dek?: DekSource,
): Promise<NoteView> {
  if (!decide(actor, "read", target)) throw new NotFoundError();
  if (!decide(actor, "write", target)) throw new ForbiddenError();
  if (target.scope === "personal") {
    const key = keyOf(dek);
    if (key === undefined) return keyMissing(trx, target.ownerId);
    return createPersonal(trx, actor, target.ownerId, key, input);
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
  input: { path: string; title: string; body: string; tags?: string[] },
): Promise<NoteView> {
  const text = {
    path: normalizePath(input.path),
    title: input.title,
    tags: input.tags ?? [],
    body: input.body,
  };
  sizeOf(text.body);
  await lockWithKey(trx, ownerId, dek);
  await claimPath(trx, ownerId, dek, text.path);
  return insertPersonal(trx, actor, ownerId, dek, text);
}

/** The caller holds the personal lock and has claimed the path. */
async function insertPersonal(
  trx: Tx,
  actor: Actor,
  ownerId: string,
  dek: Buffer,
  text: PersonalPayload,
): Promise<NoteView> {
  const row = await trx
    .insertInto("app.notes")
    .values({
      id: randomUUID(),
      scope: "personal",
      owner_id: ownerId,
      tier: "standard",
      head_revision: 1,
    })
    .returning(NOTE_COLUMNS)
    .executeTakeFirstOrThrow();
  await insertSealed(trx, actor, row, 1, dek, text);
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
  // Omitted fields are the base revision's, which the head was until the update above.
  const base = await readText(trx, moved, input.baseRevision, key);
  const text = {
    path: path ?? base.path,
    title: input.title ?? base.title,
    tags: input.tags ?? base.tags,
    body: input.body,
  };
  if (text.path !== base.path) {
    await claimPath(trx, String(moved.owner_id), key, text.path, id);
  }
  await insertSealed(trx, actor, moved, revision, key, text);
  return view(moved, text);
}

/**
 * Each of an owner's personal notes, by id, with its path at the head revision
 * and nonce it was read at. One import keeps it across its batches, and only while
 * every batch that filled it has committed.
 */
export type PathCache = Map<
  string,
  { path: string; revision: number; nonce: Uint8Array | null }
>;

/**
 * Live notes with their head revision's nonce. A batch that rolled back can
 * leave a revision number another writer then reuses, but not its nonce.
 */
const headNonces = (trx: Tx) =>
  trx
    .selectFrom("app.notes")
    .innerJoin("app.note_revisions", (j) =>
      j
        .onRef("app.note_revisions.note_id", "=", "app.notes.id")
        .onRef("app.note_revisions.revision", "=", "app.notes.head_revision"),
    )
    .select(["id", "head_revision", "nonce"])
    .where("tier", "=", "standard")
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
  dek: Buffer,
  paths: PathCache,
): Promise<void> {
  const live = await headNonces(trx)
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
  for await (const { row, text } of openHeads(trx, missing, dek)) {
    paths.set(row.id, {
      path: text.path,
      revision: row.head_revision,
      nonce: heads.get(row.id)?.nonce ?? null,
    });
  }
}

/**
 * Saves each note at its path: a revision on the live note there, else a new
 * note, so a deleted note's path is not revived. A personal batch takes the
 * owner's lock first and checks every path in it against `paths`, which opens
 * only the heads that are new or moved since an earlier batch filled it.
 */
export async function saveByPath(
  trx: Tx,
  actor: Actor,
  target: Target,
  notes: { path: string; title: string; body: string }[],
  dek?: DekSource,
  paths: PathCache = new Map(),
): Promise<{ created: number; revised: number }> {
  if (!decide(actor, "read", target)) throw new NotFoundError();
  if (!decide(actor, "write", target)) throw new ForbiddenError();
  const counts = { created: 0, revised: 0 };
  if (notes.length === 0) return counts;
  const heads = new Map<string, { id: string; revision: number }>();
  let key: Buffer | undefined;
  if (target.scope === "personal") {
    key = keyOf(dek);
    if (key === undefined) return keyMissing(trx, target.ownerId);
    await lockWithKey(trx, target.ownerId, key);
    await refreshPaths(trx, target.ownerId, key, paths);
    for (const [id, p] of paths) {
      heads.set(p.path, { id, revision: p.revision });
    }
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
      saved = await insertPersonal(trx, actor, target.ownerId, key, {
        path,
        title: n.title,
        tags: [],
        body: n.body,
      });
      counts.created += 1;
    } else {
      saved = await createNote(trx, actor, target, { ...n, path });
      counts.created += 1;
    }
    heads.set(path, { id: saved.id, revision: saved.revision });
    written.set(saved.id, path);
  }
  if (key !== undefined) {
    for (const r of await headNonces(trx)
      .where("id", "in", [...written.keys()])
      .execute()) {
      paths.set(r.id, {
        path: written.get(r.id) as string,
        revision: r.head_revision,
        nonce: r.nonce,
      });
    }
  }
  return counts;
}

/** Sets deleted_at. The revisions stay, and the database refuses a restore. */
export async function deleteNote(
  trx: Tx,
  actor: Actor,
  id: string,
  dek?: DekSource,
): Promise<void> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  requireKey(row, dek);
  if (!decide(actor, "write", targetOf(row))) throw new ForbiddenError();
  if (row.scope === "personal") {
    await lockPersonalSpace(trx, String(row.owner_id));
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
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const key = requireKey(row, dek);
  const r = await trx
    .selectFrom("app.note_revisions")
    .select([...REVISION_COLUMNS, "body", "ciphertext", "nonce"])
    .where("note_id", "=", id)
    .where("revision", "=", revision)
    .executeTakeFirst();
  if (r === undefined) throw new NotFoundError();
  return {
    ...revisionView(r),
    body: (await textOf(row, revision, r, key)).body,
  };
}

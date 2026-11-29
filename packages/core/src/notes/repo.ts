import { type RawBuilder, sql, type Tx } from "../db/tx.js";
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

const MAX_BODY_BYTES = 1_048_576;
const MAX_PATH_BYTES = 1024;

const NOTE_COLUMNS = [
  "id",
  "scope",
  "team_id",
  "owner_id",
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
] as const;

type NoteRow = {
  id: string;
  scope: NoteView["scope"];
  team_id: string | null;
  owner_id: string | null;
  path: string | null;
  title: string | null;
  head_revision: number;
  updated_at: Date;
};

/** The live note without its body, or undefined. It does not decide: every caller does, so access holds with row-level security bypassed. */
function load(trx: Tx, id: string): Promise<NoteRow | undefined> {
  return (
    trx
      .selectFrom("app.notes")
      .select(NOTE_COLUMNS)
      .where("id", "=", id)
      .where("deleted_at", "is", null)
      // shortcut: personal notes are ciphertext and not served here, until the personal space reads them.
      .where("scope", "<>", "personal")
      .executeTakeFirst()
  );
}

function targetOf(row: NoteRow): Target {
  if (row.scope === "personal") {
    return { scope: "personal", ownerId: String(row.owner_id) };
  }
  if (row.scope === "team")
    return { scope: "team", teamId: String(row.team_id) };
  return { scope: "org" };
}

// path and title are null only on personal notes, which load never returns.
const summary = (row: NoteRow): NoteSummary => ({
  id: row.id,
  scope: row.scope,
  ...(row.team_id !== null && { teamId: row.team_id }),
  path: row.path ?? "",
  title: row.title ?? "",
  tags: [],
  revision: row.head_revision,
  updatedAt: row.updated_at.toISOString(),
});

const revisionView = (r: {
  revision: number;
  author_id: string;
  created_at: Date;
  size: number;
}): RevisionView => ({
  revision: r.revision,
  authorId: r.author_id,
  createdAt: r.created_at.toISOString(),
  size: r.size,
});

function normalizePath(raw: string): string {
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

/** UTF-8 bytes, which is also the revision's stored size. */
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
    .values({ note_id: noteId, revision, author_id: actor.userId, body, size })
    .execute();

export async function listNotes(
  trx: Tx,
  actor: Actor,
  target: Target,
): Promise<NoteSummary[]> {
  if (target.scope === "personal" || !decide(actor, "read", target)) {
    throw new NotFoundError();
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
  return rows.map(summary);
}

export async function getNote(
  trx: Tx,
  actor: Actor,
  id: string,
): Promise<NoteView> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const head = await trx
    .selectFrom("app.note_revisions")
    .select("body")
    .where("note_id", "=", id)
    .where("revision", "=", row.head_revision)
    .executeTakeFirstOrThrow();
  return { ...summary(row), body: head.body ?? "" };
}

export async function createNote(
  trx: Tx,
  actor: Actor,
  target: Target,
  input: { path: string; title: string; body: string; tags?: string[] },
): Promise<NoteView> {
  if (target.scope === "personal" || !decide(actor, "read", target)) {
    throw new NotFoundError();
  }
  if (!decide(actor, "write", target)) throw new ForbiddenError();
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
  return { ...summary(row), body: input.body };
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
): Promise<NoteView> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  if (!decide(actor, "write", targetOf(row))) throw new ForbiddenError();
  const path = input.path === undefined ? undefined : normalizePath(input.path);
  const size = sizeOf(input.body);
  const revision = input.baseRevision + 1;
  const moved = await trx
    .updateTable("app.notes")
    .set({
      head_revision: revision,
      updated_at: sql`now()`,
      ...(path !== undefined && { path }),
      ...(input.title !== undefined && { title: input.title }),
      // A SET expression reads the old row, so an omitted title is the stored one.
      search: searchOf(input.title ?? sql.ref("title"), input.body),
    })
    .where("id", "=", id)
    .where("head_revision", "=", input.baseRevision)
    .where("deleted_at", "is", null)
    .returning(NOTE_COLUMNS)
    .executeTakeFirst()
    .catch(pathTaken);
  if (moved === undefined) {
    throw new StaleRevisionError(await getNote(trx, actor, id));
  }
  await insertRevision(trx, actor, id, revision, input.body, size);
  return { ...summary(moved), body: input.body };
}

/** Sets deleted_at. The revisions stay, and the database refuses a restore. */
export async function deleteNote(
  trx: Tx,
  actor: Actor,
  id: string,
): Promise<void> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  if (!decide(actor, "write", targetOf(row))) throw new ForbiddenError();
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
): Promise<RevisionView[]> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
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
): Promise<RevisionView & { body: string }> {
  const row = await load(trx, id);
  if (row === undefined || !decide(actor, "read", targetOf(row))) {
    throw new NotFoundError();
  }
  const r = await trx
    .selectFrom("app.note_revisions")
    .select([...REVISION_COLUMNS, "body"])
    .where("note_id", "=", id)
    .where("revision", "=", revision)
    .executeTakeFirst();
  if (r === undefined) throw new NotFoundError();
  return { ...revisionView(r), body: r.body ?? "" };
}

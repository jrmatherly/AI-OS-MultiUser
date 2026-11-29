import { strToU8, zipSync } from "fflate";
import { sql, type Tx } from "../db/tx.js";
import { confirmKey } from "../keys/user-keys.js";
import { NotFoundError, personalHeads } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import { decide, type Target } from "../policy/policy.js";
import { MAX_IMPORT_BYTES, MAX_IMPORT_FILES, titleOf } from "./import.js";

/** Past what an import takes, so the export could not be imported again. */
export class ExportTooLargeError extends Error {
  constructor() {
    super("An export is at most 5,000 notes and 50 MiB of text");
  }
}

/**
 * The file an import reads back as `title` and `body` at `path`. A title the
 * import would not derive goes first as front matter, which then stays in the
 * imported body. Front matter holds one line, so a title with a line break
 * goes without it and comes back as derived.
 */
function fileOf(path: string, title: string, body: string): Uint8Array {
  const plain = titleOf(path, body) === title || /[\r\n]/.test(title);
  return strToU8(plain ? body : `---\ntitle: "${title}"\n---\n${body}`);
}

/**
 * The scope's live notes at their head revisions, as a zip of Markdown files
 * built in memory, and how many. A personal export needs the key itself, not
 * the session's, and holds the owner's lock throughout, so a rotation cannot
 * commit between its pages.
 */
export async function exportScope(
  trx: Tx,
  actor: Actor,
  target: Target,
  dek?: Buffer,
): Promise<{ zip: Uint8Array<ArrayBuffer>; count: number }> {
  if (!decide(actor, "read", target)) throw new NotFoundError();
  const files: Record<string, Uint8Array> = {};
  let count = 0;
  let size = 0;
  const add = (path: string, title: string, body: string) => {
    count += 1;
    size += Buffer.byteLength(body, "utf8");
    if (count > MAX_IMPORT_FILES || size > MAX_IMPORT_BYTES) {
      throw new ExportTooLargeError();
    }
    files[path] = fileOf(path, title, body);
  };
  if (target.scope === "personal") {
    const key = dek ?? Buffer.alloc(0);
    await confirmKey(trx, target.ownerId, key);
    for await (const { text } of personalHeads(trx, target.ownerId, key)) {
      add(text.path, text.title, text.body);
    }
  } else {
    const heads = sql`
      from app.notes n
      join app.note_revisions r on r.note_id = n.id and r.revision = n.head_revision
      where n.scope = ${target.scope} and n.deleted_at is null
        and n.team_id is not distinct from ${target.scope === "team" ? target.teamId : null}`;
    // A shared revision's size is its body's UTF-8 bytes, so the bound holds before any body is read.
    const total = (
      await sql<{ n: number; size: number }>`
        select count(*)::int as n, coalesce(sum(r.size), 0)::float8 as size ${heads}`.execute(
        trx,
      )
    ).rows[0] ?? { n: 0, size: 0 };
    if (total.n > MAX_IMPORT_FILES || total.size > MAX_IMPORT_BYTES) {
      throw new ExportTooLargeError();
    }
    const rows = await sql<{ path: string; title: string; body: string }>`
      select n.path, n.title, r.body ${heads} order by n.path`.execute(trx);
    for (const r of rows.rows) add(r.path, r.title, r.body);
  }
  // Stored, not compressed: compressing 50 MiB holds the event loop for over a second.
  return { zip: zipSync(files, { level: 0 }), count };
}

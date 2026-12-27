import { DecryptError, resealNote } from "../crypto/aead.js";
import { sql, type Tx } from "../db/tx.js";

const REVISION_PAGE = 20;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

/**
 * Seals the owner's personal revisions that `which` names again, from one key
 * to the other, deleted notes and history included. Call it under their
 * personal lock. A revision that does not open under `from` throws
 * DecryptError, and the caller's transaction rolls back.
 */
export async function resealRevisions(
  trx: Tx,
  ownerId: string,
  which: { tier: "standard" | "automation" } | { noteId: string },
  from: Buffer,
  to: Buffer,
): Promise<void> {
  const named =
    "tier" in which
      ? sql`n.tier = ${which.tier}`
      : sql`n.id = ${which.noteId} and n.tier in ('standard', 'automation')`;
  // A page at a time, so memory stays bounded: one revision can be 1 MiB.
  const pageAfter = async (noteId: string, revision: number) =>
    (
      await sql<{
        note_id: string;
        revision: number;
        ciphertext: Uint8Array | null;
        nonce: Uint8Array | null;
      }>`
        select r.note_id, r.revision, r.ciphertext, r.nonce
        from app.note_revisions r join app.notes n on n.id = r.note_id
        where n.scope = 'personal' and n.owner_id = ${ownerId} and ${named}
          and (r.note_id, r.revision) > (${noteId}::uuid, ${revision}::int)
        order by r.note_id, r.revision limit ${REVISION_PAGE}`.execute(trx)
    ).rows;
  for (let page = await pageAfter(NIL_UUID, 0); page.length > 0; ) {
    for (const r of page) {
      if (r.ciphertext === null || r.nonce === null) throw new DecryptError();
      const { ciphertext, nonce } = await resealNote(
        from,
        to,
        { ownerId, noteId: r.note_id, revision: r.revision },
        { ciphertext: Buffer.from(r.ciphertext), nonce: Buffer.from(r.nonce) },
      );
      const updated = await sql`
        update app.note_revisions set ciphertext = ${ciphertext}, nonce = ${nonce}
        where note_id = ${r.note_id} and revision = ${r.revision}
        returning revision`.execute(trx);
      if (updated.rows.length === 0) {
        throw new Error("A revision was not re-sealed");
      }
    }
    const last = page[page.length - 1] as (typeof page)[number];
    page = await pageAfter(last.note_id, last.revision);
  }
}

import { randomBytes } from "node:crypto";
import { sql, type Tx } from "../db/tx.js";
import { folderIsOn, ownFolderKey, saveFolderKey } from "../keys/folder-key.js";
import { confirmKey, lockPersonalSpace } from "../keys/user-keys.js";

/**
 * Gives the server its copy of the folder's key, for the current `dek` only
 * (see confirmKey). The key is made once, so notes sealed before an off still
 * open. Resolves with whether the folder was off.
 */
export async function turnFolderOn(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  dek: Buffer,
): Promise<boolean> {
  await confirmKey(trx, userId, dek);
  if (await folderIsOn(trx, userId)) return false;
  const key = (await ownFolderKey(trx, userId, dek)) ?? randomBytes(32);
  try {
    await saveFolderKey(trx, pepper, userId, dek, key, true);
  } finally {
    key.fill(0);
  }
  return true;
}

/** Deletes the server's copy, which needs no key. Resolves with whether the folder was on. */
export async function turnFolderOff(trx: Tx, userId: string): Promise<boolean> {
  await lockPersonalSpace(trx, userId);
  const r = await sql`
    update app.automation_keys set server = null
    where user_id = ${userId} and server is not null returning user_id`.execute(
    trx,
  );
  return r.rows.length > 0;
}

/** Whether the server has a copy of the folder's key, and whether no live note is in the folder. */
export async function folderStored(
  trx: Tx,
  userId: string,
): Promise<{ key: boolean; empty: boolean }> {
  const r = await sql<{ key: boolean; empty: boolean }>`
    select
      exists (select 1 from app.automation_keys
        where user_id = ${userId} and server is not null) as key,
      not exists (select 1 from app.notes
        where scope = 'personal' and owner_id = ${userId}
          and tier = 'automation' and deleted_at is null) as empty`.execute(
    trx,
  );
  return r.rows[0] ?? { key: false, empty: true };
}

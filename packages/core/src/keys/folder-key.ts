import { open, seal } from "../crypto/aead.js";
import { pepperUnwrap, pepperWrap } from "../crypto/pepper.js";
import type { Tx } from "../db/tx.js";

const ownContext = (userId: string) =>
  Buffer.from(`automation-key:own:v1:${userId}`);
const serverContext = (userId: string) => `automation-key:v1:${userId}`;

/** The key of the person's Automation folder, opened with their own. Undefined when they never turned it on. */
export async function ownFolderKey(
  trx: Tx,
  userId: string,
  dek: Buffer,
): Promise<Buffer | undefined> {
  const row = await trx
    .selectFrom("app.automation_keys")
    .select(["own", "own_nonce"])
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return (
    row &&
    open(
      dek,
      { ciphertext: Buffer.from(row.own), nonce: Buffer.from(row.own_nonce) },
      ownContext(userId),
    )
  );
}

/** The same key from the server's copy. Undefined while the folder is off. */
export async function serverFolderKey(
  trx: Tx,
  pepper: Buffer,
  userId: string,
): Promise<Buffer | undefined> {
  const row = await trx
    .selectFrom("app.automation_keys")
    .select("server")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  if (!row?.server) return undefined;
  return pepperUnwrap(pepper, serverContext(userId), Buffer.from(row.server));
}

/** Whether the server has its copy, which is what "on" means. */
export async function folderIsOn(trx: Tx, userId: string): Promise<boolean> {
  const row = await trx
    .selectFrom("app.automation_keys")
    .select("user_id")
    .where("user_id", "=", userId)
    .where("server", "is not", null)
    .executeTakeFirst();
  return row !== undefined;
}

/** Stores `key` in both copies, or in the person's alone unless `on`. Call it under their personal lock. */
export async function saveFolderKey(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  dek: Buffer,
  key: Buffer,
  on: boolean,
): Promise<void> {
  const own = await seal(dek, key, ownContext(userId));
  const copies = {
    own: own.ciphertext,
    own_nonce: own.nonce,
    server: on ? await pepperWrap(pepper, serverContext(userId), key) : null,
  };
  await trx
    .insertInto("app.automation_keys")
    .values({ user_id: userId, ...copies })
    .onConflict((c) => c.column("user_id").doUpdateSet(copies))
    .execute();
}

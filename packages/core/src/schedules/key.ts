import { randomBytes } from "node:crypto";
import { DecryptError } from "../crypto/aead.js";
import { pepperUnwrap, pepperWrap } from "../crypto/pepper.js";
import type { Tx } from "../db/tx.js";

const context = (userId: string) => `schedule-key:v1:${userId}`;

async function stored(
  trx: Tx,
  pepper: Buffer,
  userId: string,
): Promise<Buffer | undefined> {
  const row = await trx
    .selectFrom("app.schedule_keys")
    .select("wrapped")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return row && pepperUnwrap(pepper, context(userId), Buffer.from(row.wrapped));
}

/** The key that seals the person's schedules and first answers. DecryptError when they have none. */
export async function scheduleKey(
  trx: Tx,
  pepper: Buffer,
  userId: string,
): Promise<Buffer> {
  const key = await stored(trx, pepper, userId);
  if (key === undefined) throw new DecryptError();
  return key;
}

/** The same, made at the person's first schedule. Call it under their schedule lock. */
export async function ensureScheduleKey(
  trx: Tx,
  pepper: Buffer,
  userId: string,
): Promise<Buffer> {
  const found = await stored(trx, pepper, userId);
  if (found !== undefined) return found;
  const key = randomBytes(32);
  const wrapped = await pepperWrap(pepper, context(userId), key);
  await trx
    .insertInto("app.schedule_keys")
    .values({ user_id: userId, wrapped })
    .execute();
  return key;
}

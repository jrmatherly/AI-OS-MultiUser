import { DecryptError, open, seal } from "../crypto/aead.js";
import type { Tx } from "../db/tx.js";

type Row = { sealed: Uint8Array; nonce: Uint8Array };

// A second answer opens only in its own run's row, and not as a first one.
const aad = (userId: string, runId: string) =>
  Buffer.from(`schedule-answer:own:v1:${userId}:${runId}`, "utf8");

async function sealBytes(
  dek: Buffer,
  userId: string,
  runId: string,
  answer: Buffer,
): Promise<{ sealed: Buffer; nonce: Buffer }> {
  const { ciphertext, nonce } = await seal(dek, answer, aad(userId, runId));
  return { sealed: ciphertext, nonce };
}

const openBytes = (dek: Buffer, userId: string, runId: string, row: Row) =>
  open(
    dek,
    { ciphertext: Buffer.from(row.sealed), nonce: Buffer.from(row.nonce) },
    aad(userId, runId),
  );

/** Seals a second answer under the person's own key. */
export const sealOwn = (
  dek: Buffer,
  userId: string,
  runId: string,
  answer: string,
): Promise<{ sealed: Buffer; nonce: Buffer }> =>
  sealBytes(dek, userId, runId, Buffer.from(answer, "utf8"));

export async function openOwn(
  dek: Buffer,
  userId: string,
  runId: string,
  row: Row,
): Promise<string> {
  return (await openBytes(dek, userId, runId, row)).toString("utf8");
}

/**
 * Seals each second answer again, and empties one that does not open. Locks the
 * person's schedules by id first, and nothing when they have no second answer.
 * Call it under their personal lock, before any folder key changes.
 */
export async function resealOwnAnswers(
  trx: Tx,
  userId: string,
  from: Buffer,
  to: Buffer,
): Promise<void> {
  const answers = trx
    .selectFrom("app.schedule_runs")
    .select("id")
    .where("user_id", "=", userId)
    .where("kind", "=", "finish")
    .where("sealed", "is not", null);
  await trx
    .selectFrom("app.schedules")
    .select("id")
    .where("user_id", "=", userId)
    .where((eb) => eb.exists(answers))
    .orderBy("id")
    .forUpdate()
    .execute();
  // Read after the locks, since a sweep may have emptied some meanwhile. One
  // text at a time, so memory stays bounded.
  for (const { id } of await answers.orderBy("id").execute()) {
    const row = await trx
      .selectFrom("app.schedule_runs")
      .select(["sealed", "nonce"])
      .where("id", "=", id)
      .$narrowType<Row>()
      .executeTakeFirstOrThrow();
    const again = await reseal(from, to, userId, id, row);
    await trx
      .updateTable("app.schedule_runs")
      .set(again ?? { sealed: null, nonce: null })
      .where("id", "=", id)
      .execute();
  }
}

/** Undefined for an answer that does not open under `from`. */
async function reseal(
  from: Buffer,
  to: Buffer,
  userId: string,
  runId: string,
  row: Row,
): Promise<Row | undefined> {
  let plain: Buffer;
  try {
    plain = await openBytes(from, userId, runId, row);
  } catch (e) {
    if (e instanceof DecryptError) return undefined;
    throw e;
  }
  try {
    return await sealBytes(to, userId, runId, plain);
  } finally {
    plain.fill(0);
  }
}

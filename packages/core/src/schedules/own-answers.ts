import {
  DecryptError,
  open,
  reseal,
  type Sealed,
  seal,
} from "../crypto/aead.js";
import type { Tx } from "../db/tx.js";

type Row = { sealed: Uint8Array; nonce: Uint8Array };

// A second answer opens only in its own run's row, and not as a first one.
const aad = (userId: string, runId: string) =>
  Buffer.from(`schedule-answer:own:v1:${userId}:${runId}`, "utf8");

const sealedOf = (row: Row): Sealed => ({
  ciphertext: Buffer.from(row.sealed),
  nonce: Buffer.from(row.nonce),
});

/** Seals a second answer under the person's own key. */
export async function sealOwn(
  dek: Buffer,
  userId: string,
  runId: string,
  answer: string,
): Promise<{ sealed: Buffer; nonce: Buffer }> {
  const { ciphertext, nonce } = await seal(
    dek,
    Buffer.from(answer, "utf8"),
    aad(userId, runId),
  );
  return { sealed: ciphertext, nonce };
}

export async function openOwn(
  dek: Buffer,
  userId: string,
  runId: string,
  row: Row,
): Promise<string> {
  const text = await open(dek, sealedOf(row), aad(userId, runId));
  return text.toString("utf8");
}

/**
 * Seals each second answer again and empties one that does not open. Resolves
 * with how many it emptied. Locks the person's schedules by id first, and
 * nothing when they have no second answer. Call it under their personal lock,
 * before the folder key's row changes.
 */
export async function resealOwnAnswers(
  trx: Tx,
  userId: string,
  from: Buffer,
  to: Buffer,
): Promise<number> {
  let emptied = 0;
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
    const again = await reseal(from, to, sealedOf(row), aad(userId, id)).catch(
      (e: unknown) => {
        if (!(e instanceof DecryptError)) throw e;
        emptied += 1;
        return null;
      },
    );
    await trx
      .updateTable("app.schedule_runs")
      .set({ sealed: again?.ciphertext ?? null, nonce: again?.nonce ?? null })
      .where("id", "=", id)
      .execute();
  }
  return emptied;
}

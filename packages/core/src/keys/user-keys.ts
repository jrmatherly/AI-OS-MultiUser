import { createHash, timingSafeEqual } from "node:crypto";
import { DecryptError, open, seal } from "../crypto/aead.js";
import { pepperUnwrap, pepperWrap } from "../crypto/pepper.js";
import { sql, type Tx } from "../db/tx.js";
import type { KdfParams } from "./kdf-params.js";

/** The proof does not match, or there is no such code: the two look the same. */
export class RecoveryProofError extends Error {
  constructor() {
    super("The recovery code is not valid");
  }
}

export class RecoveryUsedError extends Error {
  constructor() {
    super("The recovery code has already been used");
  }
}

/** The user has no stored key, or the caller may not see it. */
export class NoUserKeyError extends Error {
  constructor() {
    super("No personal key is set up");
  }
}

type Wrap = { clientWrappedDek: Buffer; kdfSalt: Buffer; kdfParams: KdfParams };

const VERIFIER = Buffer.from("aios-key-check-v1");
const RECOVERY_CODES = 8;

/** The fixed verifier plaintext sealed under `dek`, for `saveUserKey`. */
export async function sealVerifier(
  dek: Buffer,
): Promise<{ verifier: Buffer; verifierNonce: Buffer }> {
  const { ciphertext, nonce } = await seal(dek, VERIFIER);
  return { verifier: ciphertext, verifierNonce: nonce };
}

// The row and purpose each pepper wrap is bound to.
const keyContext = (userId: string) => `user_keys\n${userId}`;
const recoveryContext = (userId: string, idx: number) =>
  `recovery_codes\n${userId}\n${idx}`;

const positiveInt = (n: number) => Number.isSafeInteger(n) && n > 0;

// Argon2id strength floors are the route's to enforce.
function checkWrap({ kdfSalt, kdfParams: p }: Wrap): void {
  if (kdfSalt.length < 16) {
    throw new RangeError("A KDF salt must be at least 16 bytes");
  }
  if (![p.memoryKiB, p.iterations, p.parallelism].every(positiveInt)) {
    throw new RangeError("KDF parameters must be positive integers");
  }
}

// Only the three known fields reach the database.
const paramsJson = ({ memoryKiB, iterations, parallelism }: KdfParams) =>
  JSON.stringify({ memoryKiB, iterations, parallelism });

/** Stores a new user's key material. Each wrapped key is wrapped again under the pepper. */
export async function saveUserKey(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: Wrap & {
    verifier: Buffer;
    verifierNonce: Buffer;
    recovery: { wrappedDek: Buffer; proofHash: Buffer }[];
  },
): Promise<void> {
  checkWrap(input);
  if (input.verifierNonce.length !== 12) {
    throw new RangeError("A verifier nonce must be 12 bytes");
  }
  if (input.recovery.length !== RECOVERY_CODES) {
    throw new RangeError("There must be exactly 8 recovery codes");
  }
  if (input.recovery.some((r) => r.proofHash.length !== 32)) {
    throw new RangeError("A recovery proof hash must be 32 bytes");
  }
  await sql`
    insert into app.user_keys (user_id, wrapped_dek, kdf_salt, kdf_params, verifier, verifier_nonce)
    values (${userId}, ${await pepperWrap(pepper, keyContext(userId), input.clientWrappedDek)}, ${input.kdfSalt},
      ${paramsJson(input.kdfParams)}::jsonb, ${input.verifier}, ${input.verifierNonce})`.execute(
    trx,
  );
  for (const [idx, r] of input.recovery.entries()) {
    await sql`
      insert into app.recovery_codes (user_id, idx, wrapped_dek, proof_hash)
      values (${userId}, ${idx}, ${await pepperWrap(pepper, recoveryContext(userId, idx), r.wrappedDek)}, ${r.proofHash})`.execute(
      trx,
    );
  }
}

/** Rewraps after a passphrase change. Throws NoUserKeyError when no row is updated. */
export async function replaceUserKeyWrap(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: Wrap,
): Promise<void> {
  checkWrap(input);
  const r = await sql`
    update app.user_keys set wrapped_dek = ${await pepperWrap(pepper, keyContext(userId), input.clientWrappedDek)},
      kdf_salt = ${input.kdfSalt}, kdf_params = ${paramsJson(input.kdfParams)}::jsonb,
      rotated_at = now()
    where user_id = ${userId} returning user_id`.execute(trx);
  if (r.rows.length === 0) throw new NoUserKeyError();
}

/**
 * The user's key material, or null when the caller may not see a row. Throws
 * DecryptError when the stored wrap does not open for this user's key row.
 */
export async function loadKeyMaterial(
  trx: Tx,
  pepper: Buffer,
  userId: string,
): Promise<Wrap | null> {
  const row = (
    await sql<{
      wrapped_dek: Uint8Array;
      kdf_salt: Uint8Array;
      kdf_params: string;
    }>`
      select wrapped_dek, kdf_salt, kdf_params::text as kdf_params
      from app.user_keys where user_id = ${userId}`.execute(trx)
  ).rows[0];
  if (row === undefined) return null;
  return {
    clientWrappedDek: await pepperUnwrap(
      pepper,
      keyContext(userId),
      Buffer.from(row.wrapped_dek),
    ),
    kdfSalt: Buffer.from(row.kdf_salt),
    kdfParams: JSON.parse(row.kdf_params),
  };
}

/** Whether `dek` opens the user's verifier. False when there is no row. */
export async function checkDek(
  trx: Tx,
  userId: string,
  dek: Buffer,
): Promise<boolean> {
  if (dek.length !== 32) return false;
  const row = (
    await sql<{ verifier: Uint8Array; verifier_nonce: Uint8Array }>`
      select verifier, verifier_nonce from app.user_keys
      where user_id = ${userId}`.execute(trx)
  ).rows[0];
  if (row === undefined) return false;
  try {
    const plain = await open(dek, {
      ciphertext: Buffer.from(row.verifier),
      nonce: Buffer.from(row.verifier_nonce),
    });
    return plain.length === VERIFIER.length && timingSafeEqual(plain, VERIFIER);
  } catch (e) {
    if (e instanceof DecryptError) return false;
    throw e;
  }
}

/**
 * Marks code `index` used and returns its wrapped key, only for the proof whose
 * SHA-256 is stored. A wrong proof writes nothing, so a session alone cannot
 * burn a user's codes. The conditional update decides a race between two takes.
 * Throws DecryptError, using no code, when the wrap does not open for this row.
 */
export async function takeRecoveryWrap(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  index: number,
  proof: Buffer,
): Promise<Buffer> {
  if (!Number.isSafeInteger(index)) throw new RecoveryProofError();
  const stored = (
    await sql<{ proof_hash: Uint8Array; wrapped_dek: Uint8Array }>`
      select proof_hash, wrapped_dek from app.recovery_codes
      where user_id = ${userId} and idx = ${index}`.execute(trx)
  ).rows[0];
  const hash = createHash("sha256").update(proof).digest();
  // The table holds 32-byte hashes only, so the lengths match.
  if (stored === undefined || !timingSafeEqual(hash, stored.proof_hash)) {
    throw new RecoveryProofError();
  }
  // Unwrapped before the update, so a wrap that fails to open uses no code.
  const wrap = await pepperUnwrap(
    pepper,
    recoveryContext(userId, index),
    Buffer.from(stored.wrapped_dek),
  );
  const used = await sql`
    update app.recovery_codes set used_at = now()
    where user_id = ${userId} and idx = ${index} and used_at is null
    returning idx`.execute(trx);
  if (used.rows.length === 0) throw new RecoveryUsedError();
  return wrap;
}

/** Whether the user has set up a personal key. False too when the caller may not see the row. */
export async function hasUserKey(trx: Tx, userId: string): Promise<boolean> {
  const r = await sql`
    select 1 from app.user_keys where user_id = ${userId}`.execute(trx);
  return r.rows.length > 0;
}

export async function remainingRecoveryCodes(
  trx: Tx,
  userId: string,
): Promise<number> {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from app.recovery_codes
    where user_id = ${userId} and used_at is null`.execute(trx);
  return r.rows[0]?.n ?? 0;
}

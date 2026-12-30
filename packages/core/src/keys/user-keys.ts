import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { DecryptError, open, seal } from "../crypto/aead.js";
import { pepperUnwrap, pepperWrap } from "../crypto/pepper.js";
import { sql, type Tx } from "../db/tx.js";
import { resealOwnAnswers } from "../schedules/own-answers.js";
import { folderIsOn, ownFolderKey, saveFolderKey } from "./folder-key.js";
import type { KdfParams } from "./kdf-params.js";
import { resealRevisions } from "./reseal.js";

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
    super("The personal space is not set up");
  }
}

/** The key does not open the user's verifier. */
export class WrongKeyError extends Error {
  constructor() {
    super("This key does not open your personal space");
  }
}

/** Another request held the owner's personal lock for longer than a request waits. */
export class PersonalBusyError extends Error {
  constructor() {
    super("The personal space is busy. Try again shortly.");
  }
}

/** The caller is not an owner or admin. Its message is an unknown route's. */
export class PurgeNotAllowedError extends Error {
  constructor() {
    super("Not found");
  }
}

export class StillAMemberError extends Error {
  constructor() {
    super("This user is still a member. Remove them first.");
  }
}

type Wrap = { clientWrappedDek: Buffer; kdfSalt: Buffer; kdfParams: KdfParams };
type Recovery = { wrappedDek: Buffer; proofHash: Buffer }[];

const VERIFIER = Buffer.from("aios-key-check-v1");
const RECOVERY_CODES = 8;

// Arbitrary, distinct from the audit and migration lock keys.
const PERSONAL_LOCK = 7_301_016;
// Bounds the wait, so requests queued behind a long rotation give their
// connections back instead of holding the pool for everyone.
const PERSONAL_LOCK_WAIT = "3s";

/**
 * Takes the owner's personal-space lock, held to commit. Every personal write
 * and key change takes it first, so they run one at a time per owner. Throws
 * PersonalBusyError when another holder keeps it past the wait.
 */
export async function lockPersonalSpace(
  trx: Tx,
  userId: string,
): Promise<void> {
  await sql`select set_config('lock_timeout', ${PERSONAL_LOCK_WAIT}, true)`.execute(
    trx,
  );
  try {
    await sql`select pg_advisory_xact_lock(${PERSONAL_LOCK}, hashtext(${userId}))`.execute(
      trx,
    );
  } catch (e) {
    // lock_not_available: the wait ran out. The database's text stays here.
    if ((e as { code?: unknown }).code === "55P03") {
      throw new PersonalBusyError();
    }
    throw e;
  }
  // The deployment's own setting again, so the caller's later waits are not cut short.
  await sql`set local lock_timeout to default`.execute(trx);
}

/**
 * Takes the personal lock, then refuses `dek` unless it opens the user's
 * verifier: NoUserKeyError when there is no key row, WrongKeyError otherwise.
 * A session alone (an administrator after a password reset) gets no further.
 */
export async function confirmKey(
  trx: Tx,
  userId: string,
  dek: Buffer,
): Promise<void> {
  await lockPersonalSpace(trx, userId);
  if (await checkDek(trx, userId, dek)) return;
  throw (await hasUserKey(trx, userId))
    ? new WrongKeyError()
    : new NoUserKeyError();
}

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

type Verifier = { verifier: Buffer; verifierNonce: Buffer };

function checkKeyInput(input: Wrap & Verifier & { recovery: Recovery }): void {
  checkWrap(input);
  if (input.verifierNonce.length !== 12) {
    throw new RangeError("A verifier nonce must be 12 bytes");
  }
  checkRecovery(input.recovery);
}

function checkRecovery(recovery: Recovery): void {
  if (recovery.length !== RECOVERY_CODES) {
    throw new RangeError("There must be exactly 8 recovery codes");
  }
  if (recovery.some((r) => r.proofHash.length !== 32)) {
    throw new RangeError("A recovery proof hash must be 32 bytes");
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
  input: Wrap & Verifier & { recovery: Recovery },
): Promise<void> {
  checkKeyInput(input);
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

/** Rewraps after a passphrase change, for the current `dek` only (see confirmKey). */
export async function replaceUserKeyWrap(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: Wrap & { dek: Buffer },
): Promise<void> {
  checkWrap(input);
  await confirmKey(trx, userId, input.dek);
  await writeWrap(trx, pepper, userId, input);
}

async function writeWrap(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: Wrap,
): Promise<void> {
  const r = await sql`
    update app.user_keys set wrapped_dek = ${await pepperWrap(pepper, keyContext(userId), input.clientWrappedDek)},
      kdf_salt = ${input.kdfSalt}, kdf_params = ${paramsJson(input.kdfParams)}::jsonb,
      rotated_at = now()
    where user_id = ${userId} returning user_id`.execute(trx);
  if (r.rows.length === 0) throw new NoUserKeyError();
}

/** Replaces all 8 recovery codes in place, each unused again, for the current `dek` only (see confirmKey). */
export async function replaceRecoveryCodes(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: { dek: Buffer; recovery: Recovery },
): Promise<void> {
  checkRecovery(input.recovery);
  await confirmKey(trx, userId, input.dek);
  await writeRecovery(trx, pepper, userId, input.recovery);
}

async function writeRecovery(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  recovery: Recovery,
): Promise<void> {
  for (const [idx, r] of recovery.entries()) {
    const updated = await sql`
      update app.recovery_codes
      set wrapped_dek = ${await pepperWrap(pepper, recoveryContext(userId, idx), r.wrappedDek)},
        proof_hash = ${r.proofHash}, used_at = null
      where user_id = ${userId} and idx = ${idx} returning idx`.execute(trx);
    if (updated.rows.length === 0) throw new NoUserKeyError();
  }
}

/**
 * For the current `dek` only (see confirmKey): re-seals every revision of
 * every one of the owner's personal notes, deleted notes and history
 * included, under `newDek`, and those of the Automation folder under a new
 * folder key, since the old one opens with the old `dek`. The second answers of
 * their schedules are re-sealed too. Then replaces the key row's wrap and
 * verifier and all 8 recovery codes. A revision that does not open under its
 * key throws DecryptError, and the caller's transaction rolls back. An answer
 * that does not open is emptied, and it resolves with how many were.
 */
export async function rotateUserKey(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: Wrap & Verifier & { dek: Buffer; newDek: Buffer; recovery: Recovery },
): Promise<number> {
  checkKeyInput(input);
  if (input.newDek.length !== 32 || input.newDek.equals(input.dek)) {
    throw new RangeError("The new key must be 32 bytes and not the old one");
  }
  if (!(await opensVerifier(input.newDek, input))) {
    throw new RangeError("The verifier must open under the new key");
  }
  await confirmKey(trx, userId, input.dek);
  await resealRevisions(
    trx,
    userId,
    { tier: "standard" },
    input.dek,
    input.newDek,
  );
  let emptied: number;
  const folderKey = await resealFolder(trx, userId, input.dek);
  try {
    // Locks their schedules, so after every note, which take longest, and before
    // the folder key's row, which a clear and the sweep change under the same locks.
    emptied = await resealOwnAnswers(trx, userId, input.dek, input.newDek);
    if (folderKey !== undefined) {
      const on = await folderIsOn(trx, userId);
      await saveFolderKey(trx, pepper, userId, input.newDek, folderKey, on);
    }
  } finally {
    folderKey?.fill(0);
  }
  await writeWrap(trx, pepper, userId, input);
  await sql`
    update app.user_keys set verifier = ${input.verifier}, verifier_nonce = ${input.verifierNonce},
      dek_changed_at = now()
    where user_id = ${userId}`.execute(trx);
  await writeRecovery(trx, pepper, userId, input.recovery);
  return emptied;
}

/** Seals the folder's notes under a new key and resolves with it, for the caller to store and zero-fill. Undefined for someone who never turned the folder on. */
async function resealFolder(
  trx: Tx,
  userId: string,
  dek: Buffer,
): Promise<Buffer | undefined> {
  const old = await ownFolderKey(trx, userId, dek);
  if (old === undefined) return undefined;
  const key = randomBytes(32);
  try {
    await resealRevisions(trx, userId, { tier: "automation" }, old, key);
    return key;
  } catch (e) {
    key.fill(0);
    throw e;
  } finally {
    old.fill(0);
  }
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
  return opensVerifier(dek, {
    verifier: Buffer.from(row.verifier),
    verifierNonce: Buffer.from(row.verifier_nonce),
  });
}

/** Whether `dek` opens `verifier` to the fixed check text. */
export async function opensVerifier(
  dek: Buffer,
  { verifier, verifierNonce }: Verifier,
): Promise<boolean> {
  if (dek.length !== 32) return false;
  try {
    const plain = await open(dek, {
      ciphertext: verifier,
      nonce: verifierNonce,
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
  // So the row read below is the one any code replacement or rotation committed.
  await lockPersonalSpace(trx, userId);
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
  try {
    // Pinned to the hash checked above, so it cannot mark a row it did not verify.
    const used = await sql`
      update app.recovery_codes set used_at = now()
      where user_id = ${userId} and idx = ${index} and used_at is null
        and proof_hash = ${hash}
      returning idx`.execute(trx);
    if (used.rows.length === 0) throw new RecoveryUsedError();
    return wrap;
  } catch (e) {
    wrap.fill(0);
    throw e;
  }
}

/**
 * Deletes a departed member's personal notes, their revisions, the key row and
 * the recovery codes, and their schedules, answers, schedule key and folder key,
 * through app.purge_personal, and returns how many notes went. The caller must be an
 * owner or admin and `userId` no longer a member.
 */
export async function purgePersonalSpace(
  trx: Tx,
  userId: string,
): Promise<number> {
  // The bounded wait first, so a busy space answers PersonalBusyError.
  await lockPersonalSpace(trx, userId);
  try {
    const r = await sql<{ n: number }>`
      select app.purge_personal(${userId}) as n`.execute(trx);
    return r.rows[0]?.n ?? 0;
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "AIO01") throw new PurgeNotAllowedError();
    if (code === "AIO02") throw new StillAMemberError();
    throw e;
  }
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

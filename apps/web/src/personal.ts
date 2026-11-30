import type { KdfParams } from "@aios/core/kdf-params";
import { createContext } from "react";
import { ApiError, api, errorMessage, post } from "./api/client";
import {
  checkPassphrase,
  deriveKek,
  KDF_DEFAULT,
  WeakKdfError,
} from "./crypto/kdf";
import {
  type Bytes,
  MalformedRecoveryCodeError,
  makeVerifier,
  newDek,
  newRecoveryCodes,
  openRecoveryCode,
  UnwrapError,
  unwrapDek,
  wrapDek,
} from "./crypto/keys";

/*
 * The personal space's key flows. A data key lives in a local of one of these
 * functions and is zero-filled before it returns, on success and on failure.
 * The only exception is a key a recovery code opened, which the unlock page
 * holds until the new passphrase is saved.
 */

/** As `/api/personal/status` answers. */
export type Status = {
  configured: boolean;
  unlocked: boolean;
  recoveryCodesLeft: number;
  idleSeconds: number;
};

type KeyMaterial = {
  clientWrappedDek: string;
  kdfSalt: string;
  kdfParams: KdfParams;
};

/** Inside the personal pages, shows the unlock page again after the server answered 423. Elsewhere it does nothing. */
export const Relock = createContext<() => void>(() => {});

export const b64 = (b: Bytes) => btoa(String.fromCharCode(...b));
const bytes = (s: string): Bytes =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const same = (a: Bytes, b: Bytes) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** A key that came back is not the one this browser made. */
export class KeyMismatchError extends Error {
  constructor() {
    super(
      "The server returned a key other than the one this browser made. Tell your administrator.",
    );
  }
}

/** A new passphrase this page refuses before any request. */
export class PassphraseRuleError extends Error {}

/**
 * The data key `passphrase` opens. deriveKek refuses settings from the server
 * outside the accepted range before it derives. The caller zero-fills the key.
 */
export async function openWithPassphrase(passphrase: string): Promise<Bytes> {
  const m = await api<KeyMaterial>("/api/personal/key-material");
  const kek = await deriveKek(passphrase, bytes(m.kdfSalt), m.kdfParams);
  return unwrapDek(kek, bytes(m.clientWrappedDek));
}

/** Waits for `opened`, zero-fills it, and throws unless it was `dek`. */
async function expectKey(opened: Promise<Bytes>, dek: Bytes): Promise<void> {
  const k = await opened;
  try {
    if (!same(k, dek)) throw new KeyMismatchError();
  } finally {
    k.fill(0);
  }
}

/**
 * Unlocks this session with the key `passphrase` opens. With `expected`, any
 * other key is refused: the check that the server stored what this browser sent.
 */
export async function unlock(
  passphrase: string,
  expected?: Bytes,
): Promise<void> {
  const dek = await openWithPassphrase(passphrase);
  try {
    if (expected !== undefined && !same(dek, expected)) {
      throw new KeyMismatchError();
    }
    await post("/api/personal/unlock", { dek: b64(dek) });
  } finally {
    dek.fill(0);
  }
}

/** `dek` wrapped under `passphrase` at the default cost and a fresh salt, never the server's settings, and checked to open. */
async function newWrap(passphrase: string, dek: Bytes) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(passphrase, salt, KDF_DEFAULT);
  const wrapped = await wrapDek(kek, dek);
  await expectKey(unwrapDek(kek, wrapped), dek);
  return {
    clientWrappedDek: b64(wrapped),
    kdfSalt: b64(salt),
    kdfParams: { ...KDF_DEFAULT },
  };
}

/** Eight new codes for `dek`, each checked to open it, and the entries the server stores. */
async function codesFor(dek: Bytes, userId: string) {
  const { codes, entries } = await newRecoveryCodes(dek, userId);
  await Promise.all(
    entries.map(async (e, i) => {
      const { proof, unwrap } = await openRecoveryCode(
        codes[i] as string,
        userId,
      );
      proof.fill(0);
      await expectKey(unwrap(e.wrappedDek), dek);
    }),
  );
  const recovery = entries.map((e) => ({
    wrappedDek: b64(e.wrappedDek),
    proofHash: b64(e.proofHash),
  }));
  return { codes, recovery };
}

async function verifierOf(dek: Bytes) {
  const { verifier, nonce } = await makeVerifier(dek);
  return { verifier: b64(verifier), verifierNonce: b64(nonce) };
}

/** Sets up the personal space under `passphrase`, unlocks it, and returns the 8 recovery codes. */
export async function setUp(
  passphrase: string,
  userId: string,
): Promise<string[]> {
  const dek = newDek();
  try {
    const { codes, recovery } = await codesFor(dek, userId);
    await post("/api/personal/setup", {
      ...(await newWrap(passphrase, dek)),
      ...(await verifierOf(dek)),
      recovery,
    });
    await unlock(passphrase, dek);
    return codes;
  } finally {
    dek.fill(0);
  }
}

/** Wraps `dek` under a new passphrase, then checks that the stored wrap opens to it. */
export async function setPassphrase(
  passphrase: string,
  dek: Bytes,
): Promise<void> {
  await post("/api/personal/passphrase", {
    dek: b64(dek),
    ...(await newWrap(passphrase, dek)),
  });
  await expectKey(openWithPassphrase(passphrase), dek);
}

export async function changePassphrase(
  current: string,
  next: string,
): Promise<void> {
  const dek = await openWithPassphrase(current);
  try {
    await setPassphrase(next, dek);
  } finally {
    dek.fill(0);
  }
}

/** Replaces the 8 recovery codes and returns the new ones. */
export async function replaceCodes(
  passphrase: string,
  userId: string,
): Promise<string[]> {
  const dek = await openWithPassphrase(passphrase);
  try {
    const { codes, recovery } = await codesFor(dek, userId);
    await post("/api/personal/recovery", { dek: b64(dek), recovery });
    return codes;
  } finally {
    dek.fill(0);
  }
}

/**
 * Replaces the data key, which re-encrypts every personal note, under the same
 * passphrase and 8 new codes, then unlocks with the new key and returns the codes.
 */
export async function rotate(
  passphrase: string,
  userId: string,
): Promise<string[]> {
  const dek = await openWithPassphrase(passphrase);
  const next = newDek();
  try {
    const { codes, recovery } = await codesFor(next, userId);
    const body = {
      dek: b64(dek),
      newDek: b64(next),
      ...(await newWrap(passphrase, next)),
      ...(await verifierOf(next)),
      recovery,
    };
    try {
      await post("/api/personal/rotate", body);
    } catch (e) {
      // A refusal changed nothing. A failure without one may have committed: the stored key says which.
      if (e instanceof ApiError && e.status < 500) throw e;
      const stored = await openWithPassphrase(passphrase);
      try {
        if (!same(stored, next)) throw e;
      } finally {
        stored.fill(0);
      }
    }
    // The rotation locked every session, this one too.
    await unlock(passphrase, next);
    return codes;
  } finally {
    dek.fill(0);
    next.fill(0);
  }
}

const SLOTS = 8;

/**
 * Unlocks with a recovery code. A code does not say which of the 8 slots it is
 * in, so each is tried in turn: a wrong slot answers RECOVERY_INVALID and uses
 * nothing. Returns the key, for the new passphrase; the caller zero-fills it.
 */
export async function unlockWithCode(
  code: string,
  userId: string,
): Promise<Bytes> {
  const { proof, unwrap } = await openRecoveryCode(code, userId);
  const body = { proof: b64(proof) };
  proof.fill(0);
  let refused: unknown;
  for (let slot = 0; slot < SLOTS; slot++) {
    let taken: { wrappedDek: string };
    try {
      taken = await post(`/api/personal/recovery/${slot}`, body);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "RECOVERY_INVALID")) throw e;
      refused = e;
      continue;
    }
    const wrapped = bytes(taken.wrappedDek);
    const dek = await unwrap(wrapped).finally(() => wrapped.fill(0));
    try {
      await post("/api/personal/unlock", { dek: b64(dek) });
      return dek;
    } catch (e) {
      dek.fill(0);
      throw e;
    }
  }
  throw refused;
}

/** The new passphrase in `form`'s `passphrase` and `again` fields, or PassphraseRuleError. */
export function chosenPassphrase(form: FormData, email: string): string {
  const p = String(form.get("passphrase") ?? "");
  const weak = checkPassphrase(p, email);
  if (weak !== null) throw new PassphraseRuleError(weak);
  if (p !== form.get("again")) {
    throw new PassphraseRuleError("The two passphrases differ.");
  }
  return p;
}

export const WRONG_PASSPHRASE =
  "That passphrase does not open your personal space.";

const SAID: Record<string, string> = {
  INSECURE_ORIGIN:
    "The personal space needs a secure connection. Open this site at its https:// address.",
  RECOVERY_INVALID: "That recovery code is not one of yours.",
  ALREADY_CONFIGURED:
    "Your personal space is already set up, perhaps in another tab. Reload this page to unlock it.",
};

/** What to tell the user about a failed key flow. `wrong` is the words for a passphrase that does not open the key. */
export function personalError(e: unknown, wrong = WRONG_PASSPHRASE): string {
  if (e instanceof WeakKdfError) {
    return "This server sent unsafe settings, so this page did not use your passphrase. Tell your administrator.";
  }
  if (e instanceof UnwrapError) return wrong;
  if (
    e instanceof MalformedRecoveryCodeError ||
    e instanceof PassphraseRuleError ||
    e instanceof KeyMismatchError
  ) {
    return e.message;
  }
  if (e instanceof ApiError && Object.hasOwn(SAID, e.code)) {
    return SAID[e.code] as string;
  }
  return errorMessage(e);
}

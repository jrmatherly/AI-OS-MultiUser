import type { KdfParams } from "@aios/core/kdf-params";
import { createContext, useSyncExternalStore } from "react";
import { ApiError, api, errorMessage, post } from "./api/client";
import type { AssistantInfo } from "./assistant/api";
import { TOO_FEW, UNSUPPORTED } from "./copy";
import { EscrowUnsupportedError } from "./crypto/escrow";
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
import { carriesShares, type EscrowView, makeShares } from "./escrow";

/*
 * The personal space's key flows. A data key lives in a local of one of these
 * functions and is zero-filled before it returns, on success and on failure.
 * The only exception is a key a recovery code opened, which the unlock page
 * holds until the new passphrase is saved and the session unlocked.
 */

/** As `/api/personal/status` answers. */
export type Status = {
  configured: boolean;
  unlocked: boolean;
  recoveryCodesLeft: number;
  idleSeconds: number;
};

/** `GET /api/personal/automation`: the Automation folder. A scheduled run reads it only in `on`. */
export type Folder = {
  state: "unavailable" | "off" | "agree" | "on";
  /** Whether the server has a copy of the folder's key. */
  key: boolean;
  empty: boolean;
  notice: AssistantInfo["notice"];
};

type KeyMaterial = {
  clientWrappedDek: string;
  kdfSalt: string;
  kdfParams: KdfParams;
};

/** Inside the personal pages, shows the unlock page again after the server answered 423. Elsewhere it does nothing. */
export const Relock = createContext<() => void>(() => {});

/** Inside the personal pages, the folder as last read, and what reads it again. That resolves with null when it fails. */
export const FolderContext = createContext<{
  folder: Folder;
  reload(): Promise<Folder | null>;
}>({
  folder: { state: "unavailable", key: false, empty: true, notice: null },
  reload: async () => null,
});

/**
 * Whether `e` means the personal space is locked: a 423, or for a personal
 * note a 404 while the status says locked, since the server answers 404 for a
 * note it holds no key to open.
 */
export async function lockedOut(
  e: unknown,
  personal: boolean,
): Promise<boolean> {
  if (!(e instanceof ApiError)) return false;
  if (e.status === 423) return true;
  if (!personal || e.status !== 404) return false;
  return api<Status>("/api/personal/status").then(
    (s) => !s.unlocked,
    () => false,
  );
}

/*
 * A flag, per user, that the server may hold recovery codes this user never
 * saw: set before every request that replaces them, cleared only when one is
 * typed back. It holds a constant, never a code or a key.
 */
const unseenKey = (userId: string) => `aios.unseen-codes.${userId}`;
const UNSEEN_CHANGED = "aios-unseen-codes";

function isUnseen(userId: string): boolean {
  try {
    return localStorage.getItem(unseenKey(userId)) !== null;
  } catch {
    return false;
  }
}

function setUnseen(userId: string, unseen: boolean) {
  try {
    if (unseen) localStorage.setItem(unseenKey(userId), "1");
    else localStorage.removeItem(unseenKey(userId));
  } catch {
    // Storage refused (a private window, say): the codes flow goes on without the notice.
  }
  dispatchEvent(new Event(UNSEEN_CHANGED));
}

export const codesSeen = (userId: string) => setUnseen(userId, false);

export function useUnseenCodes(userId: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      addEventListener(UNSEEN_CHANGED, changed);
      return () => removeEventListener(UNSEEN_CHANGED, changed);
    },
    () => isUnseen(userId),
  );
}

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

/** A passphrase change whose answer was lost, and what reading it back found: `unchanged` when the old wrap is still stored. */
export class PassphraseLostError extends Error {
  constructor(readonly unchanged: boolean) {
    super(
      unchanged
        ? "Your passphrase is not changed. Your current passphrase still opens your personal space."
        : "It is not known whether your passphrase changed. Try the new one, and if it does not open, the current one.",
    );
  }
}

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
    await sendKey(dek);
  } finally {
    dek.fill(0);
  }
}

/** Unlocks this session with `dek`, which the server refuses unless it opens the stored verifier. */
export const sendKey = (dek: Bytes) =>
  post("/api/personal/unlock", { dek: b64(dek) });

/** The key a new wrap under `passphrase` uses: the default cost and a fresh salt, never the server's settings. */
export async function newKek(passphrase: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    passphrase,
    salt,
    kek: await deriveKek(passphrase, salt, KDF_DEFAULT),
  };
}

export type NewKek = Awaited<ReturnType<typeof newKek>>;

/** `dek` wrapped under `kek`, and checked to open. */
async function newWrap({ salt, kek }: NewKek, dek: Bytes) {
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

/**
 * Sets up the personal space under `passphrase`, unlocks it, and returns the 8
 * recovery codes. While `view` is active it also splits the key to the
 * custodians that view names, the ones the page showed.
 */
export async function setUp(
  passphrase: string,
  userId: string,
  view?: EscrowView,
): Promise<string[]> {
  const dek = newDek();
  try {
    const { codes, recovery } = await codesFor(dek, userId);
    const body = {
      ...(await newWrap(await newKek(passphrase), dek)),
      ...(await verifierOf(dek)),
      recovery,
      ...(view?.active && { escrow: await makeShares(dek, userId, view) }),
    };
    setUnseen(userId, true);
    await post("/api/personal/setup", body);
    await unlock(passphrase, dek);
    return codes;
  } finally {
    dek.fill(0);
  }
}

/**
 * Wraps `dek` under a new passphrase, then checks that the stored wrap opens
 * to it. When the answer is lost, that read says which passphrase now opens.
 */
export async function setPassphrase(next: NewKek, dek: Bytes): Promise<void> {
  const body = { dek: b64(dek), ...(await newWrap(next, dek)) };
  let lost = false;
  try {
    await post("/api/personal/passphrase", body);
  } catch (e) {
    // A refusal changed nothing. A failure without one may have committed.
    if (e instanceof ApiError && e.status < 500) throw e;
    lost = true;
  }
  try {
    await expectKey(openWithPassphrase(next.passphrase), dek);
  } catch (e) {
    // What the server sent back opened to another key, or did not open.
    const refuted =
      e instanceof KeyMismatchError ||
      e instanceof UnwrapError ||
      e instanceof WeakKdfError;
    // After a 2xx the wrap is stored, and a read that failed (429, 5xx, network) says nothing against it.
    if (!lost) {
      if (refuted) throw e;
      return;
    }
    throw new PassphraseLostError(e instanceof UnwrapError);
  }
}

export async function changePassphrase(
  current: string,
  next: string,
): Promise<void> {
  const dek = await openWithPassphrase(current);
  try {
    await setPassphrase(await newKek(next), dek);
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
    setUnseen(userId, true);
    await post("/api/personal/recovery", { dek: b64(dek), recovery });
    return codes;
  } finally {
    dek.fill(0);
  }
}

/**
 * Replaces the data key, which re-encrypts every personal note, under the same
 * passphrase and 8 new codes, then unlocks with the new key and returns the codes.
 * The new key goes to the custodians only for a person who joined: a rotation never joins anyone.
 */
export async function rotate(
  passphrase: string,
  userId: string,
  view?: EscrowView,
): Promise<string[]> {
  const dek = await openWithPassphrase(passphrase);
  const next = newDek();
  try {
    const { codes, recovery } = await codesFor(next, userId);
    const body = {
      dek: b64(dek),
      newDek: b64(next),
      ...(await newWrap(await newKek(passphrase), next)),
      ...(await verifierOf(next)),
      recovery,
      ...(view !== undefined &&
        carriesShares(view) && {
          escrow: await makeShares(next, userId, view),
        }),
    };
    const unseenBefore = isUnseen(userId);
    // The codes are not replaced after all: take back the flag this set.
    const uncommitted = () => {
      if (!unseenBefore) setUnseen(userId, false);
    };
    setUnseen(userId, true);
    let lost: unknown;
    try {
      await post("/api/personal/rotate", body);
    } catch (e) {
      // A refusal changed nothing. A failure without one may have committed.
      if (e instanceof ApiError && e.status < 500) {
        uncommitted();
        throw e;
      }
      lost = e;
    }
    // The rotation locked every session, this one too. The server takes the
    // new key only if the rotation committed, so this unlock also settles a
    // lost answer, without another read of the key material, which it limits.
    await sendKey(next).catch((e: unknown) => {
      if (lost !== undefined && e instanceof ApiError && e.code === "WRONG_KEY")
        uncommitted();
      throw lost ?? e;
    });
    return codes;
  } finally {
    dek.fill(0);
    next.fill(0);
  }
}

const SLOTS = 8;

/**
 * The key a recovery code opens. A code does not say which of the 8 slots it
 * is in, so each is tried in turn: a wrong slot answers RECOVERY_INVALID and
 * uses nothing. Once this returns the code is spent, so the caller keeps the
 * key until the new passphrase is saved, then zero-fills it.
 */
export async function openWithCode(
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
    return unwrap(wrapped).finally(() => wrapped.fill(0));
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
  ESCROW_LIST_CHANGED:
    "The custodians changed, so nothing was saved. Reload this page to see who they are now, then try again.",
  ESCROW_NOT_ACTIVE:
    "Recovery through custodians is not active for you right now, so nothing was saved.",
};

/** A sentence a page chose for a failure: personalError says it as it is. */
export class Said extends Error {}

/** What to tell the user about a failed key flow. `wrong` is the words for a passphrase that does not open the key. */
export function personalError(e: unknown, wrong = WRONG_PASSPHRASE): string {
  if (e instanceof WeakKdfError) {
    return "This server sent unsafe settings, so this page did not use your passphrase. Tell your administrator.";
  }
  if (e instanceof UnwrapError) return wrong;
  if (e instanceof EscrowUnsupportedError) return UNSUPPORTED;
  if (
    e instanceof MalformedRecoveryCodeError ||
    e instanceof PassphraseRuleError ||
    e instanceof PassphraseLostError ||
    e instanceof KeyMismatchError ||
    e instanceof Said
  ) {
    return e.message;
  }
  // Not in SAID: copy.ts, escrow.ts and this module import each other, so TOO_FEW can be unset while SAID is built.
  if (e instanceof ApiError && e.code === "ESCROW_TOO_FEW") return TOO_FEW;
  if (e instanceof ApiError && Object.hasOwn(SAID, e.code)) {
    return SAID[e.code] as string;
  }
  return errorMessage(e);
}

import { randomBytes, webcrypto } from "node:crypto";

export type NoteAad = { ownerId: string; noteId: string; revision: number };
export type PersonalPayload = {
  path: string;
  title: string;
  tags: string[];
  body: string;
};
export type Sealed = { ciphertext: Buffer; nonce: Buffer };

/** Wrong key, wrong associated data, altered bytes, or a note that is not a payload. The message is fixed, so it carries nothing from the input. */
export class DecryptError extends Error {
  constructor() {
    super("Decryption failed");
  }
}

const NONE = Buffer.alloc(0);

function importKey(key: Buffer): Promise<webcrypto.CryptoKey> {
  if (key.length !== 32) throw new RangeError("A key must be 32 bytes");
  return webcrypto.subtle.importKey("raw", key, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/** AES-256-GCM under a fresh 12-byte nonce. The ciphertext ends in the 16-byte tag. */
export async function seal(
  key: Buffer,
  plaintext: Buffer,
  aad: Buffer = NONE,
): Promise<Sealed> {
  const nonce = randomBytes(12);
  const ciphertext = await webcrypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: aad },
    await importKey(key),
    plaintext,
  );
  return { ciphertext: Buffer.from(ciphertext), nonce };
}

export async function open(
  key: Buffer,
  { ciphertext, nonce }: Sealed,
  aad: Buffer = NONE,
): Promise<Buffer> {
  const k = await importKey(key);
  try {
    return Buffer.from(
      await webcrypto.subtle.decrypt(
        { name: "AES-GCM", iv: nonce, additionalData: aad },
        k,
        ciphertext,
      ),
    );
  } catch {
    throw new DecryptError();
  }
}

/** Opens `sealed` under `from` and seals the same bytes under `to`, with a fresh nonce and the same associated data. */
export async function reseal(
  from: Buffer,
  to: Buffer,
  sealed: Sealed,
  aad: Buffer = NONE,
): Promise<Sealed> {
  const plain = await open(from, sealed, aad);
  try {
    return await seal(to, plain, aad);
  } finally {
    plain.fill(0);
  }
}

// A newline or a lone surrogate (which UTF-8 encodes as U+FFFD) in an id would
// let two different triples encode to the same bytes.
const goodId = (id: string) =>
  id !== "" && id.isWellFormed() && !id.includes("\n");

function noteAad({ ownerId, noteId, revision }: NoteAad): Buffer {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new RangeError("A note revision must be a positive integer");
  }
  if (!goodId(ownerId) || !goodId(noteId)) {
    throw new RangeError(
      "An owner or note id must be a non-empty, well-formed string without a newline",
    );
  }
  return Buffer.from(`${ownerId}\n${noteId}\n${revision}`, "utf8");
}

const isPayload = (v: unknown): v is PersonalPayload => {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.path === "string" &&
    typeof p.title === "string" &&
    typeof p.body === "string" &&
    Array.isArray(p.tags) &&
    p.tags.every((t) => typeof t === "string")
  );
};

/** Seals the JSON of `payload`, bound to its owner, note and revision. */
export async function sealNote(
  dek: Buffer,
  aad: NoteAad,
  payload: PersonalPayload,
): Promise<Sealed> {
  return seal(dek, Buffer.from(JSON.stringify(payload), "utf8"), noteAad(aad));
}

/**
 * Opens a note revision under `dek` and seals the same bytes under `newDek`,
 * with a fresh nonce and the same associated data. The ciphertext keeps its length.
 */
export async function resealNote(
  dek: Buffer,
  newDek: Buffer,
  aad: NoteAad,
  sealed: Sealed,
): Promise<Sealed> {
  return reseal(dek, newDek, sealed, noteAad(aad));
}

export async function openNote(
  dek: Buffer,
  aad: NoteAad,
  sealed: Sealed,
): Promise<PersonalPayload> {
  const plain = await open(dek, sealed, noteAad(aad));
  let value: unknown;
  try {
    value = JSON.parse(plain.toString("utf8"));
  } catch {
    // The parser's message quotes the plaintext.
    throw new DecryptError();
  }
  if (!isPayload(value)) throw new DecryptError();
  return value;
}

import { randomBytes, webcrypto } from "node:crypto";

export type NoteAad = { ownerId: string; noteId: string; revision: number };
export type PersonalPayload = {
  path: string;
  title: string;
  tags: string[];
  body: string;
};
export type Sealed = { ciphertext: Buffer; nonce: Buffer };

/** Wrong key, wrong associated data or altered bytes. The message is fixed, so it carries nothing from the input. */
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

// A newline in an id would let two different triples encode to the same bytes.
function noteAad({ ownerId, noteId, revision }: NoteAad): Buffer {
  if (ownerId.includes("\n") || noteId.includes("\n")) {
    throw new RangeError("An owner or note id cannot contain a newline");
  }
  return Buffer.from(`${ownerId}\n${noteId}\n${revision}`, "utf8");
}

/** Seals the JSON of `payload`, bound to its owner, note and revision. */
export async function sealNote(
  dek: Buffer,
  aad: NoteAad,
  payload: PersonalPayload,
): Promise<Sealed> {
  return seal(dek, Buffer.from(JSON.stringify(payload), "utf8"), noteAad(aad));
}

export async function openNote(
  dek: Buffer,
  aad: NoteAad,
  sealed: Sealed,
): Promise<PersonalPayload> {
  const plain = await open(dek, sealed, noteAad(aad));
  return JSON.parse(plain.toString("utf8"));
}

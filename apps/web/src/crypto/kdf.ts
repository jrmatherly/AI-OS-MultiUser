import type { KdfParams } from "@aios/core/kdf-params";
import { argon2id } from "hash-wasm";

/** The least Argon2id cost accepted. The server refuses less, field for field. */
export const KDF_FLOOR: Readonly<KdfParams> = {
  memoryKiB: 19_456,
  iterations: 2,
  parallelism: 1,
};
export const KDF_DEFAULT: Readonly<KdfParams> = {
  memoryKiB: 65_536,
  iterations: 3,
  parallelism: 1,
};

export class WeakKdfError extends Error {
  constructor() {
    super("The key derivation settings are below the minimum");
  }
}

/** Throws WeakKdfError unless every field is an integer at or above the floor. */
export function assertKdfParams(p: KdfParams): void {
  for (const k of ["memoryKiB", "iterations", "parallelism"] as const) {
    if (!Number.isSafeInteger(p[k]) || p[k] < KDF_FLOOR[k]) {
      throw new WeakKdfError();
    }
  }
}

/** The passphrase's key-wrapping key: AES-KW, not extractable. */
export async function deriveKek(
  passphrase: string,
  salt: Uint8Array,
  params: KdfParams,
): Promise<CryptoKey> {
  assertKdfParams(params);
  // The server takes 16 to 64 bytes.
  if (salt.length < 16) throw new WeakKdfError();
  const bytes = await argon2id({
    // NFC, so the same passphrase typed on another system derives the same key.
    password: passphrase.normalize("NFC"),
    salt,
    memorySize: params.memoryKiB,
    iterations: params.iterations,
    parallelism: params.parallelism,
    hashLength: 32,
    outputType: "binary",
  });
  try {
    // hash-wasm returns a view of its own ArrayBuffer, never a shared one.
    const raw = bytes as Uint8Array<ArrayBuffer>;
    return await crypto.subtle.importKey("raw", raw, "AES-KW", false, [
      "wrapKey",
      "unwrapKey",
    ]);
  } finally {
    bytes.fill(0);
  }
}

/** Why `passphrase` is too weak to protect the personal space, or null. */
export function checkPassphrase(
  passphrase: string,
  email: string,
): string | null {
  const p = passphrase.normalize("NFC");
  const chars = Array.from(p);
  if (chars.length < 14) return "Use at least 14 characters.";
  if (new Set(chars).size < 6) return "Use at least 6 different characters.";
  const name = email.slice(0, email.lastIndexOf("@")).toLowerCase();
  if (name !== "" && p.toLowerCase().includes(name)) {
    return "Do not use the name from your email address.";
  }
  return null;
}

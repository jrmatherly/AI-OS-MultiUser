import { KDF_FLOOR, type KdfParams } from "@aios/core/kdf-params";
import { argon2id } from "hash-wasm";

export {
  checkPassphrase,
  KDF_DEFAULT,
  KDF_FLOOR,
} from "@aios/core/kdf-params";

/** The most accepted. hash-wasm writes `iterations` as 32 bits, so 2^32 + 1 passes would run as one. */
export const KDF_CEILING: Readonly<KdfParams> = {
  memoryKiB: 1_048_576,
  iterations: 64,
  parallelism: 16,
};

export class WeakKdfError extends Error {
  constructor() {
    super("The key derivation settings are outside the accepted range");
  }
}

/** Throws WeakKdfError unless every field is an integer from the floor to the ceiling. */
export function assertKdfParams(p: KdfParams): void {
  for (const k of ["memoryKiB", "iterations", "parallelism"] as const) {
    const v = p[k];
    if (!Number.isSafeInteger(v) || v < KDF_FLOOR[k] || v > KDF_CEILING[k]) {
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
  // Settings from the server may be missing or not an object at all.
  if (typeof params !== "object" || params === null) throw new WeakKdfError();
  // Read once, so a getter cannot pass the check and then derive with less.
  const { memoryKiB, iterations, parallelism } = params;
  assertKdfParams({ memoryKiB, iterations, parallelism });
  // The server takes 16 to 64 bytes.
  if (salt.length < 16 || salt.length > 64) throw new WeakKdfError();
  const bytes = await argon2id({
    // NFC, so the same passphrase typed on another system derives the same key.
    password: passphrase.normalize("NFC"),
    salt,
    memorySize: memoryKiB,
    iterations,
    parallelism,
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

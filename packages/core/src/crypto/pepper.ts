import { open, seal } from "./aead.js";

/**
 * AES-256-GCM under the pepper, with no associated data. The output is the
 * 12-byte nonce, then the ciphertext of `blob`, then the 16-byte tag.
 */
export async function pepperWrap(
  pepper: Buffer,
  blob: Buffer,
): Promise<Buffer> {
  const { nonce, ciphertext } = await seal(pepper, blob);
  return Buffer.concat([nonce, ciphertext]);
}

/** Throws DecryptError for a wrong pepper or an altered or truncated wrap. */
export function pepperUnwrap(pepper: Buffer, wrapped: Buffer): Promise<Buffer> {
  return open(pepper, {
    nonce: wrapped.subarray(0, 12),
    ciphertext: wrapped.subarray(12),
  });
}

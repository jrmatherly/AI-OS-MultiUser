import { open, seal } from "./aead.js";

/**
 * AES-256-GCM under the pepper, with `context` (the row and purpose the wrap
 * is stored for) as associated data, so a wrap copied to another row or
 * column fails to open. The output is the 12-byte nonce, then the ciphertext
 * of `blob`, then the 16-byte tag.
 */
export async function pepperWrap(
  pepper: Buffer,
  context: string,
  blob: Buffer,
): Promise<Buffer> {
  const { nonce, ciphertext } = await seal(
    pepper,
    blob,
    Buffer.from(context, "utf8"),
  );
  return Buffer.concat([nonce, ciphertext]);
}

/** Throws DecryptError for a wrong pepper or context, or an altered or truncated wrap. */
export function pepperUnwrap(
  pepper: Buffer,
  context: string,
  wrapped: Buffer,
): Promise<Buffer> {
  return open(
    pepper,
    { nonce: wrapped.subarray(0, 12), ciphertext: wrapped.subarray(12) },
    Buffer.from(context, "utf8"),
  );
}

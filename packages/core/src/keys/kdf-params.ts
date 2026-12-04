/**
 * The Argon2id settings a client derived its wrapping key with. This file
 * imports nothing, so the browser can use it as `@aios/core/kdf-params`.
 */
export type KdfParams = {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
};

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

/** Why `passphrase` is too weak to protect the personal space, or null. */
export function checkPassphrase(
  passphrase: string,
  email: string,
): string | null {
  const p = passphrase.normalize("NFC");
  const chars = Array.from(p);
  if (chars.length < 14) return "Use at least 14 characters.";
  if (new Set(chars).size < 6) return "Use at least 6 different characters.";
  const fold = (s: string) => s.normalize("NFC").toLowerCase();
  const at = email.lastIndexOf("@");
  // A name of one or two letters is in most passphrases by chance.
  const name = at === -1 ? "" : fold(email.slice(0, at));
  if (Array.from(name).length >= 3 && fold(p).includes(name)) {
    return "Do not use the name from your email address.";
  }
  return null;
}

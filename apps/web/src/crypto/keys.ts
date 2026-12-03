/** The key did not open: a wrong passphrase or code, or altered bytes. The message is fixed. */
export class UnwrapError extends Error {
  constructor() {
    super("The key did not unwrap");
  }
}

export class MalformedRecoveryCodeError extends Error {
  constructor() {
    super("The recovery code is not valid");
  }
}

// The bytes WebCrypto takes: a view of a plain ArrayBuffer, not a shared one.
export type Bytes = Uint8Array<ArrayBuffer>;

const utf8 = (s: string) => new TextEncoder().encode(s);

function importDek(dek: Bytes, extractable: boolean): Promise<CryptoKey> {
  if (dek.length !== 32) throw new RangeError("A key must be 32 bytes");
  return crypto.subtle.importKey("raw", dek, "AES-GCM", extractable, [
    "encrypt",
  ]);
}

/** A fresh 32-byte data key. The caller zero-fills it when done. */
export const newDek = (): Bytes => crypto.getRandomValues(new Uint8Array(32));

/** AES-KW of `dek` under `kek`: 40 bytes. */
export async function wrapDek(kek: CryptoKey, dek: Bytes): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.wrapKey(
      "raw",
      await importDek(dek, true),
      kek,
      "AES-KW",
    ),
  );
}

/** The data key inside `wrapped`, or UnwrapError. The caller zero-fills the result. */
export async function unwrapDek(
  kek: CryptoKey,
  wrapped: Bytes,
): Promise<Bytes> {
  try {
    const key = await crypto.subtle.unwrapKey(
      "raw",
      wrapped,
      kek,
      "AES-KW",
      "AES-GCM",
      true,
      ["encrypt"],
    );
    return new Uint8Array(await crypto.subtle.exportKey("raw", key));
  } catch {
    throw new UnwrapError();
  }
}

/** The server's check text sealed under `dek` with AES-256-GCM, as its sealVerifier does. */
export async function makeVerifier(
  dek: Bytes,
): Promise<{ verifier: Bytes; nonce: Bytes }> {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const verifier = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    await importDek(dek, false),
    utf8("aios-key-check-v1"),
  );
  return { verifier: new Uint8Array(verifier), nonce };
}

// Crockford's base32: no I, L, O or U, so a code survives being read aloud or retyped.
export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODES = 8;

/** A fresh code of 26 base32 characters (130 bits), with no separators. */
export function newCode(): string {
  // 256 is a multiple of 32, so each character is uniform.
  return Array.from(
    crypto.getRandomValues(new Uint8Array(26)),
    (b) => ALPHABET[b & 31],
  ).join("");
}

/** The wrapping key and the server proof for a code in canonical form. */
async function fromCode(canonical: string, userId: string) {
  const ikm = utf8(canonical);
  const base = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
    "deriveKey",
    "deriveBits",
  ]);
  ikm.fill(0);
  const hkdf = (info: string) => ({
    name: "HKDF",
    hash: "SHA-256",
    salt: utf8(userId),
    info: utf8(info),
  });
  const wrapKey = await crypto.subtle.deriveKey(
    hkdf("aios-recovery-wrap-v1"),
    base,
    { name: "AES-KW", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
  const proof = new Uint8Array(
    await crypto.subtle.deriveBits(hkdf("aios-recovery-proof-v1"), base, 256),
  );
  return { wrapKey, proof };
}

/**
 * Eight codes of 26 base32 characters (130 bits), shown as groups of four, and
 * for each the key wrapped under it and the SHA-256 of its proof, for the server.
 */
export async function newRecoveryCodes(
  dek: Bytes,
  userId: string,
): Promise<{
  codes: string[];
  entries: { wrappedDek: Bytes; proofHash: Bytes }[];
}> {
  const codes = Array.from({ length: CODES }, newCode);
  const entries = await Promise.all(
    codes.map(async (code) => {
      const { wrapKey, proof } = await fromCode(code, userId);
      const proofHash = new Uint8Array(
        await crypto.subtle.digest("SHA-256", proof),
      );
      proof.fill(0);
      return { wrappedDek: await wrapDek(wrapKey, dek), proofHash };
    }),
  );
  return {
    codes: codes.map((c) => (c.match(/.{1,4}/g) as string[]).join("-")),
    entries,
  };
}

/**
 * A code typed in any case, with or without spaces and hyphens, taking I and L
 * as 1 and O as 0, in the form it was made in; null for anything else.
 */
export function canonicalCode(code: string): string | null {
  const typed = code.replace(/[\s-]/g, "");
  // Every letter but U: the alphabet plus I, L and O.
  if (!/^[0-9A-TV-Z]{26}$/i.test(typed)) return null;
  return typed.toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0");
}

/** Opens a code as `canonicalCode` reads it. Throws MalformedRecoveryCodeError for anything else. */
export async function openRecoveryCode(
  code: string,
  userId: string,
): Promise<{
  proof: Bytes;
  unwrap(wrapped: Bytes): Promise<Bytes>;
}> {
  const canonical = canonicalCode(code);
  if (canonical === null) throw new MalformedRecoveryCodeError();
  const { wrapKey, proof } = await fromCode(canonical, userId);
  return { proof, unwrap: (wrapped) => unwrapDek(wrapKey, wrapped) };
}

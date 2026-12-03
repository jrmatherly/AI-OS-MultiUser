import { combine, split } from "shamir-secret-sharing";
import {
  ALPHABET,
  type Bytes,
  canonicalCode,
  MalformedRecoveryCodeError,
} from "./keys";

/** This browser has no X25519. The message is fixed. */
export class EscrowUnsupportedError extends Error {
  constructor() {
    super("This browser cannot use escrow recovery");
  }
}

/** A sealed share did not open: a wrong key, a wrong context or altered bytes. The message is fixed. */
export class ShareOpenError extends Error {
  constructor() {
    super("The share did not open");
  }
}

/** One-time public key (32), nonce (12), a 33-byte share and the GCM tag (16). */
export const SEALED_SHARE_BYTES = 93;

const X25519 = { name: "X25519" };
const utf8 = (s: string) => new TextEncoder().encode(s);

/** An X25519 call, with a browser that lacks the curve reported as EscrowUnsupportedError. */
export async function withX25519<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (e instanceof DOMException && e.name === "NotSupportedError") {
      throw new EscrowUnsupportedError();
    }
    throw e;
  }
}

/**
 * An X25519 key pair from HKDF-SHA-256 over the canonical code. The private
 * half is not extractable. Throws MalformedRecoveryCodeError for a mistyped code.
 */
export async function x25519FromCode(
  code: string,
  salt: string,
  info: string,
): Promise<{ privateKey: CryptoKey; publicKey: Bytes }> {
  const canonical = canonicalCode(code);
  if (canonical === null) throw new MalformedRecoveryCodeError();
  const ikm = utf8(canonical);
  const base = await crypto.subtle.importKey("raw", ikm, "HKDF", false, [
    "deriveBits",
  ]);
  ikm.fill(0);
  const seed = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: utf8(salt),
        info: utf8(info),
      },
      base,
      256,
    ),
  );
  // RFC 8410's PKCS#8 header for an X25519 private key, then the 32 bytes.
  const pkcs8 = new Uint8Array([
    0x30,
    0x2e,
    0x02,
    0x01,
    0x00,
    0x30,
    0x05,
    0x06,
    0x03,
    0x2b,
    0x65,
    0x6e,
    0x04,
    0x22,
    0x04,
    0x20,
    ...seed,
  ]);
  seed.fill(0);
  try {
    return await withX25519(async () => {
      // WebCrypto gives the public half only through the JWK of an extractable private key.
      const readable = await crypto.subtle.importKey(
        "pkcs8",
        pkcs8,
        X25519,
        true,
        ["deriveBits"],
      );
      const { x } = await crypto.subtle.exportKey("jwk", readable);
      const pub = await crypto.subtle.importKey(
        "jwk",
        { kty: "OKP", crv: "X25519", x },
        X25519,
        true,
        [],
      );
      return {
        privateKey: await crypto.subtle.importKey(
          "pkcs8",
          pkcs8,
          X25519,
          false,
          ["deriveBits"],
        ),
        publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pub)),
      };
    });
  } finally {
    pkcs8.fill(0);
  }
}

/** HKDF-SHA-256 over the canonical code, salt the user id, info "aios custodian v1". */
export const custodianKey = (code: string, userId: string) =>
  x25519FromCode(code, userId, "aios custodian v1");

/** Shamir's split of a 32-byte key over GF(2^8): `shares` shares of 33 bytes, any `threshold` of which rebuild it. */
export async function splitKey(
  dek: Bytes,
  shares: number,
  threshold: number,
): Promise<Bytes[]> {
  if (dek.length !== 32) throw new RangeError("A key must be 32 bytes");
  if (threshold < 2) throw new RangeError("The threshold must be at least 2");
  if (shares < threshold) {
    throw new RangeError(
      "There must be at least as many shares as the threshold",
    );
  }
  return (await split(dek, shares, threshold)) as Bytes[];
}

/**
 * The key the shares rebuild. A share from another split gives wrong bytes and
 * no error, so the caller checks the result against the server's verifier.
 */
export async function combineShares(shares: Bytes[]): Promise<Bytes> {
  return (await combine(shares)) as Bytes;
}

/** The AES-256-GCM key for one sealed share: HKDF-SHA-256 of the X25519 secret, salt the one-time public key. */
async function boxKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  oneTime: Bytes,
  context: string,
  use: KeyUsage,
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "X25519", public: publicKey },
    privateKey,
    256,
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: oneTime, info: utf8(context) },
    await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]),
    { name: "AES-GCM", length: 256 },
    false,
    [use],
  );
}

/** `share` sealed to `publicKey` with a one-time X25519 key, bound to `context`. */
export async function sealShare(
  share: Bytes,
  publicKey: Bytes,
  context: string,
): Promise<Bytes> {
  return withX25519(async () => {
    const recipient = await crypto.subtle.importKey(
      "raw",
      publicKey,
      X25519,
      false,
      [],
    );
    const once = (await crypto.subtle.generateKey(X25519, false, [
      "deriveBits",
    ])) as CryptoKeyPair;
    const oneTime = new Uint8Array(
      await crypto.subtle.exportKey("raw", once.publicKey),
    );
    const key = await boxKey(
      once.privateKey,
      recipient,
      oneTime,
      context,
      "encrypt",
    );
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: utf8(context) },
      key,
      share,
    );
    return new Uint8Array([...oneTime, ...nonce, ...new Uint8Array(sealed)]);
  });
}

/** The share inside `sealed`, or ShareOpenError. The caller zero-fills the result. */
export async function openShare(
  sealed: Bytes,
  privateKey: CryptoKey,
  context: string,
): Promise<Bytes> {
  try {
    return await withX25519(async () => {
      const oneTime = sealed.slice(0, 32);
      const sender = await crypto.subtle.importKey(
        "raw",
        oneTime,
        X25519,
        false,
        [],
      );
      const key = await boxKey(privateKey, sender, oneTime, context, "decrypt");
      return new Uint8Array(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: sealed.slice(32, 44),
            additionalData: utf8(context),
          },
          key,
          sealed.slice(44),
        ),
      );
    });
  } catch (e) {
    if (e instanceof EscrowUnsupportedError) throw e;
    throw new ShareOpenError();
  }
}

export const storedContext = (userId: string, custodianId: string) =>
  `aios escrow share v1\n${userId}\n${custodianId}`;
export const releaseContext = (requestId: string, custodianId: string) =>
  `aios escrow release v1\n${requestId}\n${custodianId}`;

/** SHA-256 of `bytes`, read 5 bits at a time from the left, as `chars` base32 characters. */
export async function fingerprintOf(
  bytes: Bytes,
  chars: number,
): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const bits = Array.from(hash, (b) => b.toString(2).padStart(8, "0")).join("");
  return Array.from(
    { length: chars },
    (_, i) => ALPHABET[Number.parseInt(bits.slice(i * 5, i * 5 + 5), 2)],
  ).join("");
}

export const keyFingerprint = (publicKey: Bytes) =>
  fingerprintOf(publicKey, 26);

/** 16 characters, shown as "XXXX-XXXX-XXXX-XXXX". */
export async function requestFingerprint(publicKey: Bytes): Promise<string> {
  return ((await fingerprintOf(publicKey, 16)).match(/.{4}/g) as string[]).join(
    "-",
  );
}

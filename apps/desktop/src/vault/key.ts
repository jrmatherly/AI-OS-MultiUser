import { createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { DecryptError, open, seal } from "@aios/core/device";
import { KDF_DEFAULT, KDF_FLOOR, type KdfParams } from "@aios/core/kdf-params";
import { argon2id } from "hash-wasm";

/** Not 52 characters of the alphabet. */
export class RecoveryKeyError extends Error {
  constructor() {
    super("This is not a vault recovery key. Check it and type it again.");
  }
}

/** 52 characters of the alphabet whose four check bits do not match. */
export class MistypedRecoveryKeyError extends Error {
  constructor() {
    super(
      "The vault recovery key has a typing mistake. Check it and type it again.",
    );
  }
}

/** Well formed, and not this vault's. */
export class WrongRecoveryKeyError extends Error {
  constructor() {
    super(
      "This vault recovery key belongs to another vault. Find the key for this one.",
    );
  }
}

export class WrongPassphraseError extends Error {
  constructor() {
    super("The vault passphrase is wrong. Type it again.");
  }
}

export const VAULT_KDF: Readonly<KdfParams> = KDF_DEFAULT;

export function newVaultKey(): Buffer {
  return randomBytes(32);
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CHARS = 52;

const checkBits = (key: Buffer) =>
  BigInt((createHash("sha256").update(key).digest()[0] ?? 0) >> 4);

/** The key's 256 bits big-endian, then four check bits, 5 bits a character, in 13 groups of 4. */
export function recoveryKeyOf(key: Buffer): string {
  if (key.length !== 32) throw new RangeError("A vault key is 32 bytes");
  let n = (BigInt(`0x${key.toString("hex")}`) << 4n) | checkBits(key);
  let out = "";
  for (let i = 0; i < CHARS; i++) {
    out = ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out.match(/.{4}/g)?.join("-") ?? out;
}

export function keyOfRecovery(text: string): Buffer {
  const chars = text
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (chars.length !== CHARS) throw new RecoveryKeyError();
  let n = 0n;
  for (const c of chars) {
    const v = ALPHABET.indexOf(c);
    if (v === -1) throw new RecoveryKeyError();
    n = (n << 5n) | BigInt(v);
  }
  const key = Buffer.from((n >> 4n).toString(16).padStart(64, "0"), "hex");
  if ((n & 15n) !== checkBits(key)) throw new MistypedRecoveryKeyError();
  return key;
}

export function checkValueOf(key: Buffer, userId: string): Buffer {
  const k = Buffer.from(
    hkdfSync("sha256", key, Buffer.alloc(0), "aios vault check v1", 32),
  );
  try {
    return createHmac("sha256", k).update(userId).digest();
  } finally {
    k.fill(0);
  }
}

export type Wrapped = {
  v: 1;
  kdf: KdfParams;
  salt: string;
  nonce: string;
  wrapped: string;
};

async function kekOf(
  passphrase: string,
  salt: Buffer,
  kdf: KdfParams,
): Promise<Buffer> {
  const bytes = await argon2id({
    password: passphrase.normalize("NFC"),
    salt,
    memorySize: kdf.memoryKiB,
    iterations: kdf.iterations,
    parallelism: kdf.parallelism,
    hashLength: 32,
    outputType: "binary",
  });
  try {
    return Buffer.from(bytes);
  } finally {
    bytes.fill(0);
  }
}

export async function wrapKey(
  key: Buffer,
  passphrase: string,
  bind: string,
): Promise<Wrapped> {
  const salt = randomBytes(16);
  const kek = await kekOf(passphrase, salt, VAULT_KDF);
  try {
    const s = await seal(kek, key, Buffer.from(bind));
    return {
      v: 1,
      kdf: { ...VAULT_KDF },
      salt: salt.toString("base64"),
      nonce: s.nonce.toString("base64"),
      wrapped: s.ciphertext.toString("base64"),
    };
  } finally {
    kek.fill(0);
  }
}

export async function unwrapKey(
  w: Wrapped,
  passphrase: string,
  bind: string,
): Promise<Buffer> {
  // Read once, so a getter cannot pass the check and then derive with less.
  const { memoryKiB, iterations, parallelism } = w.kdf;
  const kdf = { memoryKiB, iterations, parallelism };
  for (const k of ["memoryKiB", "iterations", "parallelism"] as const) {
    if (!Number.isSafeInteger(kdf[k]) || kdf[k] < KDF_FLOOR[k]) {
      throw new RangeError("The key file's settings are below the floor");
    }
  }
  const kek = await kekOf(passphrase, Buffer.from(w.salt, "base64"), kdf);
  try {
    const key = await open(
      kek,
      {
        ciphertext: Buffer.from(w.wrapped, "base64"),
        nonce: Buffer.from(w.nonce, "base64"),
      },
      Buffer.from(bind),
    );
    if (key.length !== 32) throw new DecryptError();
    return key;
  } catch (e) {
    if (e instanceof DecryptError) throw new WrongPassphraseError();
    throw e;
  } finally {
    kek.fill(0);
  }
}

export const bindOf = (origin: string, userId: string) =>
  `aios vault key v1\n${origin}\n${userId}`;

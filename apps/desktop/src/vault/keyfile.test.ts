import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "vitest";
import type { Keychain } from "../secrets.js";
import type { Wrapped } from "./key.js";
import { keyFilePath, readKeyFile, writeKeyFile } from "./keyfile.js";

const reversed = (b: Buffer) => Buffer.from(b).reverse();
/** Seals by reversing the bytes, so the file is not the plain JSON. */
const keychain: Keychain = {
  available: () => true,
  seal: (text) => reversed(Buffer.from(text)),
  open: (sealed) => reversed(sealed).toString(),
};

const wrapped = (n: number): Wrapped => ({
  v: 1,
  kdf: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
  salt: Buffer.alloc(16, n).toString("base64"),
  nonce: Buffer.alloc(12, n).toString("base64"),
  wrapped: Buffer.alloc(48, n).toString("base64"),
});

const ORIGIN = "https://aios.example.com";
const fresh = () => mkdtempSync(join(tmpdir(), "aios-keyfile-"));

test("the key file is 0600", () => {
  const path = keyFilePath(fresh(), ORIGIN, "u1");
  writeKeyFile(path, keychain, wrapped(1));
  expect(readKeyFile(path, keychain)).toEqual(wrapped(1));
  expect(basename(dirname(path))).toBe("vault");
  expect(basename(path)).toMatch(/^[0-9a-f]{32}\.bin$/);
  expect(readFileSync(path).toString()).not.toContain('"salt"');
  // Windows has no POSIX mode bits.
  if (process.platform !== "win32")
    expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("a second write keeps the first file beside it under an .old- name", () => {
  const path = keyFilePath(fresh(), ORIGIN, "u1");
  writeKeyFile(path, keychain, wrapped(1));
  writeKeyFile(path, keychain, wrapped(2));
  writeKeyFile(path, keychain, wrapped(3));
  expect(readKeyFile(path, keychain)).toEqual(wrapped(3));
  const old = readdirSync(dirname(path)).filter((f) =>
    f.startsWith(`${basename(path)}.old-`),
  );
  expect(old).toHaveLength(2);
  const kept = old.map((f) => readKeyFile(join(dirname(path), f), keychain));
  expect(kept).toEqual(expect.arrayContaining([wrapped(1), wrapped(2)]));
});

test("two origins, or two users, have two files", () => {
  const dir = fresh();
  const a = keyFilePath(dir, ORIGIN, "u1");
  expect(keyFilePath(dir, ORIGIN, "u1")).toBe(a);
  expect(keyFilePath(dir, "standalone", "u1")).not.toBe(a);
  expect(keyFilePath(dir, ORIGIN, "u2")).not.toBe(a);
  // The separator keeps "a\nbc" and "ab\nc" apart.
  expect(keyFilePath(dir, "a", "bc")).not.toBe(keyFilePath(dir, "ab", "c"));
});

test("a missing file reads as null, and a file the keychain cannot open throws", () => {
  const path = keyFilePath(fresh(), ORIGIN, "u1");
  expect(readKeyFile(path, keychain)).toBeNull();
  writeKeyFile(path, keychain, wrapped(1));
  const refusing: Keychain = {
    ...keychain,
    open: () => {
      throw new Error(
        "Error while decrypting the ciphertext provided to safeStorage.decryptString.",
      );
    },
  };
  expect(() => readKeyFile(path, refusing)).toThrow();
  writeFileSync(path, keychain.seal('{"v":2}'));
  expect(() => readKeyFile(path, keychain)).toThrow();
});

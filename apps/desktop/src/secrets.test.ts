import * as fs from "node:fs";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  type Keychain,
  newSecrets,
  readSecrets,
  testKeychain,
  writeSecrets,
} from "./secrets.js";

// So one test can make a write stop halfway.
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return { ...real, writeFileSync: vi.fn(real.writeFileSync) };
});

const reversed = (b: Buffer) => Buffer.from(b).reverse();
/** Seals by reversing the bytes, so the file is not the plain JSON. */
const keychain: Keychain = {
  available: () => true,
  seal: (text) => reversed(Buffer.from(text)),
  open: (sealed) => reversed(sealed).toString(),
};

const fresh = () => mkdtempSync(join(tmpdir(), "aios-secrets-"));

test("write then read round-trips", () => {
  const dir = fresh();
  const s = newSecrets();
  writeSecrets(dir, keychain, s);
  expect(readSecrets(dir, keychain)).toEqual(s);
  // Windows has no POSIX mode bits.
  if (process.platform !== "win32")
    expect(statSync(join(dir, "secrets.bin")).mode & 0o777).toBe(0o600);
});

test("the model key is kept, and secrets without one still open", () => {
  const dir = fresh();
  const s = { ...newSecrets(), modelKey: "sk-ant-test" };
  writeSecrets(dir, keychain, s);
  expect(readSecrets(dir, keychain)).toEqual(s);
  const { modelKey: _, ...without } = s;
  writeSecrets(dir, keychain, without);
  expect(readSecrets(dir, keychain)).toEqual(without);
});

test('a missing file is "missing"', () => {
  expect(readSecrets(fresh(), keychain)).toBe("missing");
});

test('a file the keychain cannot open is "unreadable"', () => {
  const dir = fresh();
  writeSecrets(dir, keychain, newSecrets());
  const refusing: Keychain = {
    ...keychain,
    open: () => {
      throw new Error("Error while decrypting the ciphertext provided");
    },
  };
  expect(readSecrets(dir, refusing)).toBe("unreadable");
  // Opened, but not the secrets: another app's entry, or a truncated file.
  writeFileSync(join(dir, "secrets.bin"), keychain.seal('{"pepper":1}'));
  expect(readSecrets(dir, keychain)).toBe("unreadable");
});

test("a write that fails midway leaves the old file", () => {
  const dir = fresh();
  const old = newSecrets();
  writeSecrets(dir, keychain, old);
  vi.mocked(fs.writeFileSync).mockImplementationOnce((path, data) => {
    fs.appendFileSync(path, (data as Buffer).subarray(0, 10));
    throw new Error("ENOSPC: no space left on device");
  });
  expect(() => writeSecrets(dir, keychain, newSecrets())).toThrow("ENOSPC");
  expect(readSecrets(dir, keychain)).toEqual(old);
});

test("the file on disk does not contain the pepper's base64", () => {
  const dir = fresh();
  const s = newSecrets();
  writeSecrets(dir, keychain, s);
  const raw = readFileSync(join(dir, "secrets.bin"), "latin1");
  expect(raw).not.toContain(s.pepper);
  expect(raw).not.toContain(s.password);
});

test("newSecrets makes a 32-byte pepper and a 32-byte backup key, and two calls differ", () => {
  const a = newSecrets();
  const b = newSecrets();
  expect(Buffer.from(a.pepper, "base64")).toHaveLength(32);
  expect(Buffer.from(a.backupKey, "base64")).toHaveLength(32);
  expect(a.backupKeySeen).toBe(false);
  for (const k of ["pepper", "authSecret", "password", "backupKey"] as const)
    expect(a[k]).not.toBe(b[k]);
});

test("the plain test keychain is used only by an unpackaged app that asks for it", () => {
  const plain = { AIOS_TEST_VAULT: "plain" };
  expect(testKeychain(true, plain)).toBeUndefined();
  expect(testKeychain(false, {})).toBeUndefined();
  expect(testKeychain(false, { AIOS_TEST_VAULT: "yes" })).toBeUndefined();
  const v = testKeychain(false, plain);
  expect(v?.available()).toBe(true);
  expect(v?.open(v.seal("x"))).toBe("x");
});

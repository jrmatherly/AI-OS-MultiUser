// @vitest-environment node
import { argon2Sync } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  assertKdfParams,
  checkPassphrase,
  deriveKek,
  KDF_CEILING,
  KDF_DEFAULT,
  KDF_FLOOR,
  WeakKdfError,
} from "./kdf";
import { wrapDek } from "./keys";

const salt = new Uint8Array(16).fill(7);
const fixedDek = Uint8Array.from({ length: 32 }, (_, i) => i);

test("the floor, default and ceiling are the agreed values", () => {
  expect(KDF_FLOOR).toEqual({
    memoryKiB: 19_456,
    iterations: 2,
    parallelism: 1,
  });
  expect(KDF_DEFAULT).toEqual({
    memoryKiB: 65_536,
    iterations: 3,
    parallelism: 1,
  });
  expect(KDF_CEILING).toEqual({
    memoryKiB: 1_048_576,
    iterations: 64,
    parallelism: 16,
  });
});

describe("parameters above the ceiling are refused", () => {
  test.each(["memoryKiB", "iterations", "parallelism"] as const)(
    "%s",
    async (field) => {
      const p = { ...KDF_FLOOR, [field]: KDF_CEILING[field] + 1 };
      expect(() => assertKdfParams(p)).toThrow(WeakKdfError);
      await expect(deriveKek("a passphrase", salt, p)).rejects.toThrow(
        WeakKdfError,
      );
      // At the ceiling, checked only: Argon2id there takes seconds.
      expect(() =>
        assertKdfParams({ ...KDF_FLOOR, [field]: KDF_CEILING[field] }),
      ).not.toThrow();
    },
  );
});

test("iterations of 2^32 + 1, which hash-wasm reads as one pass, are refused", async () => {
  const p = { ...KDF_FLOOR, iterations: 2 ** 32 + 1 };
  expect(() => assertKdfParams(p)).toThrow(WeakKdfError);
  await expect(deriveKek("a passphrase", salt, p)).rejects.toThrow(
    WeakKdfError,
  );
});

test("settings that change between the check and the derivation get the checked cost", async () => {
  let reads = 0;
  const shifty = {
    ...KDF_FLOOR,
    get iterations() {
      reads += 1;
      return reads <= 2 ? 2 : 1;
    },
  };
  const wrap = async (p: typeof KDF_FLOOR) =>
    wrapDek(await deriveKek("a passphrase", salt, p), fixedDek);
  expect(await wrap(shifty)).toEqual(await wrap(KDF_FLOOR));
});

test("a salt longer than 64 bytes is refused", async () => {
  await expect(
    deriveKek("a passphrase", new Uint8Array(65), KDF_FLOOR),
  ).rejects.toThrow(WeakKdfError);
});

test("the key derived at the floor is Node's Argon2id of the NFC passphrase, for NFC and NFD spellings", async () => {
  const nfc = "Crème brûlée à la façon de Zoë";
  const nfd = nfc.normalize("NFD");
  expect(nfd).not.toBe(nfc);
  const raw = argon2Sync("argon2id", {
    message: nfc,
    nonce: salt,
    memory: KDF_FLOOR.memoryKiB,
    passes: KDF_FLOOR.iterations,
    parallelism: KDF_FLOOR.parallelism,
    tagLength: 32,
  });
  const nodeKek = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(raw),
    "AES-KW",
    false,
    ["wrapKey"],
  );
  const expected = await wrapDek(nodeKek, fixedDek);
  for (const spelling of [nfc, nfd]) {
    const kek = await deriveKek(spelling, salt, KDF_FLOOR);
    expect(await wrapDek(kek, fixedDek)).toEqual(expected);
  }
});

describe("parameters below the floor are refused", () => {
  test.each(["memoryKiB", "iterations", "parallelism"] as const)(
    "%s",
    async (field) => {
      for (const value of [KDF_FLOOR[field] - 1, 0, 2.5, Number.NaN]) {
        const p = { ...KDF_FLOOR, [field]: value };
        expect(() => assertKdfParams(p)).toThrow(WeakKdfError);
        await expect(deriveKek("a passphrase", salt, p)).rejects.toThrow(
          WeakKdfError,
        );
      }
      expect(() => assertKdfParams(KDF_FLOOR)).not.toThrow();
    },
  );
});

test("a salt shorter than 16 bytes is refused", async () => {
  await expect(
    deriveKek("a passphrase", new Uint8Array(15), KDF_FLOOR),
  ).rejects.toThrow(WeakKdfError);
});

test("the derived key cannot be exported", async () => {
  const kek = await deriveKek("a passphrase", salt, KDF_FLOOR);
  expect(kek.extractable).toBe(false);
  expect(kek.algorithm.name).toBe("AES-KW");
});

const email = "Uma.Lee@example.com";

test("a 13-character passphrase is refused and a 14-character one with 6 distinct characters is accepted", () => {
  expect(checkPassphrase("abcdefabcdefa", email)).toEqual(expect.any(String));
  expect(checkPassphrase("abcdefabcdefab", email)).toBeNull();
});

test("fourteen identical characters are refused", () => {
  expect(checkPassphrase("x".repeat(14), email)).toEqual(expect.any(String));
  expect(checkPassphrase("abcdeabcdeabcd", email)).toEqual(expect.any(String));
});

test("a passphrase containing the email name is refused, in any letter case", () => {
  for (const p of [
    "my uma.lee horse battery",
    "my UMA.LEE horse battery",
    "my Uma.Lee horse battery",
  ]) {
    expect(checkPassphrase(p, email)).toEqual(expect.any(String));
  }
  expect(checkPassphrase("my uma lee horse battery", email)).toBeNull();
});

test("the email name counts only from 3 code points, and only before an @", () => {
  const p = "a jolly lee and alice walk";
  expect(checkPassphrase(p, "a@example.com")).toBeNull();
  expect(checkPassphrase(p, "jo@example.com")).toBeNull();
  expect(checkPassphrase(p, "lee@example.com")).toEqual(expect.any(String));
  expect(checkPassphrase(p, "alice")).toBeNull();
});

test("an NFD or upper-case email name still matches", () => {
  const p = "chez josé on the hill";
  expect(checkPassphrase(p, "josé@example.com".normalize("NFD"))).toEqual(
    expect.any(String),
  );
  expect(checkPassphrase(p, "JOSÉ@example.com")).toEqual(expect.any(String));
  expect(checkPassphrase(p.normalize("NFD"), "josé@example.com")).toEqual(
    expect.any(String),
  );
});

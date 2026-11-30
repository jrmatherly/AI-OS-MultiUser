// @vitest-environment node
import { describe, expect, test } from "vitest";
import {
  assertKdfParams,
  checkPassphrase,
  deriveKek,
  KDF_FLOOR,
  WeakKdfError,
} from "./kdf";

const salt = new Uint8Array(16).fill(7);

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

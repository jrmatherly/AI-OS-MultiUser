import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { DecryptError } from "./aead.js";
import { pepperUnwrap, pepperWrap } from "./pepper.js";

const context = "user_keys\nalice";

it("pepper wrap round-trips and a wrong pepper fails", async () => {
  const pepper = randomBytes(32);
  const blob = randomBytes(60);
  const wrapped = await pepperWrap(pepper, context, blob);
  expect(await pepperUnwrap(pepper, context, wrapped)).toEqual(blob);
  await expect(
    pepperUnwrap(randomBytes(32), context, wrapped),
  ).rejects.toBeInstanceOf(DecryptError);
});

it("a wrap opens only under the context it was made for", async () => {
  const pepper = randomBytes(32);
  const wrapped = await pepperWrap(pepper, context, randomBytes(60));
  for (const other of ["user_keys\nmal", "recovery_codes\nalice\n0", ""]) {
    await expect(pepperUnwrap(pepper, other, wrapped)).rejects.toBeInstanceOf(
      DecryptError,
    );
  }
});

it("a wrap is a fresh 12-byte nonce, the ciphertext and a 16-byte tag", async () => {
  const pepper = randomBytes(32);
  const blob = randomBytes(60);
  const [a, b] = [
    await pepperWrap(pepper, context, blob),
    await pepperWrap(pepper, context, blob),
  ];
  expect(a.length).toBe(12 + 60 + 16);
  expect(a.subarray(0, 12).equals(b.subarray(0, 12))).toBe(false);
  expect(a.indexOf(blob)).toBe(-1);
});

it("a pepper that is not 32 bytes is refused", async () => {
  await expect(
    pepperWrap(randomBytes(31), context, randomBytes(8)),
  ).rejects.toThrow(/32 bytes/);
});

it("a truncated wrap fails to open", async () => {
  const pepper = randomBytes(32);
  const wrapped = await pepperWrap(pepper, context, randomBytes(8));
  await expect(
    pepperUnwrap(pepper, context, wrapped.subarray(0, 20)),
  ).rejects.toBeInstanceOf(DecryptError);
});

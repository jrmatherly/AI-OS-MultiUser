// @vitest-environment node
import { hkdfSync } from "node:crypto";
import { checkDek, saveUserKey, withUser } from "@aios/core";
import { forEachEngine, stubAuthTables } from "@aios/core/testing";
import { beforeAll, describe, expect, it, test } from "vitest";
import { deriveKek, KDF_FLOOR } from "./kdf";
import {
  type Bytes,
  MalformedRecoveryCodeError,
  makeVerifier,
  newDek,
  newRecoveryCodes,
  openRecoveryCode,
  UnwrapError,
  unwrapDek,
  wrapDek,
} from "./keys";

const salt = crypto.getRandomValues(new Uint8Array(16));
const userId = "user-1";
const sha256 = async (b: Bytes) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", b));

test("a key wraps and unwraps under a derived key", async () => {
  const kek = await deriveKek("correct horse battery", salt, KDF_FLOOR);
  const dek = newDek();
  expect(dek.length).toBe(32);
  const wrapped = await wrapDek(kek, dek);
  // The server takes 40 to 128 bytes.
  expect(wrapped.length).toBe(40);
  expect(await unwrapDek(kek, wrapped)).toEqual(dek);
});

test("a wrong passphrase fails to unwrap", async () => {
  const dek = newDek();
  const wrapped = await wrapDek(
    await deriveKek("correct horse battery", salt, KDF_FLOOR),
    dek,
  );
  const wrong = await deriveKek("correct horse batterz", salt, KDF_FLOOR);
  const e = await unwrapDek(wrong, wrapped).catch((x) => x);
  expect(e).toBeInstanceOf(UnwrapError);
  expect(e.message).toBe("The key did not unwrap");
  expect(e.cause).toBeUndefined();
});

test("the verifier fits the server's lengths", async () => {
  const { verifier, nonce } = await makeVerifier(newDek());
  expect(verifier.length).toBe(33);
  expect(nonce.length).toBe(12);
});

describe("recovery codes", () => {
  const dek = newDek();
  let codes: string[] = [];
  let entries: Awaited<ReturnType<typeof newRecoveryCodes>>["entries"] = [];
  beforeAll(async () => {
    ({ codes, entries } = await newRecoveryCodes(dek, userId));
  });

  test("8 distinct recovery codes are made and each unwraps the key", async () => {
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    expect(entries).toHaveLength(8);
    for (const [i, code] of codes.entries()) {
      expect(code).toMatch(
        /^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/,
      );
      const entry = entries[i] as (typeof entries)[number];
      expect(entry.wrappedDek.length).toBe(40);
      const opened = await openRecoveryCode(code, userId);
      expect(await opened.unwrap(entry.wrappedDek)).toEqual(dek);
    }
  });

  test("a recovery code's proof hashes to the stored proofHash", async () => {
    for (const [i, code] of codes.entries()) {
      const { proof } = await openRecoveryCode(code, userId);
      expect(proof.length).toBe(32);
      expect(entries[i]?.proofHash).toEqual(await sha256(proof));
    }
  });

  test("the proof the server receives does not open the code's wrap", async () => {
    const { proof } = await openRecoveryCode(codes[0] as string, userId);
    const asKek = await crypto.subtle.importKey("raw", proof, "AES-KW", false, [
      "unwrapKey",
    ]);
    await expect(
      unwrapDek(asKek, entries[0]?.wrappedDek as Bytes),
    ).rejects.toThrow(UnwrapError);
  });

  test("a code opens neither another code's wrap nor another user's", async () => {
    const [first, second] = entries;
    const code = codes[0] as string;
    await expect(
      (await openRecoveryCode(code, userId)).unwrap(
        second?.wrappedDek as Bytes,
      ),
    ).rejects.toThrow(UnwrapError);
    await expect(
      (await openRecoveryCode(code, "user-2")).unwrap(
        first?.wrappedDek as Bytes,
      ),
    ).rejects.toThrow(UnwrapError);
  });
});

test("codes use all 32 symbols of the alphabet", async () => {
  // 10 sets are 2,080 symbols; one symbol missing has probability below 32 * (31/32)^2080, about 7e-28.
  const sets = await Promise.all(
    Array.from({ length: 10 }, () => newRecoveryCodes(newDek(), userId)),
  );
  const seen = new Set(
    sets.flatMap((s) => [...s.codes.join("").replace(/-/g, "")]),
  );
  expect([...seen].sort().join("")).toBe("0123456789ABCDEFGHJKMNPQRSTVWXYZ");
});

test("a code's proof and wrapping key are HKDF-SHA-256 of the code, salted with the user id", async () => {
  const code = "0123456789ABCDEFGHJKMNPQRS";
  const hkdf = (info: string) =>
    new Uint8Array(hkdfSync("sha256", code, userId, info, 32));
  const nodeWrapKey = await crypto.subtle.importKey(
    "raw",
    hkdf("aios-recovery-wrap-v1"),
    "AES-KW",
    false,
    ["wrapKey"],
  );
  const dek = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
  const nodeWrap = await wrapDek(nodeWrapKey, dek);
  const opened = await openRecoveryCode(code, userId);
  expect(opened.proof).toEqual(hkdf("aios-recovery-proof-v1"));
  expect(await opened.unwrap(nodeWrap)).toEqual(dek);
});

test("a code is read in any case, with spaces or hyphens, and I, L, O as 1, 1, 0", async () => {
  const canonical = "0123456789ABCDEFGHJKMNPQRS";
  const { proof } = await openRecoveryCode(canonical, userId);
  for (const typed of [
    "0123-4567-89AB-CDEF-GHJK-MNPQ-RS",
    "o123 4567 89ab cdef ghjk mnpq rs",
    "OI23-4567-89AB-CDEF-GHJK-MNPQ-RS",
    "0L23456789abcdefghjkmnpqrs",
  ]) {
    expect((await openRecoveryCode(typed, userId)).proof).toEqual(proof);
  }
});

test("a malformed recovery code is refused", async () => {
  for (const bad of [
    "",
    "0123456789ABCDEFGHJKMNPQR",
    "0123456789ABCDEFGHJKMNPQRST",
    "0123456789ABCDEFGHJKMNPQRU",
    "0123456789ABCDEFGHJKMNPQR!",
    "0123456789ABCDEFGHJKMNPQR_",
  ]) {
    const e = await openRecoveryCode(bad, userId).catch((x) => x);
    expect(e).toBeInstanceOf(MalformedRecoveryCodeError);
    expect(e.message).toBe("The recovery code is not valid");
  }
});

// Here rather than in apps/server: apps/web already dev-depends on the server, and turbo refuses the cycle.
forEachEngine(
  "client key material on the server",
  (ctx) => {
    it("the verifier made here is accepted by the server's checkDek", async () => {
      const userId = "vera";
      const dek = newDek();
      const kdfSalt = crypto.getRandomValues(new Uint8Array(16));
      const { verifier, nonce } = await makeVerifier(dek);
      const { entries } = await newRecoveryCodes(dek, userId);
      const input = {
        clientWrappedDek: Buffer.from(
          await wrapDek(
            await deriveKek("a passphrase", kdfSalt, KDF_FLOOR),
            dek,
          ),
        ),
        kdfSalt: Buffer.from(kdfSalt),
        kdfParams: KDF_FLOOR,
        verifier: Buffer.from(verifier),
        verifierNonce: Buffer.from(nonce),
        recovery: entries.map((r) => ({
          wrappedDek: Buffer.from(r.wrappedDek),
          proofHash: Buffer.from(r.proofHash),
        })),
      };
      const as = <T>(fn: Parameters<typeof withUser<T>>[2]) =>
        withUser(ctx.db, userId, fn);
      const pepper = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
      await as((trx) => saveUserKey(trx, pepper, userId, input));
      expect(await as((trx) => checkDek(trx, userId, Buffer.from(dek)))).toBe(
        true,
      );
      expect(
        await as((trx) => checkDek(trx, userId, Buffer.from(newDek()))),
      ).toBe(false);
    });
  },
  { authMigrations: stubAuthTables },
);

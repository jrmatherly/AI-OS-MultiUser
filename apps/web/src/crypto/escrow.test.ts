// @vitest-environment node
import { expect, test, vi } from "vitest";
import {
  combineShares,
  custodianKey,
  EscrowUnsupportedError,
  keyFingerprint,
  openShare,
  requestFingerprint,
  SEALED_SHARE_BYTES,
  ShareOpenError,
  sealShare,
  splitKey,
  storedContext,
} from "./escrow";
import { type Bytes, MalformedRecoveryCodeError, newDek } from "./keys";

const CODE = "0123456789ABCDEFGHJKMNPQRS";
const context = storedContext("user-1", "custodian-a");
/** The shares of a fresh 2-of-3 split, typed as present. */
const sharesOf = async (dek: Bytes) =>
  (await splitKey(dek, 3, 2)) as [Bytes, Bytes, Bytes];

test("any two of three shares rebuild the key", async () => {
  const dek = newDek();
  const shares = await sharesOf(dek);
  for (const [i, j] of [
    [0, 1],
    [0, 2],
    [1, 2],
  ] as const) {
    expect(await combineShares([shares[i], shares[j]])).toEqual(dek);
  }
});

test("one share is refused", async () => {
  const [one] = await sharesOf(newDek());
  await expect(combineShares([one])).rejects.toThrow();
});

test("a share from another split rebuilds a wrong key with no error", async () => {
  const dek = newDek();
  const other = newDek();
  const [a] = await sharesOf(dek);
  const [, b] = await sharesOf(other);
  const wrong = await combineShares([a, b]);
  expect(wrong).toHaveLength(32);
  expect(wrong).not.toEqual(dek);
  expect(wrong).not.toEqual(other);
});

test("a sealed share is 93 bytes and opens with the custodian's key", async () => {
  const [share] = await sharesOf(newDek());
  expect(share).toHaveLength(33);
  const { privateKey, publicKey } = await custodianKey(CODE, "custodian-a");
  const sealed = await sealShare(share, publicKey, context);
  expect(sealed).toHaveLength(SEALED_SHARE_BYTES);
  expect(SEALED_SHARE_BYTES).toBe(93);
  expect(await openShare(sealed, privateKey, context)).toEqual(share);
});

test("a sealed share does not open under another context", async () => {
  const [share] = await sharesOf(newDek());
  const { privateKey, publicKey } = await custodianKey(CODE, "custodian-a");
  const sealed = await sealShare(share, publicKey, context);
  await expect(
    openShare(sealed, privateKey, storedContext("user-2", "custodian-a")),
  ).rejects.toThrow(ShareOpenError);
});

test("a sealed share does not open with another custodian's key", async () => {
  const [share] = await sharesOf(newDek());
  const a = await custodianKey(CODE, "custodian-a");
  const b = await custodianKey(CODE, "custodian-b");
  const sealed = await sealShare(share, a.publicKey, context);
  await expect(openShare(sealed, b.privateKey, context)).rejects.toThrow(
    ShareOpenError,
  );
});

test("the same code and user give the same key, and another user gives another", async () => {
  const one = await custodianKey(CODE, "custodian-a");
  // Typed differently, read the same as recovery codes are.
  const again = await custodianKey(
    "0123-4567-89ab-cdef-ghjk-mnpq-rs",
    "custodian-a",
  );
  const other = await custodianKey(CODE, "custodian-b");
  expect(one.publicKey).toHaveLength(32);
  expect(again.publicKey).toEqual(one.publicKey);
  expect(other.publicKey).not.toEqual(one.publicKey);
});

test("a custodian's private key cannot be exported", async () => {
  const { privateKey } = await custodianKey(CODE, "custodian-a");
  await expect(crypto.subtle.exportKey("jwk", privateKey)).rejects.toThrow();
});

test("a mistyped code is refused before any key is derived", async () => {
  await expect(
    custodianKey("0123456789ABCDEFGHJKMNPQRU", "custodian-a"),
  ).rejects.toThrow(MalformedRecoveryCodeError);
});

test("fingerprints of the fixed vector", async () => {
  const vector = Uint8Array.from({ length: 32 }, (_, i) => i);
  const key = await keyFingerprint(vector);
  const request = await requestFingerprint(vector);
  expect(key).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(request).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(key).toBe("CC6WTAB6RGSPD48JAH4BQCJV9Z");
  expect(request).toBe("CC6W-TAB6-RGSP-D48J");
});

test("a browser without X25519 gets EscrowUnsupportedError", async () => {
  const { publicKey } = await custodianKey(CODE, "custodian-a");
  const spy = vi
    .spyOn(crypto.subtle, "importKey")
    .mockRejectedValue(new DOMException("no curve", "NotSupportedError"));
  try {
    await expect(
      sealShare(new Uint8Array(33), publicKey, context),
    ).rejects.toThrow(EscrowUnsupportedError);
  } finally {
    spy.mockRestore();
  }
});

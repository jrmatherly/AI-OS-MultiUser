// @vitest-environment node
// Node has no IndexedDB, so these run the request code's path alone.
import { expect, test } from "vitest";
import {
  openShare,
  releaseContext,
  ShareOpenError,
  sealShare,
  x25519FromCode,
} from "./escrow";
import { MalformedRecoveryCodeError } from "./keys";
import { newRequestKey, requestKey, requestPublicKey } from "./request-key";

const context = releaseContext("req-1", "custodian-a");

test("the same code and request id give the same public key, and another request id gives another", async () => {
  const { publicKey, code } = await newRequestKey("req-1");
  expect(publicKey).toHaveLength(32);
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  const again = await x25519FromCode(code, "req-1", "aios request v1");
  const other = await x25519FromCode(code, "req-2", "aios request v1");
  expect(again.publicKey).toEqual(publicKey);
  expect(other.publicKey).not.toEqual(publicKey);
});

test("a share sealed to a new request key opens with the key derived from its code", async () => {
  const { publicKey, code } = await newRequestKey("req-1");
  const share = crypto.getRandomValues(new Uint8Array(33));
  const sealed = await sealShare(share, publicKey, context);
  const key = await requestKey("req-1", code);
  expect(await openShare(sealed, key as CryptoKey, context)).toEqual(share);
  const elsewhere = await requestKey("req-2", code);
  await expect(
    openShare(sealed, elsewhere as CryptoKey, context),
  ).rejects.toThrow(ShareOpenError);
});

test("with no stored key and no code there is no key", async () => {
  expect(await requestKey("req-1")).toBeNull();
  expect(await requestPublicKey("req-1")).toBeNull();
});

test("the public key derived again from the code is the request's", async () => {
  const { publicKey, code } = await newRequestKey("req-1");
  expect(await requestPublicKey("req-1", code)).toEqual(publicKey);
  expect(await requestPublicKey("req-2", code)).not.toEqual(publicKey);
});

test("a mistyped request code is refused", async () => {
  await expect(
    requestKey("req-1", "0123456789ABCDEFGHJKMNPQRU"),
  ).rejects.toThrow(MalformedRecoveryCodeError);
});

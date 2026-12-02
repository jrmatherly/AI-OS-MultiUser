// WebCrypto alone (globalThis.crypto, the browser API) wrapping 33 bytes to a public key.
import assert from "node:assert/strict";
const { subtle } = crypto;
const enc = new TextEncoder();
// ECIES: ephemeral ECDH, HKDF-SHA-256, AES-256-GCM. `alg` is X25519 or P-256.
async function sealTo(alg, pub, plain, info) {
  const eph = await subtle.generateKey(alg, true, ["deriveBits"]);
  const z = await subtle.deriveBits({ name: alg.name, public: pub }, eph.privateKey, 256);
  const ephPub = new Uint8Array(await subtle.exportKey("raw", eph.publicKey));
  const k = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: ephPub, info: enc.encode(info) },
    await subtle.importKey("raw", z, "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { ephPub, iv, ct: new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(info) }, k, plain)) };
}
async function openWith(alg, priv, { ephPub, iv, ct }, info) {
  const pub = await subtle.importKey("raw", ephPub, alg, false, []);
  const z = await subtle.deriveBits({ name: alg.name, public: pub }, priv, 256);
  const k = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: ephPub, info: enc.encode(info) },
    await subtle.importKey("raw", z, "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(info) }, k, ct));
}
const share = crypto.getRandomValues(new Uint8Array(33));
for (const alg of [{ name: "X25519" }, { name: "ECDH", namedCurve: "P-256" }]) {
  const kp = await subtle.generateKey(alg, false, ["deriveBits"]);
  const boxed = await sealTo(alg, kp.publicKey, share, "escrow\nuser1\ncustodianA");
  assert.deepEqual(await openWith(alg, kp.privateKey, boxed, "escrow\nuser1\ncustodianA"), share);
  await assert.rejects(openWith(alg, kp.privateKey, boxed, "escrow\nuser2\ncustodianA"));
  console.log("ok:", alg.namedCurve ?? alg.name, "sealed bytes", boxed.ephPub.length + boxed.iv.length + boxed.ct.length);
}
// An X25519 private key derived from a typed code, as the recovery codes derive their AES key today.
const code = "0123456789ABCDEFGHJKMNPQRS";
const base = await subtle.importKey("raw", enc.encode(code), "HKDF", false, ["deriveBits"]);
const seed = new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.encode("custodianA"), info: enc.encode("aios-custodian-key-v1") }, base, 256));
const pkcs8 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20, ...seed]);
const priv = await subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, true, ["deriveBits"]);
const jwk = await subtle.exportKey("jwk", priv);
const pub = await subtle.importKey("jwk", { kty: "OKP", crv: "X25519", x: jwk.x }, { name: "X25519" }, true, []);
const boxed = await sealTo({ name: "X25519" }, pub, share, "ctx");
const again = await subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, ["deriveBits"]);
assert.deepEqual(await openWith({ name: "X25519" }, again, boxed, "ctx"), share);
console.log("ok: X25519 key pair derived from a code by HKDF, public half read from the JWK, opens what was sealed to it");
// RSA-OAEP wrapKey of an AES key, the Bitwarden shape.
const rsa = await subtle.generateKey({ name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, false, ["wrapKey", "unwrapKey"]);
const aes = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
const w = await subtle.wrapKey("raw", aes, rsa.publicKey, "RSA-OAEP");
const u = await subtle.unwrapKey("raw", w, rsa.privateKey, "RSA-OAEP", "AES-GCM", true, ["encrypt"]);
assert.deepEqual(new Uint8Array(await subtle.exportKey("raw", u)), new Uint8Array(await subtle.exportKey("raw", aes)));
console.log("ok: RSA-OAEP-3072 wrapKey", w.byteLength, "bytes");

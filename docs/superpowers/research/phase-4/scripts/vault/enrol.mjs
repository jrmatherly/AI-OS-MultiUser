// Device-to-device vault key transfer with Node's WebCrypto: the server would relay only public keys and the wrap.
import { webcrypto as wc } from "node:crypto";
import assert from "node:assert/strict";
const s = wc.subtle;
const vaultKey = wc.getRandomValues(new Uint8Array(32));

async function run(alg, gen, derive) {
  const neu = await s.generateKey(gen, false, ["deriveBits"]);       // new device, private key not extractable
  const old = await s.generateKey(gen, false, ["deriveBits"]);       // old device, ephemeral
  const neuPub = new Uint8Array(await s.exportKey("raw", neu.publicKey));
  const oldPub = new Uint8Array(await s.exportKey("raw", old.publicKey));
  // The code a person compares: a hash of both public keys, shown on both screens.
  const sas = Buffer.from(await s.digest("SHA-256", Buffer.concat([neuPub, oldPub]))).readUIntBE(0, 5) % 1e10;
  const kek = async (mine, theirs, uses) => {
    const pub = await s.importKey("raw", theirs, gen, false, []);
    const bits = await s.deriveBits({ ...derive, public: pub }, mine.privateKey, 256);
    const base = await s.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    return s.deriveKey({ name: "HKDF", hash: "SHA-256", salt: Buffer.concat([neuPub, oldPub]), info: Buffer.from("aios-vault-enrol-v1") },
      base, { name: "AES-KW", length: 256 }, false, uses);
  };
  const k = await s.importKey("raw", vaultKey, "AES-GCM", true, ["encrypt"]);
  const wrapped = new Uint8Array(await s.wrapKey("raw", k, await kek(old, neuPub, ["wrapKey"]), "AES-KW"));
  const got = await s.unwrapKey("raw", wrapped, await kek(neu, oldPub, ["unwrapKey"]), "AES-KW", "AES-GCM", true, ["encrypt"]);
  assert.deepEqual(new Uint8Array(await s.exportKey("raw", got)), vaultKey);
  // A relay that swaps the new device's public key gets a wrap the real device cannot open, and a different code.
  const evil = await s.generateKey(gen, false, ["deriveBits"]);
  const evilPub = new Uint8Array(await s.exportKey("raw", evil.publicKey));
  const sas2 = Buffer.from(await s.digest("SHA-256", Buffer.concat([evilPub, oldPub]))).readUIntBE(0, 5) % 1e10;
  console.log(alg, { publicKeyBytes: neuPub.length, wrapBytes: wrapped.length, code: String(sas).padStart(10, "0"), codeDiffersUnderSwap: sas !== sas2 });
}
await run("X25519", { name: "X25519" }, { name: "X25519" });
await run("P-256", { name: "ECDH", namedCurve: "P-256" }, { name: "ECDH" });

// A carried recovery key: 32 random bytes as base32, wrapping the vault key with AES-KW (the shape of today's recovery codes).
const rec = wc.getRandomValues(new Uint8Array(32));
const rk = await s.importKey("raw", rec, "AES-KW", false, ["wrapKey", "unwrapKey"]);
const w = await s.wrapKey("raw", await s.importKey("raw", vaultKey, "AES-GCM", true, ["encrypt"]), rk, "AES-KW");
console.log("recovery-key wrap bytes", w.byteLength, "node", process.version);

// Design B end to end: split one user's key 2-of-3, seal each share to a custodian,
// two custodians re-seal their share to the recovering person's one-time key, that person combines.
import assert from "node:assert/strict";
import { split, combine } from "shamir-secret-sharing";
const { subtle } = crypto;
const X = { name: "X25519" }, enc = new TextEncoder();
const kdf = async (z, salt, info, use) => subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) },
  await subtle.importKey("raw", z, "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, [use]);
async function sealTo(pub, plain, info) {
  const eph = await subtle.generateKey(X, true, ["deriveBits"]);
  const ephPub = new Uint8Array(await subtle.exportKey("raw", eph.publicKey));
  const k = await kdf(await subtle.deriveBits({ ...X, public: pub }, eph.privateKey, 256), ephPub, info, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { ephPub, iv, ct: await subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(info) }, k, plain) };
}
async function openWith(priv, { ephPub, iv, ct }, info) {
  const z = await subtle.deriveBits({ ...X, public: await subtle.importKey("raw", ephPub, X, false, []) }, priv, 256);
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(info) }, await kdf(z, ephPub, info, "decrypt"), ct));
}
const custodians = await Promise.all(["A", "B", "C"].map(async (id) => ({ id, ...(await subtle.generateKey(X, false, ["deriveBits"])) })));
// At the user's unlock: the only moment anything holds the data key.
const dek = crypto.getRandomValues(new Uint8Array(32));
const shares = await split(dek, 3, 2);
const stored = await Promise.all(custodians.map((c, i) => sealTo(c.publicKey, shares[i], `escrow\nuser1\n${c.id}`)));
// Recovery: the person makes a one-time key; custodians A and C each open their own share and re-seal it.
const once = await subtle.generateKey(X, false, ["deriveBits"]);
const relayed = [];
for (const i of [0, 2]) {
  const share = await openWith(custodians[i].privateKey, stored[i], `escrow\nuser1\n${custodians[i].id}`); // one share: says nothing about the key
  relayed.push(await sealTo(once.publicKey, share, `escrow-release\nuser1\nreq1\n${custodians[i].id}`));
}
const got = await combine(await Promise.all(relayed.map((r, n) => openWith(once.privateKey, r, `escrow-release\nuser1\nreq1\n${["A", "C"][n]}`))));
assert.deepEqual(got, dek);
// Handover: custodian B re-seals a stored share to a successor without any other custodian.
const succ = await subtle.generateKey(X, false, ["deriveBits"]);
const moved = await sealTo(succ.publicKey, await openWith(custodians[1].privateKey, stored[1], "escrow\nuser1\nB"), "escrow\nuser1\nD");
assert.deepEqual(await combine([await openWith(succ.privateKey, moved, "escrow\nuser1\nD"), shares[0]]), dek);
console.log("ok: 2 of 3 custodians release, only the recipient rebuilds the key; a custodian hands a share to a successor alone");

// 2-of-3 split of a 32-byte key with shamir-secret-sharing 0.0.4 (WebCrypto only inside).
import assert from "node:assert/strict";
import { split, combine } from "shamir-secret-sharing";
const dek = crypto.getRandomValues(new Uint8Array(32));
const shares = await split(dek, 3, 2);
console.log("share length", shares.map((s) => s.length));
for (const [i, j] of [[0, 1], [0, 2], [1, 2], [2, 0]]) {
  assert.deepEqual(await combine([shares[i], shares[j]]), dek);
}
assert.deepEqual(await combine(shares), dek);
// A share from another split gives a wrong key and no error: the caller needs its own check.
const other = await split(crypto.getRandomValues(new Uint8Array(32)), 3, 2);
const wrong = await combine([shares[0], other[1]]);
assert.notDeepEqual(wrong, dek);
await assert.rejects(combine([shares[0]]));
console.log("ok: every pair of 3 shares rebuilds the key; a foreign share gives a wrong key silently; one share is refused");

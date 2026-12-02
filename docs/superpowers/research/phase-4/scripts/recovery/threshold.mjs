// Design A without rebuilding the deployment key: threshold ElGamal on P-256 with @noble/curves 2.4.0.
// Each custodian multiplies the ciphertext's point by their share of the private key; the combiner
// gets the one shared secret for this user's wrap and never the deployment private key.
import assert from "node:assert/strict";
import { p256 } from "@noble/curves/nist.js";
const P = p256.Point, Fn = P.Fn;
const rnd = () => Fn.fromBytes(p256.utils.randomSecretKey());
// Dealer: private key x, shares f(i) for f(t) = x + a*t (threshold 2).
const x = rnd(), a = rnd();
const share = (i) => Fn.add(x, Fn.mul(a, BigInt(i)));
const Y = P.BASE.multiply(x);
// Wrap for one user: ephemeral r, C1 = rG, secret point S = rY.
const r = rnd(), C1 = P.BASE.multiply(r), S = Y.multiply(r);
// Custodians 1 and 3 each return C1 * share. Lagrange at 0 for {1,3}: l1 = 3/(3-1), l3 = 1/(1-3).
const d1 = C1.multiply(share(1)), d3 = C1.multiply(share(3));
const l1 = Fn.mul(3n, Fn.inv(2n)), l3 = Fn.mul(1n, Fn.inv(Fn.neg(2n)));
assert.ok(d1.multiply(l1).add(d3.multiply(l3)).equals(S));
console.log("ok: two partial decryptions combine to the wrap's secret point; needs point addition, which WebCrypto does not expose");

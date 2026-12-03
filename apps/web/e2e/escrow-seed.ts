// The escrow server's seed. Apart from seed.ts, which apps/desktop's e2e
// typecheck reads under node16 resolution, where these source imports do not resolve.
import { type Kit, newMember } from "@aios/server/testing";
import { custodianKey, keyFingerprint } from "../src/crypto/escrow";
import { deriveKek, KDF_FLOOR } from "../src/crypto/kdf";
import {
  type Bytes,
  makeVerifier,
  newDek,
  newRecoveryCodes,
  wrapDek,
} from "../src/crypto/keys";
import type { EscrowSeed, SeedInfo } from "./seed";

// Test-only custodian codes, 26 characters of the code alphabet.
const CUSTODIAN_CODES: Record<keyof EscrowSeed["custodians"], string> = {
  alice: "A1ICEA1ICEA1ICEA1ICEA1ICE0",
  bob: "B0BB0BB0BB0BB0BB0BB0BB0BB0",
  carol: "CARCARCARCARCARCARCARCARC0",
};

const UNSHARED_PASSPHRASE = "amber kettle meadow 58";

const b64 = (b: Bytes) => Buffer.from(b).toString("base64");

/** Posts a key for each custodian, derived from its fixed code as the custodian page derives one. */
async function custodianKeys(kit: Kit) {
  const custodians = {} as EscrowSeed["custodians"];
  const named: string[] = [];
  for (const who of ["alice", "bob", "carol"] as const) {
    const { id } = kit.users[who];
    const code = CUSTODIAN_CODES[who];
    const { publicKey } = await custodianKey(code, id);
    const r = await kit.request(kit.users[who], "POST", "/api/custodian/key", {
      publicKey: b64(publicKey),
    });
    if (r.status !== 204) throw new Error(`seed: key failed: ${r.status}`);
    custodians[who] = { id, code };
    named.push(`${id}:${await keyFingerprint(publicKey)}`);
  }
  return { custodians, named };
}

/** A member whose personal space is set up under codes, as the browser sets one up, so a passphrase opens it. */
async function unshared(kit: Kit) {
  const m = await newMember(kit, "member");
  const dek = newDek();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(UNSHARED_PASSPHRASE, salt, KDF_FLOOR);
  const { verifier, nonce } = await makeVerifier(dek);
  const { entries } = await newRecoveryCodes(dek, m.id);
  const r = await kit.request(m, "POST", "/api/personal/setup", {
    clientWrappedDek: b64(await wrapDek(kek, dek)),
    kdfSalt: b64(salt),
    kdfParams: KDF_FLOOR,
    verifier: b64(verifier),
    verifierNonce: b64(nonce),
    recovery: entries.map((e) => ({
      wrappedDek: b64(e.wrappedDek),
      proofHash: b64(e.proofHash),
    })),
  });
  dek.fill(0);
  if (r.status !== 204) throw new Error(`seed: setup failed: ${r.status}`);
  return {
    email: m.email,
    password: m.password,
    passphrase: UNSHARED_PASSPHRASE,
  };
}

/** The custodians' keys, posted before the escrow server starts, and three members set up without shares. */
export async function escrowSeed(kit: Kit): Promise<Pick<SeedInfo, "escrow">> {
  return {
    escrow: {
      ...(await custodianKeys(kit)),
      unshared: [await unshared(kit), await unshared(kit), await unshared(kit)],
    },
  };
}

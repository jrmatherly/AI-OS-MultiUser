// @vitest-environment node
import { forEachServerEngine, newMember } from "@aios/server/testing";
import { expect, it } from "vitest";
import { deriveKek, KDF_FLOOR } from "./kdf";
import {
  makeVerifier,
  newDek,
  newRecoveryCodes,
  openRecoveryCode,
  unwrapDek,
  wrapDek,
} from "./keys";

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const bytes = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const passphrase = "a long enough passphrase";

async function setupBody(userId: string) {
  const dek = newDek();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(passphrase, salt, KDF_FLOOR);
  const { verifier, nonce } = await makeVerifier(dek);
  const { codes, entries } = await newRecoveryCodes(dek, userId);
  const body = {
    clientWrappedDek: b64(await wrapDek(kek, dek)),
    kdfSalt: b64(salt),
    kdfParams: KDF_FLOOR,
    verifier: b64(verifier),
    verifierNonce: b64(nonce),
    recovery: entries.map((e) => ({
      wrappedDek: b64(e.wrappedDek),
      proofHash: b64(e.proofHash),
    })),
  };
  return { dek, codes, body };
}

forEachServerEngine(
  "the client's key material on the server's routes",
  (get) => {
    it("setup, unlock with the unwrapped key, and a recovery take that opens to the same key", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const { dek, codes, body } = await setupBody(m.id);
      const setup = await kit.request(m, "POST", "/api/personal/setup", body);
      expect(setup.status).toBe(204);

      const material = (await (
        await kit.request(m, "GET", "/api/personal/key-material")
      ).json()) as {
        clientWrappedDek: string;
        kdfSalt: string;
        kdfParams: typeof KDF_FLOOR;
      };
      const kek = await deriveKek(
        passphrase,
        bytes(material.kdfSalt),
        material.kdfParams,
      );
      const unwrapped = await unwrapDek(kek, bytes(material.clientWrappedDek));
      expect(unwrapped).toEqual(dek);
      const unlock = await kit.request(m, "POST", "/api/personal/unlock", {
        dek: b64(unwrapped),
      });
      expect(unlock.status).toBe(204);

      const typed = (codes[3] as string).toLowerCase().replace(/-/g, " ");
      const opened = await openRecoveryCode(typed, m.id);
      const take = await kit.request(m, "POST", "/api/personal/recovery/3", {
        proof: b64(opened.proof),
      });
      expect(take.status).toBe(200);
      const { wrappedDek } = (await take.json()) as { wrappedDek: string };
      expect(await opened.unwrap(bytes(wrappedDek))).toEqual(dek);
    });

    it.each(["memoryKiB", "iterations", "parallelism"] as const)(
      "setup with %s one below the floor answers 400",
      async (field) => {
        const kit = get();
        const m = await newMember(kit, "member");
        const { body } = await setupBody(m.id);
        const r = await kit.request(m, "POST", "/api/personal/setup", {
          ...body,
          kdfParams: { ...KDF_FLOOR, [field]: KDF_FLOOR[field] - 1 },
        });
        expect(r.status).toBe(400);
      },
    );
  },
);

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { DecryptError } from "../crypto/aead.js";
import { type Tx, withSystem, withUser } from "../db/tx.js";
import {
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import {
  checkDek,
  loadKeyMaterial,
  NoUserKeyError,
  RecoveryProofError,
  RecoveryUsedError,
  remainingRecoveryCodes,
  replaceUserKeyWrap,
  saveUserKey,
  sealVerifier,
  takeRecoveryWrap,
} from "./user-keys.js";

const pepper = randomBytes(32);
const kdfParams = { memoryKiB: 65_536, iterations: 3, parallelism: 1 };
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();

/** Key material for one user, with eight recovery codes and the proofs that open them. */
async function material() {
  const dek = randomBytes(32);
  const proofs = Array.from({ length: 8 }, () => randomBytes(32));
  const recovery = proofs.map((p) => ({
    wrappedDek: randomBytes(60),
    proofHash: sha256(p),
  }));
  return {
    dek,
    proofs,
    input: {
      clientWrappedDek: randomBytes(60),
      kdfSalt: randomBytes(16),
      kdfParams,
      ...(await sealVerifier(dek)),
      recovery,
    },
  };
}

forEachEngine(
  "user keys",
  (ctx) => {
    const as = <T>(userId: string, fn: (trx: Tx) => Promise<T>) =>
      withUser(ctx.db, userId, fn);
    const saved = async (userId: string) => {
      const m = await material();
      await as(userId, (trx) => saveUserKey(trx, pepper, userId, m.input));
      return m;
    };

    it("stored key material round-trips through the pepper", async () => {
      const { input } = await saved("ann");
      const { clientWrappedDek, kdfSalt } = input;
      expect(
        await as("ann", (trx) => loadKeyMaterial(trx, pepper, "ann")),
      ).toEqual({ clientWrappedDek, kdfSalt, kdfParams });
      await expect(
        as("ann", (trx) => loadKeyMaterial(trx, randomBytes(32), "ann")),
      ).rejects.toBeInstanceOf(DecryptError);

      const next = {
        clientWrappedDek: randomBytes(60),
        kdfSalt: randomBytes(16),
        kdfParams: { memoryKiB: 131_072, iterations: 4, parallelism: 2 },
      };
      await as("ann", (trx) => replaceUserKeyWrap(trx, pepper, "ann", next));
      expect(
        await as("ann", (trx) => loadKeyMaterial(trx, pepper, "ann")),
      ).toEqual(next);
    });

    it("the stored wrapped key differs from the client's wrapped key", async () => {
      const { input } = await saved("dan");
      const r = await asOwner(
        ctx.db,
        sql<{ k: Uint8Array; r: Uint8Array }>`
          select u.wrapped_dek as k, c.wrapped_dek as r
          from app.user_keys u join app.recovery_codes c using (user_id)
          where user_id = 'dan' and c.idx = 0`,
      );
      const row = r.rows[0];
      if (row === undefined) throw new Error("no row");
      const [k, rec] = [Buffer.from(row.k), Buffer.from(row.r)];
      expect(k.length).toBe(12 + input.clientWrappedDek.length + 16);
      expect(k.indexOf(input.clientWrappedDek)).toBe(-1);
      expect(
        rec.indexOf(input.recovery[0]?.wrappedDek ?? Buffer.alloc(1)),
      ).toBe(-1);
    });

    it("a recovery wrap is released for the right proof, once", async () => {
      const { input, proofs } = await saved("erin");
      const take = () =>
        as("erin", (trx) =>
          takeRecoveryWrap(
            trx,
            pepper,
            "erin",
            3,
            proofs[3] ?? Buffer.alloc(0),
          ),
        );
      expect(await take()).toEqual(input.recovery[3]?.wrappedDek);
      await expect(take()).rejects.toBeInstanceOf(RecoveryUsedError);
      expect(
        await as("erin", (trx) => remainingRecoveryCodes(trx, "erin")),
      ).toBe(7);
    });

    it("a wrong proof releases nothing and uses nothing", async () => {
      const { proofs } = await saved("fay");
      const take = (index: number, proof: Buffer) =>
        as("fay", (trx) => takeRecoveryWrap(trx, pepper, "fay", index, proof));
      // A wrong proof, another code's proof, an index with no code, and no integer.
      for (const [index, proof] of [
        [2, randomBytes(32)],
        [2, proofs[3]],
        [8, proofs[0]],
        [1.5, proofs[1]],
      ] as const) {
        await expect(
          take(index, proof ?? Buffer.alloc(0)),
        ).rejects.toBeInstanceOf(RecoveryProofError);
      }
      expect(await as("fay", (trx) => remainingRecoveryCodes(trx, "fay"))).toBe(
        8,
      );
    });

    it("two concurrent takes of one code release it once", async () => {
      const { proofs } = await saved("gus");
      const results = await Promise.allSettled(
        [0, 1].map(() =>
          as("gus", (trx) =>
            takeRecoveryWrap(
              trx,
              pepper,
              "gus",
              0,
              proofs[0] ?? Buffer.alloc(0),
            ),
          ),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      const failed = results.find((r) => r.status === "rejected");
      expect(failed?.reason).toBeInstanceOf(RecoveryUsedError);
    });

    it("bob cannot read alice's key row", async () => {
      await saved("alice");
      expect(
        await as("bob", (trx) => loadKeyMaterial(trx, pepper, "alice")),
      ).toBeNull();
    });

    it("bob cannot use, count, change or add to another user's keys", async () => {
      const { proofs, input } = await saved("hal");
      await expect(
        as("bob", (trx) =>
          takeRecoveryWrap(trx, pepper, "hal", 0, proofs[0] ?? Buffer.alloc(0)),
        ),
      ).rejects.toBeInstanceOf(RecoveryProofError);
      expect(await as("bob", (trx) => remainingRecoveryCodes(trx, "hal"))).toBe(
        0,
      );
      await expect(
        as("bob", (trx) => replaceUserKeyWrap(trx, pepper, "hal", input)),
      ).rejects.toBeInstanceOf(NoUserKeyError);
      await expect(
        as("bob", (trx) => saveUserKey(trx, pepper, "ivy", input)),
      ).rejects.toThrow(/row-level security/);
      expect(await as("hal", (trx) => remainingRecoveryCodes(trx, "hal"))).toBe(
        8,
      );
      expect(
        await as("hal", (trx) => loadKeyMaterial(trx, pepper, "hal")),
      ).toMatchObject({ clientWrappedDek: input.clientWrappedDek });
    });

    it("the system context sees no key rows", async () => {
      await saved("jo");
      expect(
        await withSystem(ctx.db, (trx) => loadKeyMaterial(trx, pepper, "jo")),
      ).toBeNull();
      expect(
        await withSystem(ctx.db, (trx) => remainingRecoveryCodes(trx, "jo")),
      ).toBe(0);
    });

    it("checkDek is true for the key and false for another", async () => {
      const { dek } = await saved("kim");
      const check = (key: Buffer, userId = "kim") =>
        as(userId, (trx) => checkDek(trx, userId, key));
      expect(await check(dek)).toBe(true);
      expect(await check(randomBytes(32))).toBe(false);
      expect(await check(dek.subarray(0, 16))).toBe(false);
      expect(await check(dek, "nobody")).toBe(false);
    });

    it("the database refuses a nonce that is not 12 bytes", async () => {
      const { input } = await material();
      await expect(
        as("lee", (trx) =>
          saveUserKey(trx, pepper, "lee", {
            ...input,
            verifierNonce: randomBytes(11),
          }),
        ),
      ).rejects.toThrow(/violates check constraint/);
      const note = randomUUID();
      await asOwner(
        ctx.db,
        sql`
          insert into app.notes (id, scope, owner_id, tier, head_revision)
          values (${note}, 'personal', 'lee', 'standard', 1)`,
      );
      const revision = (n: number, nonce: Buffer) =>
        asOwner(
          ctx.db,
          sql`
            insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
            values (${note}, ${n}, 'lee', ${randomBytes(20)}, ${nonce}, 4)`,
        );
      await expect(revision(1, randomBytes(8))).rejects.toThrow(
        /violates check constraint/,
      );
      await expect(revision(1, randomBytes(12))).resolves.toBeDefined();
    });
  },
  { authMigrations: stubAuthTables },
);

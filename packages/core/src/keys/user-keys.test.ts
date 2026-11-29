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
  replaceRecoveryCodes,
  replaceUserKeyWrap,
  rotateUserKey,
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

/** Rejects with the fixed DecryptError, which carries no bytes and no cause. */
async function expectFixedDecryptError(p: Promise<unknown>) {
  const e = await p.then(
    () => undefined,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DecryptError);
  expect(e.message).toBe("Decryption failed");
  expect(e.cause).toBeUndefined();
}

// Not a transaction: a check that runs any SQL fails with a TypeError, not a RangeError.
const noSql = {} as Tx;

it("saveUserKey refuses bad input before any SQL", async () => {
  const { input } = await material();
  const bad: [Partial<typeof input>, string][] = [
    [{ kdfSalt: randomBytes(15) }, "A KDF salt must be at least 16 bytes"],
    [{ verifierNonce: randomBytes(11) }, "A verifier nonce must be 12 bytes"],
    [{ verifierNonce: randomBytes(13) }, "A verifier nonce must be 12 bytes"],
    [
      { recovery: input.recovery.slice(0, 7) },
      "There must be exactly 8 recovery codes",
    ],
    [
      { recovery: [...input.recovery, ...input.recovery.slice(0, 1)] },
      "There must be exactly 8 recovery codes",
    ],
    [{ recovery: [] }, "There must be exactly 8 recovery codes"],
    [
      {
        recovery: input.recovery.map((r, i) =>
          i === 5 ? { ...r, proofHash: randomBytes(31) } : r,
        ),
      },
      "A recovery proof hash must be 32 bytes",
    ],
    [
      { kdfParams: { ...kdfParams, memoryKiB: 0 } },
      "KDF parameters must be positive integers",
    ],
    [
      { kdfParams: { ...kdfParams, iterations: 1.5 } },
      "KDF parameters must be positive integers",
    ],
    [
      { kdfParams: { ...kdfParams, parallelism: Number.NaN } },
      "KDF parameters must be positive integers",
    ],
  ];
  for (const [change, message] of bad) {
    const e = await saveUserKey(noSql, pepper, "uma", {
      ...input,
      ...change,
    }).catch((x) => x);
    expect(e).toBeInstanceOf(RangeError);
    expect(e.message).toBe(message);
  }
});

it("replaceUserKeyWrap refuses bad input before any SQL", async () => {
  const { input } = await material();
  for (const [change, message] of [
    [{ kdfSalt: randomBytes(8) }, "A KDF salt must be at least 16 bytes"],
    [
      { kdfParams: { ...kdfParams, memoryKiB: -1 } },
      "KDF parameters must be positive integers",
    ],
  ] as const) {
    const e = await replaceUserKeyWrap(noSql, pepper, "uma", {
      ...input,
      ...change,
    }).catch((x) => x);
    expect(e).toBeInstanceOf(RangeError);
    expect(e.message).toBe(message);
  }
});

it("rotateUserKey and replaceRecoveryCodes refuse bad input before any SQL", async () => {
  const { dek, input } = await material();
  const newDek = randomBytes(32);
  const next = { ...input, ...(await sealVerifier(newDek)), dek, newDek };
  for (const [change, message] of [
    [{ newDek: dek }, "The new key must be 32 bytes and not the old one"],
    [
      { newDek: newDek.subarray(0, 31) },
      "The new key must be 32 bytes and not the old one",
    ],
    [{ verifier: input.verifier }, "The verifier must open under the new key"],
    [{ verifierNonce: randomBytes(11) }, "A verifier nonce must be 12 bytes"],
    [{ kdfSalt: randomBytes(8) }, "A KDF salt must be at least 16 bytes"],
    [
      { recovery: input.recovery.slice(1) },
      "There must be exactly 8 recovery codes",
    ],
  ] as const) {
    const e = await rotateUserKey(noSql, pepper, "uma", {
      ...next,
      ...change,
    }).catch((x) => x);
    expect(e).toBeInstanceOf(RangeError);
    expect(e.message).toBe(message);
  }
  const e = await replaceRecoveryCodes(
    noSql,
    pepper,
    "uma",
    input.recovery.slice(1),
  ).catch((x) => x);
  expect(e).toBeInstanceOf(RangeError);
  expect(e.message).toBe("There must be exactly 8 recovery codes");
});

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

    // asOwner stands in for someone with write access to the live database.
    it("another user's wrapped key copied into mal's row does not unwrap for mal", async () => {
      await saved("nat");
      await saved("mal");
      await asOwner(
        ctx.db,
        sql`
        update app.user_keys m set wrapped_dek = n.wrapped_dek, kdf_salt = n.kdf_salt
        from app.user_keys n where n.user_id = 'nat' and m.user_id = 'mal'`,
      );
      await expectFixedDecryptError(
        as("mal", (trx) => loadKeyMaterial(trx, pepper, "mal")),
      );
    });

    it("a recovery wrap copied into the key row does not unwrap as the key", async () => {
      await saved("ola");
      await asOwner(
        ctx.db,
        sql`
        update app.user_keys u set wrapped_dek = c.wrapped_dek
        from app.recovery_codes c
        where c.user_id = 'ola' and c.idx = 0 and u.user_id = 'ola'`,
      );
      await expectFixedDecryptError(
        as("ola", (trx) => loadKeyMaterial(trx, pepper, "ola")),
      );
    });

    it("a recovery wrap copied to another index is not released and the code stays unused", async () => {
      const { proofs } = await saved("pia");
      await asOwner(
        ctx.db,
        sql`
        update app.recovery_codes c1 set wrapped_dek = c0.wrapped_dek
        from app.recovery_codes c0
        where c0.user_id = 'pia' and c0.idx = 0 and c1.user_id = 'pia' and c1.idx = 1`,
      );
      // Counted in the same transaction, so a rollback cannot hide a used code.
      const remaining = await as("pia", async (trx) => {
        await expectFixedDecryptError(
          takeRecoveryWrap(trx, pepper, "pia", 1, proofs[1] ?? Buffer.alloc(0)),
        );
        return remainingRecoveryCodes(trx, "pia");
      });
      expect(remaining).toBe(8);
    });

    it("the database refuses a nonce that is not 12 bytes", async () => {
      const { input } = await material();
      await expect(
        asOwner(
          ctx.db,
          sql`
            insert into app.user_keys (user_id, wrapped_dek, kdf_salt, kdf_params, verifier, verifier_nonce)
            values ('lee', ${input.clientWrappedDek}, ${input.kdfSalt}, '{}'::jsonb,
              ${input.verifier}, ${randomBytes(11)})`,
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

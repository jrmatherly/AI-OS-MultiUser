import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { DecryptError, openNote } from "../crypto/aead.js";
import { type Tx, withSystem, withUser } from "../db/tx.js";
import { folderStored, turnFolderOff, turnFolderOn } from "../notes/folder.js";
import { createNote, getNote, NotFoundError } from "../notes/repo.js";
import type { Actor } from "../policy/actor.js";
import {
  claimFinish,
  claimNow,
  finishRun,
  openAnswer,
  sweepSchedules,
} from "../schedules/runs.js";
import { createSchedule } from "../schedules/schedules.js";
import {
  asAuthOwner,
  asOwner,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";
import { ownFolderKey, serverFolderKey } from "./folder-key.js";
import {
  checkDek,
  loadKeyMaterial,
  lockPersonalSpace,
  NoUserKeyError,
  purgePersonalSpace,
  RecoveryProofError,
  RecoveryUsedError,
  remainingRecoveryCodes,
  replaceRecoveryCodes,
  replaceUserKeyWrap,
  rotateUserKey,
  saveUserKey,
  sealVerifier,
  takeRecoveryWrap,
  WrongKeyError,
} from "./user-keys.js";

// Every buffer pepperUnwrap hands out, so a test can see whether it was zero-filled.
const unwrapped = vi.hoisted(() => [] as Buffer[]);
vi.mock("../crypto/pepper.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../crypto/pepper.js")>();
  return {
    ...real,
    pepperUnwrap: async (...args: Parameters<typeof real.pepperUnwrap>) => {
      const b = await real.pepperUnwrap(...args);
      unwrapped.push(b);
      return b;
    },
  };
});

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
      dek: randomBytes(32),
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
  const e = await replaceRecoveryCodes(noSql, pepper, "uma", {
    dek,
    recovery: input.recovery.slice(1),
  }).catch((x) => x);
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
      const { dek, input } = await saved("ann");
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
      await as("ann", (trx) =>
        replaceUserKeyWrap(trx, pepper, "ann", { ...next, dek }),
      );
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
      const { dek, proofs, input } = await saved("hal");
      await expect(
        as("bob", (trx) =>
          takeRecoveryWrap(trx, pepper, "hal", 0, proofs[0] ?? Buffer.alloc(0)),
        ),
      ).rejects.toBeInstanceOf(RecoveryProofError);
      expect(await as("bob", (trx) => remainingRecoveryCodes(trx, "hal"))).toBe(
        0,
      );
      await expect(
        as("bob", (trx) =>
          replaceUserKeyWrap(trx, pepper, "hal", { ...input, dek }),
        ),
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

    const keyRows = async (userId: string) =>
      (
        await asOwner(
          ctx.db,
          sql`
            select u.wrapped_dek, u.kdf_salt, u.kdf_params::text as kdf_params,
              u.verifier, u.verifier_nonce, u.rotated_at,
              c.idx, c.wrapped_dek as code_wrap, c.proof_hash, c.used_at
            from app.user_keys u join app.recovery_codes c using (user_id)
            where user_id = ${userId} order by c.idx`,
        )
      ).rows;

    it("a key change with the wrong key is WrongKeyError and changes nothing, with no revisions too", async () => {
      await saved("quin");
      const before = await keyRows("quin");
      expect(before).toHaveLength(8);
      const wrong = randomBytes(32);
      const newDek = randomBytes(32);
      const next = await material();
      const verifier = await sealVerifier(newDek);
      for (const change of [
        (trx: Tx) =>
          replaceUserKeyWrap(trx, pepper, "quin", {
            ...next.input,
            dek: wrong,
          }),
        (trx: Tx) =>
          replaceRecoveryCodes(trx, pepper, "quin", {
            dek: wrong,
            recovery: next.input.recovery,
          }),
        (trx: Tx) =>
          rotateUserKey(trx, pepper, "quin", {
            ...next.input,
            ...verifier,
            dek: wrong,
            newDek,
          }),
      ]) {
        await expect(as<unknown>("quin", change)).rejects.toBeInstanceOf(
          WrongKeyError,
        );
      }
      expect(await keyRows("quin")).toEqual(before);
    });

    it("a rotation marks the data key changed, and a passphrase change does not", async () => {
      const { dek } = await saved("rhea");
      const changedAt = async () =>
        (
          await asOwner(
            ctx.db,
            sql<{ at: Date | null }>`
              select dek_changed_at as at from app.user_keys where user_id = 'rhea'`,
          )
        ).rows[0]?.at;
      expect(await changedAt()).toBeNull();
      const next = await material();
      await as("rhea", (trx) =>
        replaceUserKeyWrap(trx, pepper, "rhea", { ...next.input, dek }),
      );
      expect(await changedAt()).toBeNull();
      const newDek = randomBytes(32);
      const verifier = await sealVerifier(newDek);
      await as("rhea", (trx) =>
        rotateUserKey(trx, pepper, "rhea", {
          ...next.input,
          ...verifier,
          dek,
          newDek,
        }),
      );
      expect(await changedAt()).toBeInstanceOf(Date);
    });

    it("a new personal key makes a new folder key, and both the person and the server open every folder note", async () => {
      for (const [id, isOn] of [
        ["uri", true],
        ["val", false],
      ] as const) {
        await asAuthOwner(
          ctx.db,
          sql`insert into auth.member (id, "organizationId", "userId", role)
            values (${id}, 'o1', ${id}, 'member')`,
        );
        const { dek } = await saved(id);
        const run = <T>(fn: (trx: Tx) => Promise<T>) => as(id, fn);
        const actor: Actor = {
          userId: id,
          sessionId: `s-${id}`,
          orgRole: "member",
          teamIds: [],
        };
        await run((trx) => turnFolderOn(trx, pepper, id, dek));
        const make = async (path: string, automation?: true) =>
          (
            await run((trx) =>
              createNote(
                trx,
                actor,
                { scope: "personal", ownerId: id },
                {
                  path,
                  title: path,
                  body: path,
                  ...(automation && { automation }),
                },
                dek,
              ),
            )
          ).id;
        const inside = [await make("a.md", true), await make("b.md", true)];
        const gone = await make("gone.md", true);
        const outside = await make("out.md");
        // As no code of ours leaves one: deleted and still in the folder.
        await asOwner(
          ctx.db,
          sql`update app.notes set deleted_at = now() where id = ${gone}`,
        );
        const old = await run((trx) => ownFolderKey(trx, id, dek));
        if (old === undefined) throw new Error("no folder key");
        if (!isOn) await run((trx) => turnFolderOff(trx, id));

        const newDek = randomBytes(32);
        const next = await material();
        const verifier = await sealVerifier(newDek);
        await run((trx) =>
          rotateUserKey(trx, pepper, id, {
            ...next.input,
            ...verifier,
            dek,
            newDek,
          }),
        );

        expect(await run((trx) => folderStored(trx, id))).toEqual({
          key: isOn,
          empty: false,
        });
        const own = await run((trx) => ownFolderKey(trx, id, newDek));
        if (own === undefined) throw new Error("no folder key");
        expect(own).not.toEqual(old);
        const server = await run((trx) => serverFolderKey(trx, pepper, id));
        expect(server).toEqual(isOn ? own : undefined);
        for (const [i, note] of inside.entries()) {
          for (const key of [newDek, { folder: own }]) {
            expect(
              (await run((trx) => getNote(trx, actor, note, key))).body,
            ).toBe(["a.md", "b.md"][i]);
          }
        }
        expect(
          (await run((trx) => getNote(trx, actor, outside, newDek))).body,
        ).toBe("out.md");

        const opens = async (key: Buffer) => {
          const { rows } = await asOwner(
            ctx.db,
            sql<{ note_id: string; ciphertext: Uint8Array; nonce: Uint8Array }>`
              select r.note_id, r.ciphertext, r.nonce from app.note_revisions r
              join app.notes n on n.id = r.note_id
              where n.owner_id = ${id} and n.tier = 'automation'`,
          );
          return Promise.all(
            rows.map((r) =>
              openNote(
                key,
                { ownerId: id, noteId: r.note_id, revision: 1 },
                {
                  ciphertext: Buffer.from(r.ciphertext),
                  nonce: Buffer.from(r.nonce),
                },
              ).then(
                () => true,
                () => false,
              ),
            ),
          );
        };
        expect(await opens(own)).toEqual([true, true, true]);
        for (const key of [old, dek, newDek]) {
          expect(await opens(key)).toEqual([false, false, false]);
        }
      }
    });

    /** A member with a key and two schedules, and a second answer for each of `at`, on one schedule and then the other. */
    const withSecondAnswers = async (userId: string, at: number[]) => {
      await asAuthOwner(
        ctx.db,
        sql`insert into auth.member (id, "organizationId", "userId", role)
          values (${userId}, 'o1', ${userId}, 'member')`,
      );
      const { dek } = await saved(userId);
      const run = <T>(fn: (trx: Tx) => Promise<T>) => as(userId, fn);
      const schedules: string[] = [];
      for (let i = 0; i < 2; i++) {
        const s = await run((trx) =>
          createSchedule(
            trx,
            pepper,
            userId,
            {
              name: "Brief",
              prompt: "What changed?",
              mail: false,
              personal: true,
              at: "07:00",
              days: [1],
              zone: "UTC",
            },
            at[0] ?? 0,
          ),
        );
        schedules.push(s.id);
      }
      const answers: string[] = [];
      for (const [i, now] of at.entries()) {
        const id = await run(async (trx) => {
          const boot = randomUUID();
          const on = schedules[i % 2] ?? "";
          const first = await claimNow(trx, userId, on, now, boot);
          const one = { outcome: "done", answer: "First." } as const;
          await finishRun(trx, pepper, userId, first.runId, one, now);
          const { runId } = await claimFinish(
            trx,
            userId,
            first.runId,
            [],
            now,
            boot,
          );
          const two = { outcome: "done", answer: `Second ${i}.`, dek } as const;
          await finishRun(trx, pepper, userId, runId, two, now);
          return runId;
        });
        answers.push(id);
      }
      const read = (runId: string, key: Buffer, now: number) =>
        run((trx) =>
          openAnswer(trx, pepper, userId, runId, [], now, () => key),
        );
      /** Replaces the person's key, and resolves with the new one. */
      const replace = async () => {
        const newDek = randomBytes(32);
        const { input } = await material();
        const verifier = await sealVerifier(newDek);
        await run((trx) =>
          rotateUserKey(trx, pepper, userId, {
            ...input,
            ...verifier,
            dek,
            newDek,
          }),
        );
        return newDek;
      };
      return { dek, answers, read, replace };
    };
    const DAY = 86_400_000;
    const stored = async (runId: string) =>
      (
        await asOwner(
          ctx.db,
          sql`select outcome, sealed, nonce from app.schedule_runs
            where id = ${runId}`,
        )
      ).rows;

    it("a new personal key opens every second answer, and the old one none", async () => {
      const at = Date.parse("2027-01-15T12:00:00Z");
      const now = at + 30 * DAY + 1;
      const { dek, answers, read, replace } = await withSecondAnswers("wyn", [
        at,
        at + DAY,
        at + 2 * DAY,
      ]);
      const [old = "", ...kept] = answers;
      await withSystem(ctx.db, (trx) => sweepSchedules(trx, now));
      const none = [{ outcome: "done", sealed: null, nonce: null }];
      expect(await stored(old)).toEqual(none);

      const newDek = await replace();
      for (const [i, id] of kept.entries()) {
        await expectFixedDecryptError(read(id, dek, now));
        expect(await read(id, newDek, now)).toBe(`Second ${i + 1}.`);
      }
      expect(await stored(old)).toEqual(none);
    });

    it("an answer that does not open is emptied, and the replacement goes on", async () => {
      const now = Date.parse("2027-01-15T12:00:00Z");
      const { answers, read, replace } = await withSecondAnswers("xia", [
        now,
        now + 1,
        now + 2,
      ]);
      const bad = [...answers].sort()[0] ?? "";
      await asOwner(
        ctx.db,
        sql`update app.schedule_runs set sealed = ${randomBytes(40)}
          where id = ${bad}`,
      );
      const newDek = await replace();
      expect(await as("xia", (trx) => checkDek(trx, "xia", newDek))).toBe(true);
      expect(await stored(bad)).toEqual([
        { outcome: "done", sealed: null, nonce: null },
      ]);
      await expect(read(bad, newDek, now)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      for (const [i, id] of answers.entries()) {
        if (id === bad) continue;
        expect(await read(id, newDek, now)).toBe(`Second ${i}.`);
      }
    });

    it("a code already used releases nothing and zero-fills what it unwrapped", async () => {
      const { proofs } = await saved("rae");
      const take = () =>
        as("rae", (trx) =>
          takeRecoveryWrap(trx, pepper, "rae", 2, proofs[2] ?? Buffer.alloc(0)),
        );
      const first = await take();
      unwrapped.length = 0;
      await expect(take()).rejects.toBeInstanceOf(RecoveryUsedError);
      expect(unwrapped).toHaveLength(1);
      const [again] = unwrapped as [Buffer];
      expect(again.equals(Buffer.alloc(again.length))).toBe(true);
      expect(first.equals(Buffer.alloc(first.length))).toBe(false);
    });

    it("lockPersonalSpace leaves the transaction's lock_timeout as it found it", async () => {
      const show = async (trx: Tx) =>
        (
          await sql<{
            t: string;
          }>`select current_setting('lock_timeout') as t`.execute(trx)
        ).rows[0]?.t;
      const [before, after] = await as("sam", async (trx) => {
        const b = await show(trx);
        await lockPersonalSpace(trx, "sam");
        return [b, await show(trx)];
      });
      expect(after).toBe(before);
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

    it("a purge deletes schedules, answers and key, and no one else's", async () => {
      const now = Date.parse("2027-01-15T12:00:00Z");
      const member = (userId: string, role: string) =>
        asAuthOwner(
          ctx.db,
          sql`insert into auth.member (id, "organizationId", "userId", role)
            values (${userId}, 'o1', ${userId}, ${role})`,
        );
      await member("own", "owner");
      for (const userId of ["sam", "tess"]) {
        await member(userId, "member");
        await as(userId, async (trx) => {
          const s = await createSchedule(
            trx,
            pepper,
            userId,
            {
              name: "Brief",
              prompt: "What changed?",
              mail: false,
              personal: false,
              at: "07:00",
              days: [1],
              zone: "UTC",
            },
            now,
          );
          const { runId } = await claimNow(
            trx,
            userId,
            s.id,
            now,
            randomUUID(),
          );
          const end = { outcome: "done", answer: "Nothing." } as const;
          await finishRun(trx, pepper, userId, runId, end, now);
        });
      }
      const left = async () =>
        (
          await asOwner(
            ctx.db,
            sql<{ user_id: string }>`select user_id from app.schedule_keys
              union all select user_id from app.schedules
              union all select user_id from app.schedule_runs order by 1`,
          )
        ).rows
          .map((r) => r.user_id)
          .filter((id) => ["sam", "tess"].includes(id));
      expect(await left()).toEqual([
        "sam",
        "sam",
        "sam",
        "tess",
        "tess",
        "tess",
      ]);
      await asAuthOwner(
        ctx.db,
        sql`delete from auth.member where "userId" = 'sam'`,
      );
      await as("own", (trx) => purgePersonalSpace(trx, "sam"));
      expect(await left()).toEqual(["tess", "tess", "tess"]);
    });
  },
  { authMigrations: stubAuthTables },
);

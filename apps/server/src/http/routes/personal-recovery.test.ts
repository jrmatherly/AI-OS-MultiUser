import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { DecryptError, openNote, sealVerifier } from "@aios/core";
import { asOwner, sql, withOwnerTx } from "@aios/core/testing";
import { expect, it } from "vitest";
import {
  callerOf,
  forEachServerEngine,
  type Kit,
  newMember,
  personalSetupBody,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";

type Signed = Pick<TestUser, "headers">;

const b64 = (b: Buffer) => b.toString("base64");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();
const codeOf = async (r: Response) =>
  ((await r.json()) as { error?: { code: string } }).error?.code;
const answer = async (r: Response) => [r.status, await r.text()];

const recoveryFor = (proofs: Buffer[]) =>
  proofs.map((p) => ({
    wrappedDek: b64(randomBytes(60)),
    proofHash: b64(sha256(p)),
  }));
const newProofs = () => Array.from({ length: 8 }, () => randomBytes(32));

type Space = {
  user: TestUser;
  dek: Buffer;
  proofs: Buffer[];
  recovery: { wrappedDek: string; proofHash: string }[];
};

/** A new member with a personal space whose recovery proofs are known, unlocked. */
async function space(kit: Kit): Promise<Space> {
  const user = await newMember(kit, "member");
  const dek = randomBytes(32);
  const proofs = newProofs();
  const recovery = recoveryFor(proofs);
  const r = await kit.request(user, "POST", "/api/personal/setup", {
    ...(await personalSetupBody(dek)),
    recovery,
  });
  expect(r.status).toBe(204);
  await unlockAs(kit, user, dek);
  return { user, dek, proofs, recovery };
}

const write = async (kit: Kit, user: Signed, path: string, body: string) => {
  const r = await kit.request(user, "POST", "/api/notes", {
    scope: "personal",
    path,
    title: path,
    body,
  });
  expect(r.status).toBe(201);
  return ((await r.json()) as { id: string }).id;
};

const save = (kit: Kit, user: Signed, id: string, base: number, body: string) =>
  kit.request(user, "PUT", `/api/notes/${id}`, { baseRevision: base, body });

const rotateBody = async (dek: Buffer, newDek: Buffer) => ({
  ...(await personalSetupBody(newDek)),
  dek: b64(dek),
  newDek: b64(newDek),
});

const status = async (kit: Kit, user: Signed) =>
  (await (await kit.request(user, "GET", "/api/personal/status")).json()) as {
    configured: boolean;
    recoveryCodesLeft: number;
  };

const useCode = (kit: Kit, user: Signed, index: string, proof: Buffer) =>
  kit.request(user, "POST", `/api/personal/recovery/${index}`, {
    proof: b64(proof),
  });

type RawRevision = {
  note_id: string;
  revision: number;
  ciphertext: Uint8Array;
  nonce: Uint8Array;
  size: number;
};

/** Every stored revision of the owner's personal notes, deleted notes included. */
async function revisionsOf(kit: Kit, ownerId: string) {
  return (
    await asOwner(
      kit.deps.db,
      sql<RawRevision>`
        select r.note_id, r.revision, r.ciphertext, r.nonce, r.size
        from app.note_revisions r join app.notes n on n.id = r.note_id
        where n.owner_id = ${ownerId} order by r.note_id, r.revision`,
    )
  ).rows.map((r) => ({
    ...r,
    ciphertext: Buffer.from(r.ciphertext),
    nonce: Buffer.from(r.nonce),
  }));
}

const openAll = (
  rows: Awaited<ReturnType<typeof revisionsOf>>,
  ownerId: string,
  dek: Buffer,
) =>
  Promise.allSettled(
    rows.map((r) =>
      openNote(dek, { ownerId, noteId: r.note_id, revision: r.revision }, r),
    ),
  );

const opened = async (...args: Parameters<typeof openAll>) =>
  (await openAll(...args)).map((r) => {
    if (r.status === "rejected") throw r.reason;
    return r.value;
  });

const allFailToOpen = async (...args: Parameters<typeof openAll>) => {
  for (const r of await openAll(...args)) {
    expect(r.status).toBe("rejected");
    if (r.status === "rejected") expect(r.reason).toBeInstanceOf(DecryptError);
  }
};

forEachServerEngine("personal passphrase, rotation and recovery", (get) => {
  it("changing the passphrase keeps notes readable with the same key", async () => {
    const kit = get();
    const s = await space(kit);
    const id = await write(kit, s.user, "kept.md", "kept words");
    const next = {
      clientWrappedDek: b64(randomBytes(60)),
      kdfSalt: b64(randomBytes(16)),
      kdfParams: { memoryKiB: 65_536, iterations: 3, parallelism: 1 },
    };
    const r = await kit.request(s.user, "POST", "/api/personal/passphrase", {
      dek: b64(s.dek),
      ...next,
    });
    expect(r.status).toBe(204);
    const material = await kit.request(
      s.user,
      "GET",
      "/api/personal/key-material",
    );
    expect(await material.json()).toEqual(next);

    await kit.request(s.user, "POST", "/api/personal/lock");
    await unlockAs(kit, s.user, s.dek);
    const read = await kit.request(s.user, "GET", `/api/notes/${id}`);
    expect(await read.json()).toMatchObject({ body: "kept words" });
  });

  it("changing the passphrase needs the current key", async () => {
    const kit = get();
    const s = await space(kit);
    const material = async () =>
      (await kit.request(s.user, "GET", "/api/personal/key-material")).json();
    const before = await material();
    const change = (dek: string) =>
      kit.request(s.user, "POST", "/api/personal/passphrase", {
        dek,
        clientWrappedDek: b64(randomBytes(60)),
        kdfSalt: b64(randomBytes(16)),
        kdfParams: { memoryKiB: 19_456, iterations: 2, parallelism: 1 },
      });
    const wrong = await change(b64(randomBytes(32)));
    expect([wrong.status, await codeOf(wrong)]).toEqual([401, "WRONG_KEY"]);
    const short = await change(b64(s.dek.subarray(0, 31)));
    expect([short.status, await codeOf(short)]).toEqual([400, "INVALID_INPUT"]);
    expect(await material()).toEqual(before);
  });

  it("rotate re-encrypts every revision", async () => {
    const kit = get();
    const s = await space(kit);
    const ownerId = s.user.id;
    const a = await write(kit, s.user, "rot-a.md", "a one");
    expect((await save(kit, s.user, a, 1, "a two")).status).toBe(200);
    expect((await save(kit, s.user, a, 2, "a three")).status).toBe(200);
    const b = await write(kit, s.user, "rot-b.md", "b one");
    expect(
      (await kit.request(s.user, "DELETE", `/api/notes/${b}`)).status,
    ).toBe(204);
    const before = await revisionsOf(kit, ownerId);
    expect(before).toHaveLength(4);
    const payloads = await opened(before, ownerId, s.dek);

    const newDek = randomBytes(32);
    const r = await kit.request(
      s.user,
      "POST",
      "/api/personal/rotate",
      await rotateBody(s.dek, newDek),
    );
    expect(r.status).toBe(204);

    const after = await revisionsOf(kit, ownerId);
    expect(after.map((x) => [x.note_id, x.revision, x.size])).toEqual(
      before.map((x) => [x.note_id, x.revision, x.size]),
    );
    after.forEach((x, i) => {
      expect(
        x.ciphertext.equals(before[i]?.ciphertext ?? Buffer.alloc(0)),
      ).toBe(false);
      expect(x.nonce.equals(before[i]?.nonce ?? Buffer.alloc(0))).toBe(false);
    });
    await allFailToOpen(after, ownerId, s.dek);
    expect(await opened(after, ownerId, newDek)).toEqual(payloads);

    const old = await kit.request(s.user, "POST", "/api/personal/unlock", {
      dek: b64(s.dek),
    });
    expect([old.status, await codeOf(old)]).toEqual([401, "WRONG_KEY"]);
    await unlockAs(kit, s.user, newDek);
    const read = await kit.request(s.user, "GET", `/api/notes/${a}`);
    expect(await read.json()).toMatchObject({ body: "a three", revision: 3 });
  });

  it("rotate locks every session of that user", async () => {
    const kit = get();
    const s = await space(kit);
    const second = {
      headers: await signIn(kit, s.user.email, s.user.password),
    };
    await unlockAs(kit, second, s.dek);
    const session = await kit.auth.api.getSession({ headers: second.headers });
    if (session === null) throw new Error("test: no session");
    const secondCaller = {
      kind: "session" as const,
      sessionId: session.session.id,
      userId: s.user.id,
    };
    const other = await space(kit);
    expect(kit.unlock.has(secondCaller)).toBe(true);

    const r = await kit.request(
      s.user,
      "POST",
      "/api/personal/rotate",
      await rotateBody(s.dek, randomBytes(32)),
    );
    expect(r.status).toBe(204);
    expect(kit.unlock.has(callerOf(s.user))).toBe(false);
    expect(kit.unlock.has(secondCaller)).toBe(false);
    expect(kit.unlock.has(callerOf(other.user))).toBe(true);
  });

  it("a failed rotate changes nothing", async () => {
    const kit = get();
    const s = await space(kit);
    const ownerId = s.user.id;
    for (const n of [1, 2, 3]) await write(kit, s.user, `f${n}.md`, `f ${n}`);
    // The highest id, so the rotation re-seals the others before it reaches this one.
    const bad = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    await asOwner(
      kit.deps.db,
      sql`
        with n as (
          insert into app.notes (id, scope, owner_id, tier, head_revision)
          values (${bad}, 'personal', ${ownerId}, 'standard', 1) returning id)
        insert into app.note_revisions (note_id, revision, author_id, ciphertext, nonce, size)
        select id, 1, ${ownerId}, ${randomBytes(40)}, ${randomBytes(12)}, 40 from n`,
    );
    const before = await revisionsOf(kit, ownerId);
    expect(before.at(-1)?.note_id).toBe(bad);

    const r = await kit.request(
      s.user,
      "POST",
      "/api/personal/rotate",
      await rotateBody(s.dek, randomBytes(32)),
    );
    expect([r.status, await codeOf(r)]).toEqual([500, "DECRYPT_FAILED"]);

    expect(await revisionsOf(kit, ownerId)).toEqual(before);
    expect(await opened(before.slice(0, -1), ownerId, s.dek)).toHaveLength(3);
    expect(kit.unlock.has(callerOf(s.user))).toBe(true);
    await unlockAs(kit, s.user, s.dek);
    expect(
      (await useCode(kit, s.user, "0", s.proofs[0] as Buffer)).status,
    ).toBe(200);
    expect(await storedAuditRows(kit, "personal.rotated")).not.toContainEqual(
      expect.objectContaining({ actorId: ownerId }),
    );
  });

  it("rotate refuses a key or verifier that would lock the user out, and changes nothing", async () => {
    const kit = get();
    const s = await space(kit);
    await write(kit, s.user, "kept.md", "kept");
    const before = await revisionsOf(kit, s.user.id);
    const newDek = randomBytes(32);
    const good = await rotateBody(s.dek, newDek);
    const other = await sealVerifier(randomBytes(32));
    const same = await sealVerifier(s.dek);
    for (const [change, expected] of [
      [{ verifier: b64(other.verifier) }, [400, "INVALID_INPUT"]],
      [
        {
          newDek: b64(s.dek),
          verifier: b64(same.verifier),
          verifierNonce: b64(same.verifierNonce),
        },
        [400, "INVALID_INPUT"],
      ],
      [{ newDek: b64(newDek.subarray(0, 31)) }, [400, "INVALID_INPUT"]],
      [{ recovery: good.recovery.slice(0, 7) }, [400, "INVALID_INPUT"]],
      [{ verifierNonce: b64(randomBytes(11)) }, [400, "INVALID_INPUT"]],
      [{ dek: b64(randomBytes(32)) }, [401, "WRONG_KEY"]],
    ] as const) {
      const r = await kit.request(s.user, "POST", "/api/personal/rotate", {
        ...good,
        ...change,
      });
      expect({ change, got: [r.status, await codeOf(r)] }).toEqual({
        change,
        got: expected,
      });
    }
    expect(await revisionsOf(kit, s.user.id)).toEqual(before);
    expect(kit.unlock.has(callerOf(s.user))).toBe(true);
    await unlockAs(kit, s.user, s.dek);
  });

  it("a body-only save behind a rotation ends locked or lands first, and every revision then opens with the new key", async () => {
    const kit = get();
    const s = await space(kit);
    const ownerId = s.user.id;
    const id = await write(kit, s.user, "race.md", "one");
    const newDek = randomBytes(32);
    const body = await rotateBody(s.dek, newDek);
    const rotate = () =>
      kit.request(s.user, "POST", "/api/personal/rotate", body);
    let rotated: Response;
    let saved: Response;
    if (kit.deps.config.engine === "postgres") {
      // PostgreSQL only: on PGlite an open transaction holds the whole instance.
      // The blocker holds the key row, so the rotation takes the personal lock
      // and then waits on that row, and the save, which has read the old key,
      // waits on the personal lock.
      let rowLocked!: () => void;
      let release!: () => void;
      const locked = new Promise<void>((r) => {
        rowLocked = r;
      });
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const blocker = withOwnerTx(kit.deps.db, async (trx) => {
        await sql`select 1 from app.user_keys where user_id = ${ownerId} for update`.execute(
          trx,
        );
        rowLocked();
        await gate;
      });
      await locked;
      const advisory = async (granted: boolean) =>
        (
          await asOwner(
            kit.deps.db,
            sql<{ n: number }>`
              select count(*)::int as n from pg_locks
              where locktype = 'advisory' and granted = ${granted}
                and database = (select oid from pg_database where datname = current_database())`,
          )
        ).rows[0]?.n ?? 0;
      const until = async (granted: boolean) => {
        for (let i = 0; (await advisory(granted)) === 0; i++) {
          if (i > 200) throw new Error("test: the lock was never taken");
          await delay(10);
        }
      };
      const rotating = rotate();
      let saving: Promise<Response> | undefined;
      try {
        await until(true);
        saving = save(kit, s.user, id, 1, "two");
        await until(false);
      } finally {
        release();
        await blocker;
      }
      [rotated, saved] = await Promise.all([rotating, saving]);
      expect([saved.status, await codeOf(saved)]).toEqual([
        423,
        "PERSONAL_LOCKED",
      ]);
    } else {
      [rotated, saved] = await Promise.all([
        rotate(),
        save(kit, s.user, id, 1, "two"),
      ]);
      expect([200, 404, 423]).toContain(saved.status);
    }
    expect(rotated.status).toBe(204);
    const rows = await revisionsOf(kit, ownerId);
    await allFailToOpen(rows, ownerId, s.dek);
    expect(await opened(rows, ownerId, newDek)).toHaveLength(rows.length);
  });

  it("a recovery code releases the wrapped key once", async () => {
    const kit = get();
    const s = await space(kit);
    await kit.request(s.user, "POST", "/api/personal/lock");
    const first = await useCode(kit, s.user, "3", s.proofs[3] as Buffer);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      wrappedDek: s.recovery[3]?.wrappedDek,
    });
    const again = await useCode(kit, s.user, "3", s.proofs[3] as Buffer);
    expect([again.status, await codeOf(again)]).toEqual([409, "RECOVERY_USED"]);
    expect((await status(kit, s.user)).recoveryCodesLeft).toBe(7);
  });

  it("a wrong proof is 401 and uses nothing", async () => {
    const kit = get();
    const s = await space(kit);
    const refused = await answer(
      await useCode(kit, s.user, "2", randomBytes(32)),
    );
    expect(refused[0]).toBe(401);
    for (const [index, proof] of [
      ["2", s.proofs[3]],
      ["8", s.proofs[0]],
      ["-1", s.proofs[0]],
      ["1.5", s.proofs[1]],
      ["01", s.proofs[1]],
      ["x", s.proofs[1]],
    ] as const) {
      expect({
        index,
        got: await answer(await useCode(kit, s.user, index, proof as Buffer)),
      }).toEqual({ index, got: refused });
    }
    const malformed = await kit.request(
      s.user,
      "POST",
      "/api/personal/recovery/2",
      {
        proof: "not base64!",
      },
    );
    expect([malformed.status, await codeOf(malformed)]).toEqual([
      400,
      "INVALID_INPUT",
    ]);
    expect((await status(kit, s.user)).recoveryCodesLeft).toBe(8);
  });

  it("a recovery wrap that fails to open is 500 and uses no code", async () => {
    const kit = get();
    const s = await space(kit);
    await asOwner(
      kit.deps.db,
      sql`
        update app.recovery_codes c1 set wrapped_dek = c0.wrapped_dek
        from app.recovery_codes c0
        where c0.user_id = ${s.user.id} and c0.idx = 0
          and c1.user_id = ${s.user.id} and c1.idx = 1`,
    );
    const r = await useCode(kit, s.user, "1", s.proofs[1] as Buffer);
    expect([r.status, await codeOf(r)]).toEqual([500, "DECRYPT_FAILED"]);
    expect((await status(kit, s.user)).recoveryCodesLeft).toBe(8);
  });

  it("an administrator who reset the user's password cannot use up the recovery codes", async () => {
    const kit = get();
    const s = await space(kit);
    const reset = await kit.request(
      kit.users.admin,
      "POST",
      `/api/admin/users/${s.user.id}/reset-password`,
    );
    expect(reset.status).toBe(200);
    const { temporaryPassword } = (await reset.json()) as {
      temporaryPassword: string;
    };
    const taken = {
      headers: await signIn(kit, s.user.email, temporaryPassword),
    };
    const changed = await kit.request(
      taken,
      "POST",
      "/api/auth/change-password",
      {
        currentPassword: temporaryPassword,
        newPassword: "taken-over-password-1",
      },
    );
    expect(changed.status).toBe(200);
    for (let i = 0; i < 8; i++) {
      const r = await useCode(kit, taken, String(i), randomBytes(32));
      expect(r.status).toBe(401);
    }
    expect(await status(kit, taken)).toMatchObject({
      configured: true,
      recoveryCodesLeft: 8,
    });
    // Nor change the key's wraps without the key.
    const guess = randomBytes(32);
    for (const [path, body] of [
      [
        "/api/personal/passphrase",
        {
          dek: b64(guess),
          clientWrappedDek: b64(randomBytes(60)),
          kdfSalt: b64(randomBytes(16)),
          kdfParams: { memoryKiB: 19_456, iterations: 2, parallelism: 1 },
        },
      ],
      ["/api/personal/rotate", await rotateBody(guess, randomBytes(32))],
      [
        "/api/personal/recovery",
        { dek: b64(guess), recovery: recoveryFor(newProofs()) },
      ],
    ] as const) {
      const r = await kit.request(taken, "POST", path, body);
      expect({ path, got: [r.status, await codeOf(r)] }).toEqual({
        path,
        got: [401, "WRONG_KEY"],
      });
    }
    expect((await useCode(kit, taken, "5", s.proofs[5] as Buffer)).status).toBe(
      200,
    );
  });

  it("with no codes left the status says so and no note is deleted", async () => {
    const kit = get();
    const s = await space(kit);
    await write(kit, s.user, "stay-1.md", "one");
    await write(kit, s.user, "stay-2.md", "two");
    const count = async () =>
      (
        await asOwner(
          kit.deps.db,
          sql<{ n: number }>`
            select count(*)::int as n from app.notes
            where owner_id = ${s.user.id} and deleted_at is null`,
        )
      ).rows[0]?.n;
    expect(await count()).toBe(2);
    for (const [i, proof] of s.proofs.entries()) {
      expect((await useCode(kit, s.user, String(i), proof)).status).toBe(200);
    }
    expect(await status(kit, s.user)).toMatchObject({
      configured: true,
      recoveryCodesLeft: 0,
    });
    expect(await count()).toBe(2);
    expect(
      (await kit.request(s.user, "GET", "/api/notes?scope=personal")).status,
    ).toBe(200);
  });

  it("replacing recovery codes restores the count to 8", async () => {
    const kit = get();
    const s = await space(kit);
    for (const i of [0, 1]) {
      expect(
        (await useCode(kit, s.user, String(i), s.proofs[i] as Buffer)).status,
      ).toBe(200);
    }
    const proofs = newProofs();
    const recovery = recoveryFor(proofs);
    const replace = (body: object) =>
      kit.request(s.user, "POST", "/api/personal/recovery", body);
    const wrong = await replace({ dek: b64(randomBytes(32)), recovery });
    expect([wrong.status, await codeOf(wrong)]).toEqual([401, "WRONG_KEY"]);
    const seven = await replace({
      dek: b64(s.dek),
      recovery: recovery.slice(1),
    });
    expect([seven.status, await codeOf(seven)]).toEqual([400, "INVALID_INPUT"]);
    expect((await status(kit, s.user)).recoveryCodesLeft).toBe(6);

    expect((await replace({ dek: b64(s.dek), recovery })).status).toBe(204);
    expect((await status(kit, s.user)).recoveryCodesLeft).toBe(8);
    expect(
      (await useCode(kit, s.user, "2", s.proofs[2] as Buffer)).status,
    ).toBe(401);
    const fresh = await useCode(kit, s.user, "0", proofs[0] as Buffer);
    expect(await fresh.json()).toEqual({ wrappedDek: recovery[0]?.wrappedDek });
  });

  it("rotation and recovery are audited, answer no-store, and no key reaches a log line or audit row", async () => {
    const kit = get();
    const s = await space(kit);
    const newDek = randomBytes(32);
    const body = await rotateBody(s.dek, newDek);
    const responses = [
      await kit.request(s.user, "POST", "/api/personal/passphrase", {
        dek: b64(s.dek),
        clientWrappedDek: body.clientWrappedDek,
        kdfSalt: body.kdfSalt,
        kdfParams: body.kdfParams,
      }),
      await kit.request(s.user, "POST", "/api/personal/rotate", body),
      await kit.request(s.user, "POST", "/api/personal/recovery", {
        dek: b64(newDek),
        recovery: recoveryFor(newProofs()),
      }),
      await useCode(kit, s.user, "4", randomBytes(32)),
    ];
    expect(responses.map((r) => r.status)).toEqual([204, 204, 204, 401]);
    for (const r of responses) {
      expect(r.headers.get("cache-control")).toBe("no-store");
    }

    const own = { actorId: s.user.id, subjectId: s.user.id, data: {} };
    const rotations = await storedAuditRows(kit, "personal.rotated");
    expect(rotations).toContainEqual(own);
    const t = await space(kit);
    expect(
      (await useCode(kit, t.user, "6", t.proofs[6] as Buffer)).status,
    ).toBe(200);
    const uses = await storedAuditRows(kit, "personal.recovery-used");
    expect(uses).toContainEqual({
      actorId: t.user.id,
      subjectId: t.user.id,
      data: {},
    });
    const secrets = [
      s.dek,
      newDek,
      t.dek,
      ...s.proofs,
      ...t.proofs,
      ...body.recovery.map((e) => Buffer.from(e.wrappedDek, "base64")),
      Buffer.from(body.clientWrappedDek, "base64"),
      Buffer.from(t.recovery[6]?.wrappedDek ?? "", "base64"),
    ];
    const text = `${kit.log.text()}\n${JSON.stringify([rotations, uses])}`;
    for (const k of secrets) {
      expect(text).not.toContain(k.toString("base64"));
      expect(text).not.toContain(k.toString("hex"));
    }
  });
});

forEachServerEngine(
  "personal key changes behind a proxy",
  (get) => {
    it("the key-changing and recovery routes refuse plain HTTP", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const dek = randomBytes(32);
      for (const [path, body] of [
        ["/api/personal/passphrase", { dek: b64(dek) }],
        ["/api/personal/rotate", await rotateBody(dek, randomBytes(32))],
        ["/api/personal/recovery/0", { proof: b64(randomBytes(32)) }],
        [
          "/api/personal/recovery",
          { dek: b64(dek), recovery: recoveryFor(newProofs()) },
        ],
      ] as const) {
        const r = await kit.app.request(`${kit.deps.config.publicUrl}${path}`, {
          method: "POST",
          headers: {
            cookie: m.headers.get("cookie") ?? "",
            origin: kit.deps.config.publicUrl,
            "content-type": "application/json",
            "x-forwarded-proto": "http",
          },
          body: JSON.stringify(body),
        });
        expect({ path, got: [r.status, await codeOf(r)] }).toEqual({
          path,
          got: [400, "INSECURE_ORIGIN"],
        });
      }
    });
  },
  { config: { publicUrl: "https://notes.example.com" } },
);

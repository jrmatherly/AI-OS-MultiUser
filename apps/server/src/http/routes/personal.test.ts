import { randomBytes, randomUUID } from "node:crypto";
import { createUnlockStore } from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { beforeAll, expect, it } from "vitest";
import {
  callerOf,
  forEachServerEngine,
  type Kit,
  newMember,
  personalSetupBody,
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";
import { createApp } from "../app.js";

type Signed = Pick<TestUser, "headers">;

const codeOf = async (r: Response) =>
  ((await r.json()) as { error?: { code: string } }).error?.code;

forEachServerEngine("personal space", (get) => {
  // Every key this file uses, for the log check at the end.
  const keys: Buffer[] = [];
  let aliceDek: Buffer;

  const setup = async (kit: Kit, user: Signed) => {
    const { dek } = await setupPersonal(kit, user);
    keys.push(dek);
    return dek;
  };
  const list = (kit: Kit, user: Signed) =>
    kit.request(user, "GET", "/api/notes?scope=personal");
  const write = async (kit: Kit, user: Signed, fields: object) => {
    const r = await kit.request(user, "POST", "/api/notes", {
      scope: "personal",
      title: "Untitled",
      body: "",
      ...fields,
    });
    expect(r.status).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  const secondSession = async (kit: Kit) => ({
    headers: await signIn(kit, kit.users.alice.email, kit.users.alice.password),
  });

  beforeAll(async () => {
    aliceDek = await setup(get(), get().users.alice);
  });

  it("setup, unlock, write, read back", async () => {
    const kit = get();
    const { alice } = kit.users;
    const status = async () =>
      (await kit.request(alice, "GET", "/api/personal/status")).json();
    // Another test may have left this session unlocked.
    await kit.request(alice, "POST", "/api/personal/lock");
    expect(await status()).toEqual({
      configured: true,
      unlocked: false,
      recoveryCodesLeft: 8,
      idleSeconds: 900,
    });
    await unlockAs(kit, alice, aliceDek);
    expect(await status()).toMatchObject({ configured: true, unlocked: true });

    const id = await write(kit, alice, {
      path: "round/trip.md",
      title: "Round trip",
      body: "alpha",
      tags: ["a", "b"],
    });
    const read = await kit.request(alice, "GET", `/api/notes/${id}`);
    expect(await read.json()).toMatchObject({
      id,
      scope: "personal",
      path: "round/trip.md",
      title: "Round trip",
      tags: ["a", "b"],
      body: "alpha",
      revision: 1,
    });
    const listed = (await (await list(kit, alice)).json()) as {
      notes: unknown[];
    };
    expect(listed.notes).toContainEqual(
      expect.objectContaining({ id, tags: ["a", "b"] }),
    );
  });

  it("setup twice is 409 ALREADY_CONFIGURED", async () => {
    const kit = get();
    const r = await kit.request(
      kit.users.alice,
      "POST",
      "/api/personal/setup",
      await personalSetupBody(randomBytes(32)),
    );
    expect([r.status, await codeOf(r)]).toEqual([409, "ALREADY_CONFIGURED"]);
  });

  it("setup refuses a weak or malformed body and writes nothing", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const good = await personalSetupBody(randomBytes(32));
    const short = (n: number) => randomBytes(n).toString("base64");
    for (const bad of [
      { recovery: good.recovery.slice(0, 7) },
      { recovery: [...good.recovery, good.recovery[0]] },
      { kdfParams: { ...good.kdfParams, memoryKiB: 19455 } },
      { kdfParams: { ...good.kdfParams, iterations: 1 } },
      { kdfParams: { ...good.kdfParams, parallelism: 0 } },
      { kdfParams: { ...good.kdfParams, iterations: 2.5 } },
      { kdfParams: { ...good.kdfParams, memoryKiB: 1_048_577 } },
      { kdfParams: { ...good.kdfParams, iterations: 65 } },
      { kdfParams: { ...good.kdfParams, iterations: 2 ** 32 + 1 } },
      { kdfParams: { ...good.kdfParams, parallelism: 17 } },
      { verifierNonce: short(11) },
      { verifier: short(32) },
      { kdfSalt: short(15) },
      { clientWrappedDek: short(39) },
      { clientWrappedDek: "not base64!" },
      {
        recovery: good.recovery.map((e, i) =>
          i === 3 ? { ...e, proofHash: short(31) } : e,
        ),
      },
    ]) {
      const r = await kit.request(m, "POST", "/api/personal/setup", {
        ...good,
        ...bad,
      });
      expect({ bad, status: r.status, code: await codeOf(r) }).toEqual({
        bad,
        status: 400,
        code: "INVALID_INPUT",
      });
    }
    const status = await kit.request(m, "GET", "/api/personal/status");
    expect(await status.json()).toMatchObject({
      configured: false,
      recoveryCodesLeft: 0,
    });
    expect(await storedAuditRows(kit, "personal.setup")).not.toContainEqual(
      expect.objectContaining({ actorId: m.id }),
    );
  });

  it("setup takes each KDF setting at its ceiling", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const r = await kit.request(m, "POST", "/api/personal/setup", {
      ...(await personalSetupBody(randomBytes(32))),
      kdfParams: { memoryKiB: 1_048_576, iterations: 64, parallelism: 16 },
    });
    expect(r.status).toBe(204);
  });

  it("an unconfigured user's list, create, key material and unlock are 409 PERSONAL_NOT_CONFIGURED", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const unlock = (dek: Buffer) =>
      kit.request(m, "POST", "/api/personal/unlock", {
        dek: dek.toString("base64"),
      });
    const short = await unlock(randomBytes(31));
    expect([short.status, await codeOf(short)]).toEqual([400, "INVALID_INPUT"]);
    for (const r of [
      await unlock(randomBytes(32)),
      await list(kit, m),
      await kit.request(m, "POST", "/api/notes", {
        scope: "personal",
        path: "x.md",
        title: "X",
        body: "",
      }),
      await kit.request(m, "GET", "/api/personal/key-material"),
    ]) {
      expect([r.status, await codeOf(r)]).toEqual([
        409,
        "PERSONAL_NOT_CONFIGURED",
      ]);
    }
  });

  it("a second session of the same user is locked", async () => {
    const kit = get();
    await unlockAs(kit, kit.users.alice, aliceDek);
    const r = await list(kit, await secondSession(kit));
    expect([r.status, await codeOf(r)]).toEqual([423, "PERSONAL_LOCKED"]);
    expect((await list(kit, kit.users.alice)).status).toBe(200);
  });

  it("the wrong key is refused", async () => {
    const kit = get();
    const s = await secondSession(kit);
    const wrong = randomBytes(32);
    keys.push(wrong);
    const unlock = (dek: string) =>
      kit.request(s, "POST", "/api/personal/unlock", { dek });
    const r = await unlock(wrong.toString("base64"));
    expect([r.status, await codeOf(r)]).toEqual([401, "WRONG_KEY"]);
    for (const dek of [
      aliceDek.subarray(0, 31).toString("base64"),
      Buffer.concat([aliceDek, Buffer.alloc(1)]).toString("base64"),
      "not base64!",
    ]) {
      const bad = await unlock(dek);
      expect([bad.status, await codeOf(bad)]).toEqual([400, "INVALID_INPUT"]);
    }
    expect((await list(kit, s)).status).toBe(423);
  });

  it("an impersonated session cannot unlock", async () => {
    const kit = get();
    const s = await secondSession(kit);
    const session = await kit.auth.api.getSession({ headers: s.headers });
    if (session === null) throw new Error("test: no session");
    await (await kit.auth.$context).adapter.update({
      model: "session",
      where: [{ field: "id", value: session.session.id }],
      update: { impersonatedBy: kit.users.admin.id },
    });
    const r = await kit.request(s, "POST", "/api/personal/unlock", {
      dek: aliceDek.toString("base64"),
    });
    expect(r.status).toBe(401);
    expect(
      kit.unlock.get({
        kind: "session",
        sessionId: session.session.id,
        userId: kit.users.alice.id,
      }),
    ).toBeUndefined();
  });

  const admin = (kit: Kit) => kit.users.admin;
  const drops: [string, (kit: Kit, m: TestUser) => Promise<unknown>][] = [
    [
      "sign-out",
      async (kit, m) => {
        const r = await kit.request(m, "POST", "/api/auth/sign-out");
        expect(r.status).toBe(200);
      },
    ],
    [
      "revokeUserSessions",
      (kit, m) =>
        kit.auth.api.revokeUserSessions({
          body: { userId: m.id },
          headers: admin(kit).headers,
        }),
    ],
    [
      "banUser",
      (kit, m) =>
        kit.auth.api.banUser({
          body: { userId: m.id },
          headers: admin(kit).headers,
        }),
    ],
    [
      "removeMember",
      async (kit, m) => {
        const r = await kit.request(
          admin(kit),
          "DELETE",
          `/api/admin/members/${m.id}`,
        );
        expect(r.status).toBe(204);
      },
    ],
    [
      "a successful change-password",
      async (kit, m) => {
        const r = await kit.request(m, "POST", "/api/auth/change-password", {
          currentPassword: m.password,
          newPassword: "another-long-password-1",
        });
        expect(r.status).toBe(200);
      },
    ],
    [
      "an administrator set-user-password through adminResetPassword",
      async (kit, m) => {
        const r = await kit.request(
          admin(kit),
          "POST",
          `/api/admin/users/${m.id}/reset-password`,
        );
        expect(r.status).toBe(200);
      },
    ],
    [
      "an administrator update-user with a new email",
      (kit, m) =>
        kit.auth.api.adminUpdateUser({
          body: {
            userId: m.id,
            data: { email: `moved-${randomUUID()}@example.com` },
          },
          headers: admin(kit).headers,
        }),
    ],
  ];
  it.each(drops)("the key is dropped after %s", async (_, action) => {
    const kit = get();
    const m = await newMember(kit, "member");
    await unlockAs(kit, m, await setup(kit, m));
    expect(kit.unlock.get(callerOf(m))).toBeDefined();
    await action(kit, m);
    expect(kit.unlock.get(callerOf(m))).toBeUndefined();
    // The next request with the old session: refused or locked, never the notes.
    expect([401, 403, 423]).toContain((await list(kit, m)).status);
  });

  it("org notes read every 800 seconds do not keep the space unlocked", async () => {
    const kit = get();
    const { alice } = kit.users;
    await unlockAs(kit, alice, aliceDek);
    const org = await kit.request(alice, "POST", "/api/notes", {
      scope: "org",
      path: `idle-${randomUUID()}.md`,
      title: "Idle",
      body: "",
    });
    expect(org.status).toBe(201);
    const { id } = (await org.json()) as { id: string };
    for (let i = 0; i < 3; i++) {
      kit.clock.advance(800_000);
      expect(
        (await kit.request(alice, "GET", "/api/notes?scope=org")).status,
      ).toBe(200);
      expect((await kit.request(alice, "GET", `/api/notes/${id}`)).status).toBe(
        200,
      );
    }
    const r = await list(kit, alice);
    expect([r.status, await codeOf(r)]).toEqual([423, "PERSONAL_LOCKED"]);
  });

  it("personal notes read every 800 seconds keep the space unlocked", async () => {
    const kit = get();
    const { alice } = kit.users;
    await unlockAs(kit, alice, aliceDek);
    for (let i = 0; i < 3; i++) {
      kit.clock.advance(800_000);
      expect((await list(kit, alice)).status).toBe(200);
    }
  });

  it("the space locks after the idle time", async () => {
    const kit = get();
    await unlockAs(kit, kit.users.alice, aliceDek);
    expect((await list(kit, kit.users.alice)).status).toBe(200);
    kit.clock.advance(901_000);
    expect((await list(kit, kit.users.alice)).status).toBe(423);
  });

  it("a new store, as after a restart, reads as locked", async () => {
    const kit = get();
    await unlockAs(kit, kit.users.alice, aliceDek);
    expect((await list(kit, kit.users.alice)).status).toBe(200);
    const restarted = createApp({
      ...kit.deps,
      unlock: createUnlockStore({ idleSeconds: 900 }),
    });
    const r = await restarted.request(
      `${kit.deps.config.publicUrl}/api/notes?scope=personal`,
      {
        headers: {
          cookie: kit.users.alice.headers.get("cookie") ?? "",
          origin: kit.deps.config.publicUrl,
        },
      },
    );
    expect([r.status, await codeOf(r)]).toEqual([423, "PERSONAL_LOCKED"]);
  });

  it("bob gets 404 for alice's personal note id while unlocked himself", async () => {
    const kit = get();
    const { alice, bob } = kit.users;
    await unlockAs(kit, alice, aliceDek);
    const id = await write(kit, alice, { path: "not-bobs.md" });
    await unlockAs(kit, bob, await setup(kit, bob));
    const answer = async (method: string, path: string, body?: unknown) => {
      const r = await kit.request(bob, method, path, body);
      return [r.status, await r.text()];
    };
    const missing = await answer("GET", `/api/notes/${randomUUID()}`);
    expect(missing[0]).toBe(404);
    for (const [method, suffix] of [
      ["GET", ""],
      ["PUT", ""],
      ["DELETE", ""],
      ["GET", "/revisions"],
      ["GET", "/revisions/1"],
    ] as const) {
      expect({
        method,
        suffix,
        answer: await answer(
          method,
          `/api/notes/${id}${suffix}`,
          method === "PUT" ? { baseRevision: 1, body: "x" } : undefined,
        ),
      }).toEqual({ method, suffix, answer: missing });
    }
  });

  it("alice's personal note id is 404 to her own second, locked session", async () => {
    const kit = get();
    await unlockAs(kit, kit.users.alice, aliceDek);
    const id = await write(kit, kit.users.alice, { path: "own-locked.md" });
    const s = await secondSession(kit);
    const answer = async (path: string) => {
      const r = await kit.request(s, "GET", path);
      return [r.status, await r.text()];
    };
    expect(await answer(`/api/notes/${id}`)).toEqual(
      await answer(`/api/notes/${randomUUID()}`),
    );
    expect((await list(kit, s)).status).toBe(423);
  });

  it("the eleventh key-material request in ten minutes is 429", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await setup(kit, m);
    const material = () => kit.request(m, "GET", "/api/personal/key-material");
    for (let i = 0; i < 10; i++) {
      const r = await material();
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({
        clientWrappedDek: expect.any(String),
        kdfSalt: expect.any(String),
        kdfParams: { memoryKiB: 19456, iterations: 2, parallelism: 1 },
      });
    }
    const refused = await material();
    expect([refused.status, await codeOf(refused)]).toEqual([
      429,
      "RATE_LIMITED",
    ]);
    // Another user has a limit of their own.
    expect(
      (await kit.request(kit.users.alice, "GET", "/api/personal/key-material"))
        .status,
    ).toBe(200);
    kit.clock.advance(600_000);
    expect((await material()).status).toBe(200);
  });

  it("personal search finds a body word only while unlocked", async () => {
    const kit = get();
    const { alice } = kit.users;
    await unlockAs(kit, alice, aliceDek);
    const id = await write(kit, alice, {
      path: "search.md",
      body: "the hidden quokkamoon",
    });
    const org = await kit.request(alice, "POST", "/api/notes", {
      scope: "org",
      path: "search-org.md",
      title: "Org",
      body: "a public quokkamoon",
    });
    expect(org.status).toBe(201);
    const search = async () =>
      (await (
        await kit.request(alice, "POST", "/api/search", { q: "quokkamoon" })
      ).json()) as { shared: unknown[]; personal?: { id: string }[] };

    const unlocked = await search();
    expect(unlocked.shared).toHaveLength(1);
    expect(unlocked.personal?.map((h) => h.id)).toEqual([id]);

    const lock = await kit.request(alice, "POST", "/api/personal/lock");
    expect(lock.status).toBe(204);
    const locked = await search();
    expect(locked).not.toHaveProperty("personal");
    expect(locked.shared).toHaveLength(1);
  });

  // Its own member: a revision that fails to open fails every list, create and
  // search of that space too, which would break the tests that use alice's.
  it("swapping two notes' ciphertext in the database makes the read fail", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await unlockAs(kit, m, await setup(kit, m));
    const one = await write(kit, m, { path: "swap-1.md", title: "Swapone" });
    const two = await write(kit, m, { path: "swap-2.md", title: "Swaptwo" });
    await asOwner(
      kit.deps.db,
      sql`
        update app.note_revisions r set ciphertext = o.ciphertext, nonce = o.nonce
        from app.note_revisions o
        where r.revision = 1 and o.revision = 1
          and ((r.note_id = ${one} and o.note_id = ${two})
            or (r.note_id = ${two} and o.note_id = ${one}))`,
    );
    for (const path of [`/api/notes/${one}`, "/api/notes?scope=personal"]) {
      const r = await kit.request(m, "GET", path);
      const text = await r.text();
      expect({ path, status: r.status, body: JSON.parse(text) }).toEqual({
        path,
        status: 500,
        body: {
          error: { code: "DECRYPT_FAILED", message: "Decryption failed" },
        },
      });
      expect(text).not.toContain("Swaptwo");
    }
    expect(kit.log.text()).not.toContain("Swaptwo");
  });

  it("personal responses carry Cache-Control: no-store", async () => {
    const kit = get();
    const { alice } = kit.users;
    await unlockAs(kit, alice, aliceDek);
    const id = await write(kit, alice, { path: "no-store.md" });
    const s = await secondSession(kit);
    for (const [user, method, path] of [
      [alice, "GET", "/api/personal/status"],
      [alice, "GET", "/api/personal/key-material"],
      [alice, "GET", `/api/notes/${id}`],
      [alice, "GET", "/api/notes?scope=personal"],
      [alice, "POST", "/api/search"],
      [s, "GET", "/api/notes?scope=personal"],
      [s, "POST", "/api/personal/lock"],
      [null, "GET", "/api/personal/status"],
    ] as const) {
      const r = await kit.request(user, method, path);
      expect({
        method,
        path,
        status: r.status,
        cache: r.headers.get("cache-control"),
      }).toEqual({
        method,
        path,
        status: expect.any(Number),
        cache: "no-store",
      });
    }
  });

  it("setup and unlock are audited with no key material", async () => {
    const kit = get();
    const { alice } = kit.users;
    await unlockAs(kit, alice, aliceDek);
    const setups = await storedAuditRows(kit, "personal.setup");
    const unlocks = await storedAuditRows(kit, "personal.unlocked");
    const own = { actorId: alice.id, subjectId: alice.id };
    expect(setups).toContainEqual({ ...own, data: {} });
    expect(unlocks).toContainEqual({ ...own, data: {} });
    const json = JSON.stringify([setups, unlocks]);
    for (const k of keys) {
      expect(json).not.toContain(k.toString("base64"));
      expect(json).not.toContain(k.toString("hex"));
    }
  });

  // Its own keys make it hold in any order. Last in file order, it also sees every key above.
  it("no key reaches the log", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const dek = await setup(kit, m);
    const wrong = randomBytes(32);
    keys.push(wrong);
    const refused = await kit.request(m, "POST", "/api/personal/unlock", {
      dek: wrong.toString("base64"),
    });
    expect(refused.status).toBe(401);
    await unlockAs(kit, m, dek);
    const text = kit.log.text();
    for (const k of keys) {
      expect(text).not.toContain(k.toString("base64"));
      expect(text).not.toContain(k.toString("hex"));
    }
  });
});

forEachServerEngine(
  "personal space behind a proxy",
  (get) => {
    const request = (
      kit: Kit,
      proto: string,
      method: string,
      path: string,
      body?: unknown,
      user: Signed = kit.users.alice,
    ) =>
      kit.app.request(`${kit.deps.config.publicUrl}${path}`, {
        method,
        headers: {
          cookie: user.headers.get("cookie") ?? "",
          origin: kit.deps.config.publicUrl,
          "content-type": "application/json",
          "x-forwarded-proto": proto,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });

    it("unlock over plain HTTP on a non-local address is refused", async () => {
      const kit = get();
      const setupBody = await personalSetupBody(randomBytes(32));
      const plain = (method: string, path: string, body?: unknown) =>
        request(kit, "http", method, path, body);
      for (const r of [
        await plain("POST", "/api/personal/setup", setupBody),
        await plain("POST", "/api/personal/unlock", {
          dek: randomBytes(32).toString("base64"),
        }),
        await plain("GET", "/api/personal/key-material"),
        await plain("GET", "/api/notes?scope=personal"),
        await plain("POST", "/api/notes", {
          scope: "personal",
          path: "p.md",
          title: "P",
          body: "",
        }),
      ]) {
        expect([r.status, await codeOf(r)]).toEqual([400, "INSECURE_ORIGIN"]);
      }
      // Over HTTPS the same requests reach the space.
      const tls = (method: string, path: string, body?: unknown) =>
        request(kit, "https", method, path, body);
      expect((await tls("POST", "/api/personal/setup", setupBody)).status).toBe(
        204,
      );
      const wrong = await tls("POST", "/api/personal/unlock", {
        dek: randomBytes(32).toString("base64"),
      });
      expect([wrong.status, await codeOf(wrong)]).toEqual([401, "WRONG_KEY"]);
      expect((await tls("GET", "/api/notes?scope=personal")).status).toBe(423);
      // Shared notes do not need the key, so plain HTTP still serves them.
      expect((await plain("GET", "/api/notes?scope=org")).status).toBe(200);
    });

    it("over plain HTTP an unlocked session's personal note answers as a hidden one", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      const as = (
        proto: string,
        method: string,
        path: string,
        body?: unknown,
      ) => request(kit, proto, method, path, body, m);
      const dek = randomBytes(32);
      const setup = await as(
        "https",
        "POST",
        "/api/personal/setup",
        await personalSetupBody(dek),
      );
      expect(setup.status).toBe(204);
      const unlock = await as("https", "POST", "/api/personal/unlock", {
        dek: dek.toString("base64"),
      });
      expect(unlock.status).toBe(204);
      const created = await as("https", "POST", "/api/notes", {
        scope: "personal",
        path: "plain.md",
        title: "Plain",
        body: "the plainwombat",
      });
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      expect((await as("https", "GET", `/api/notes/${id}`)).status).toBe(200);

      const answer = async (path: string) => {
        const r = await as("http", "GET", path);
        return [r.status, await r.text()];
      };
      const hidden = await answer(`/api/notes/${randomUUID()}`);
      expect(hidden[0]).toBe(404);
      expect(await answer(`/api/notes/${id}`)).toEqual(hidden);
      const search = await as("http", "POST", "/api/search", {
        q: "plainwombat",
      });
      expect(await search.json()).toEqual({ shared: [] });
      expect(kit.unlock.has(callerOf(m))).toBe(true);
    });

    it("lock works over plain HTTP", async () => {
      const kit = get();
      const m = await newMember(kit, "member");
      kit.unlock.set(callerOf(m), randomBytes(32));
      const r = await request(
        kit,
        "http",
        "POST",
        "/api/personal/lock",
        undefined,
        m,
      );
      expect(r.status).toBe(204);
      expect(kit.unlock.has(callerOf(m))).toBe(false);
    });
  },
  { config: { publicUrl: "https://notes.example.com" } },
);

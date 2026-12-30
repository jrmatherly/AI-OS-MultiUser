import {
  type AssistantConfig,
  approveSkill,
  type Shipped,
  type SkillText,
  submitSkill,
  withUser,
} from "@aios/core";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { createPool } from "../../assistant/pool.js";
import type { SandboxRuntime } from "../../assistant/sandbox.js";
import { skillHash } from "../../assistant/skills.js";
import { localSandbox, sseEvents, testMeter } from "../../testing/assistant.js";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  storedAuditRows,
  type TestUser,
} from "../../testing/kit.js";
import { type FakeTurn, startFakeModel } from "../../testing/model.js";

// The tests that run a turn start the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const cfg: AssistantConfig = {
  sandbox: {
    kind: "openshell",
    gatewayUrl: "http://127.0.0.1:1",
    image: "sandbox:1",
  },
  model: "claude-test",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 60,
  personalNotes: false,
  approvalSeconds: 300,
  meterUrl: "http://127.0.0.1:1",
  meterHost: "127.0.0.1",
  meterPort: 0,
};

const noRuntime: SandboxRuntime = {
  start: () => {
    throw new Error("each test that runs a turn builds its own pool");
  },
};

const SHIPPED: Shipped = {
  name: "shipped-one",
  description: "Use shipped-one when asked.",
  body: "shippedbody",
  personal: false,
  audience: "everyone",
  kit: "shipped-one",
  kitSha256: "0",
};

const text = (name: string, more: Partial<SkillText> = {}): SkillText => ({
  name,
  description: `Use ${name} when asked.`,
  body: `${name} body`,
  personal: false,
  audience: "everyone",
  ...more,
});

type User = Pick<TestUser, "headers"> | null;

const ROUTES = [
  ["GET", "/api/skills", undefined],
  ["GET", "/api/skills/x/versions/1", undefined],
  ["POST", "/api/skills", text("x")],
  ["POST", "/api/skills/x/approve", { version: 1 }],
  ["POST", "/api/skills/x/versions/1/refuse", undefined],
  ["POST", "/api/skills/x/withdraw", undefined],
] as const;

const routesOf = (get: () => Kit) => {
  const req = (user: User, method: string, path: string, body?: unknown) =>
    get().request(user, method, path, body);
  return {
    send: async (user: User, t: SkillText) => {
      const res = await req(user, "POST", "/api/skills", t);
      expect(res.status).toBe(201);
      return ((await res.json()) as { version: number }).version;
    },
    approve: (user: User, name: string, version: number) =>
      req(user, "POST", `/api/skills/${name}/approve`, { version }),
    refuse: (user: User, name: string, version: number) =>
      req(user, "POST", `/api/skills/${name}/versions/${version}/refuse`),
    withdraw: (user: User, name: string) =>
      req(user, "POST", `/api/skills/${name}/withdraw`),
    list: async (user: User) => {
      const res = await req(user, "GET", "/api/skills");
      expect(res.status).toBe(200);
      return (await res.json()) as {
        skills: {
          name: string;
          state: string;
          inUse: number | null;
          waiting: number;
          description: string;
          versions: { version: number; authorName: string | null }[];
        }[];
        mayApprove: boolean;
        personalNotes: boolean;
      };
    },
    review: async (user: User, name: string, version: number) => {
      const res = await req(
        user,
        "GET",
        `/api/skills/${name}/versions/${version}`,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as {
        version: number;
        body: string;
        authorName: string | null;
        waiting: boolean;
        inUse: number | null;
        shipped: boolean;
        mayApprove: boolean;
        shown: {
          before: string | null;
          after: string;
          beforeDescription: string | null;
          description: string;
        };
        uses: {
          before: { personal: boolean; audience: string } | null;
          after: { personal: boolean; audience: string };
        };
      };
    },
  };
};

forEachServerEngine(
  "skills routes",
  (get) => {
    const { send, approve, refuse, withdraw, list, review } = routesOf(get);
    const skill = async (name: string) =>
      (await list(get().users.owner)).skills.find((s) => s.name === name);

    beforeAll(() => {
      get().deps.skills = [SHIPPED];
    });

    /** A pool on a fresh model and the local sandbox, as `deps.assistant`. */
    const setup = async (turns: FakeTurn[]) => {
      const kit = get();
      const kept = kit.deps.assistant;
      const model = await startFakeModel(turns);
      const meter = await testMeter(kit.deps, model);
      const runtime = localSandbox(model);
      const config = { ...cfg, meterUrl: meter.url };
      const pool = createPool(kit.deps, config, runtime, meter);
      kit.deps.assistant = pool;
      onTestFinished(async () => {
        kit.deps.assistant = kept;
        await pool.stopAll();
        await meter.close();
        await model.close();
      });
      return { runtime, meter, config };
    };
    const call = (name: string): FakeTurn => ({
      tool: "Skill",
      input: { skill: `aios:${name}` },
    });
    /** Runs one turn to its end and gives its chat. */
    const turn = async (user: TestUser) => {
      const kit = get();
      const res = await kit.request(user, "POST", "/api/assistant/turns", {
        prompt: "go",
      });
      expect(res.status).toBe(200);
      const { chat } = (await res.json()) as { chat: string };
      const events = await sseEvents(
        await kit.request(user, "GET", `/api/assistant/chats/${chat}/events`),
      );
      expect(events.at(-1)?.event).toBe("done");
      return chat;
    };
    const chats = async (user: TestUser) => {
      const res = await get().request(user, "GET", "/api/assistant/chats");
      expect(res.status).toBe(200);
      return ((await res.json()) as { chats: { id: string }[] }).chats.map(
        (c) => c.id,
      );
    };

    it("a member, a person who is not a member and a signed-out person get no skills route", async () => {
      const { users } = get();
      for (const [user, status] of [
        [users.bob, 404],
        [users.mallory, 403],
        [null, 401],
      ] as const) {
        for (const [method, path, body] of ROUTES) {
          const res = await get().request(user, method, path, body);
          expect([method, path, res.status]).toEqual([method, path, status]);
        }
      }
    });

    it("an editor sends a version and sees it waiting", async () => {
      const { users } = get();
      const res = await get().request(
        users.alice,
        "POST",
        "/api/skills",
        text("sent-one"),
      );
      expect([res.status, await res.json()]).toEqual([
        201,
        { name: "sent-one", version: 1 },
      ]);
      const s = (await list(users.alice)).skills.find(
        (x) => x.name === "sent-one",
      );
      expect(s).toMatchObject({
        state: "none",
        inUse: null,
        waiting: 1,
        description: "Use sent-one when asked.",
        versions: [{ version: 1, authorName: expect.any(String) }],
      });
      expect(
        (await storedAuditRows(get(), "skill.submitted")).filter(
          (r) => r.data.name === "sent-one",
        ),
      ).toEqual([
        {
          actorId: users.alice.id,
          subjectId: users.alice.id,
          data: { name: "sent-one", version: 1 },
        },
      ]);
    });

    it("an administrator's approve is 404, and nothing changes", async () => {
      const ed = await newMember(get(), "editor");
      const { users } = get();
      await send(ed, text("admin-try"));
      const res = await approve(users.admin, "admin-try", 1);
      expect(res.status).toBe(404);
      expect(await skill("admin-try")).toMatchObject({
        inUse: null,
        waiting: 1,
      });
    });

    it("a member, an editor and an administrator get 404 on refuse, and nothing changes", async () => {
      const ed = await newMember(get(), "editor");
      const { users } = get();
      await send(ed, text("refuse-try"));
      for (const user of [users.bob, ed, users.admin]) {
        expect((await refuse(user, "refuse-try", 1)).status).toBe(404);
      }
      expect(await skill("refuse-try")).toMatchObject({ waiting: 1 });
      expect(
        (await storedAuditRows(get(), "skill.refused")).filter(
          (r) => r.data.name === "refuse-try",
        ),
      ).toEqual([]);
    });

    it("an owner turns a version down, and the audit row names the author and the text's hash", async () => {
      const ed = await newMember(get(), "editor");
      const { users } = get();
      await send(users.owner, text("turned"));
      expect((await approve(users.owner, "turned", 1)).status).toBe(204);
      await setup([call("turned"), { text: "done" }]);
      const chat = await turn(users.bob);
      const v2 = text("turned", { body: "second body" });
      await send(ed, v2);
      expect((await refuse(users.owner, "turned", 2)).status).toBe(204);
      expect(await skill("turned")).toMatchObject({ inUse: 1, waiting: 0 });
      expect((await review(ed, "turned", 2)).waiting).toBe(false);
      expect(
        (await storedAuditRows(get(), "skill.refused")).filter(
          (r) => r.data.name === "turned",
        ),
      ).toEqual([
        {
          actorId: users.owner.id,
          subjectId: ed.id,
          data: { name: "turned", version: 2, sha256: skillHash(v2) },
        },
      ]);
      expect(await chats(users.bob)).toEqual([chat]);
    });

    it("refuse needs a fresh session", async () => {
      const ed = await newMember(get(), "editor");
      const kit = get();
      await send(ed, text("fresh-refuse"));
      const owner2 = await newMember(kit, "owner");
      await kit.auth.api.revokeUserSessions({
        body: { userId: owner2.id },
        headers: kit.users.admin.headers,
      });
      expect((await kit.request(owner2, "GET", "/api/skills")).status).toBe(
        200,
      );
      expect((await refuse(owner2, "fresh-refuse", 1)).status).toBe(401);
      expect(await skill("fresh-refuse")).toMatchObject({ waiting: 1 });
    });

    it("approve needs a fresh session", async () => {
      const ed = await newMember(get(), "editor");
      const kit = get();
      await send(ed, text("fresh-approve"));
      const owner2 = await newMember(kit, "owner");
      await kit.auth.api.revokeUserSessions({
        body: { userId: owner2.id },
        headers: kit.users.admin.headers,
      });
      expect((await kit.request(owner2, "GET", "/api/skills")).status).toBe(
        200,
      );
      expect((await approve(owner2, "fresh-approve", 1)).status).toBe(401);
      expect(await skill("fresh-approve")).toMatchObject({ inUse: null });
    });

    it("withdraw needs a fresh session", async () => {
      const kit = get();
      const owner2 = await newMember(kit, "owner");
      await kit.auth.api.revokeUserSessions({
        body: { userId: owner2.id },
        headers: kit.users.admin.headers,
      });
      expect((await kit.request(owner2, "GET", "/api/skills")).status).toBe(
        200,
      );
      const rows = (await storedAuditRows(kit, "skill.withdrawn")).length;
      expect((await withdraw(owner2, SHIPPED.name)).status).toBe(401);
      expect(await skill(SHIPPED.name)).toMatchObject({ inUse: 0 });
      expect(await storedAuditRows(kit, "skill.withdrawn")).toHaveLength(rows);
    });

    it("an owner approves, and the audit row names the author, the approver and the text's hash", async () => {
      const ed = await newMember(get(), "editor");
      const { users } = get();
      const t = text("approved-one");
      await send(ed, t);
      expect((await approve(users.owner, "approved-one", 1)).status).toBe(204);
      expect(await skill("approved-one")).toMatchObject({ inUse: 1 });
      expect(
        (await storedAuditRows(get(), "skill.approved")).filter(
          (r) => r.data.name === "approved-one",
        ),
      ).toEqual([
        {
          actorId: users.owner.id,
          subjectId: ed.id,
          data: { name: "approved-one", version: 1, sha256: skillHash(t) },
        },
      ]);
    });

    it("an owner's own version is approved by the owner alone", async () => {
      const { users } = get();
      await send(users.owner, text("own-one"));
      expect((await approve(users.owner, "own-one", 1)).status).toBe(204);
      const [row] = (await storedAuditRows(get(), "skill.approved")).filter(
        (r) => r.data.name === "own-one",
      );
      expect([row?.actorId, row?.subjectId]).toEqual([
        users.owner.id,
        users.owner.id,
      ]);
    });

    it("the review shows hidden characters marked, against the version in use", async () => {
      const ed = await newMember(get(), "editor");
      const { users } = get();
      await send(users.owner, text("hidden", { body: "plain" }));
      await approve(users.owner, "hidden", 1);
      await send(ed, text("hidden", { body: "a​b" }));
      const r = await review(ed, "hidden", 2);
      expect(r.shown.after).toBe("a⟦U+200B⟧b");
      expect(r.shown.before).toBe("plain");
      expect(r).toMatchObject({
        waiting: true,
        inUse: 1,
        shipped: false,
        mayApprove: false,
      });
      expect((await review(users.owner, "hidden", 2)).mayApprove).toBe(true);
    });

    it("the review shows what a version uses, against the version in use", async () => {
      const { users } = get();
      const ed = await newMember(get(), "editor");
      await send(
        users.owner,
        text("uses", { personal: false, audience: "org-writers" }),
      );
      await approve(users.owner, "uses", 1);
      await send(ed, text("uses", { personal: true, audience: "everyone" }));
      expect((await review(ed, "uses", 2)).uses).toEqual({
        before: { personal: false, audience: "org-writers" },
        after: { personal: true, audience: "everyone" },
      });
    });

    it("a first version has nothing before it", async () => {
      const ed = await newMember(get(), "editor");
      await send(ed, text("first"));
      const r = await review(ed, "first", 1);
      expect([
        r.shown.before,
        r.shown.beforeDescription,
        r.uses.before,
      ]).toEqual([null, null, null]);
    });

    it("an owner stops a skill and brings the shipped one back", async () => {
      const { users } = get();
      expect((await withdraw(users.owner, SHIPPED.name)).status).toBe(204);
      expect(await skill(SHIPPED.name)).toMatchObject({ inUse: null });
      expect((await approve(users.owner, SHIPPED.name, 0)).status).toBe(204);
      expect(await skill(SHIPPED.name)).toMatchObject({ inUse: 0 });
      const withdrawn = (
        await storedAuditRows(get(), "skill.withdrawn")
      ).filter((r) => r.data.name === SHIPPED.name);
      expect(withdrawn.map((r) => r.data)).toEqual([
        { name: SHIPPED.name, version: 0 },
      ]);
      const approved = (await storedAuditRows(get(), "skill.approved")).filter(
        (r) => r.data.name === SHIPPED.name,
      );
      expect(approved).toEqual([
        {
          actorId: users.owner.id,
          subjectId: null,
          data: { name: SHIPPED.name, version: 0, sha256: skillHash(SHIPPED) },
        },
      ]);
    });

    it("a name a later release no longer ships, with no version, is listed without a text", async () => {
      const { users, deps } = get();
      const dropped = (name: string): Shipped => ({ ...SHIPPED, name });
      deps.skills = [
        SHIPPED,
        dropped("dropped-stopped"),
        dropped("dropped-back"),
      ];
      onTestFinished(() => {
        deps.skills = [SHIPPED];
      });
      expect((await withdraw(users.owner, "dropped-stopped")).status).toBe(204);
      expect((await withdraw(users.owner, "dropped-back")).status).toBe(204);
      expect((await approve(users.owner, "dropped-back", 0)).status).toBe(204);
      deps.skills = [SHIPPED];
      const listed = (await list(users.owner)).skills;
      for (const [name, state] of [
        ["dropped-stopped", "withdrawn"],
        ["dropped-back", "shipped"],
      ]) {
        expect(listed.find((s) => s.name === name)).toMatchObject({
          state,
          inUse: null,
          description: null,
          versions: [],
        });
      }
      expect(await skill(SHIPPED.name)).toMatchObject({
        description: SHIPPED.description,
      });
    });

    it("stopping a skill nobody uses, and version 0 of a name that was not shipped, are 404", async () => {
      const ed = await newMember(get(), "editor");
      const { users } = get();
      await send(ed, text("unused"));
      expect((await withdraw(users.owner, "unused")).status).toBe(404);
      expect((await withdraw(users.owner, "no-such-name")).status).toBe(404);
      expect((await approve(users.owner, "unused", 0)).status).toBe(404);
      expect((await approve(users.owner, "unused", 7)).status).toBe(404);
      expect((await refuse(users.owner, "unused", 7)).status).toBe(404);
      expect(
        (
          await get().request(
            users.owner,
            "GET",
            "/api/skills/unused/versions/7",
          )
        ).status,
      ).toBe(404);
    });

    it("a stop reaches the people who loaded the skill", async () => {
      const { users } = get();
      const { runtime } = await setup(
        Array.from({ length: 4 }, () => [call("reach"), { text: "ok" }]).flat(),
      );
      await send(users.owner, text("reach"));
      await approve(users.owner, "reach", 1);
      await turn(users.bob);
      expect(await chats(users.bob)).toHaveLength(1);
      expect((await withdraw(users.owner, "reach")).status).toBe(204);
      expect(await chats(users.bob)).toEqual([]);

      // Back in use: nothing had loaded it, so nothing ends.
      expect((await approve(users.owner, "reach", 1)).status).toBe(204);
      await turn(users.bob);
      await send(users.owner, text("reach", { body: "second" }));
      expect((await approve(users.owner, "reach", 2)).status).toBe(204);
      expect(await chats(users.bob)).toEqual([]);

      // Approving the version already in use changes nothing, so it ends nothing.
      const chat = await turn(users.bob);
      const stopped = runtime.stopped.length;
      expect((await approve(users.owner, "reach", 2)).status).toBe(204);
      expect(await chats(users.bob)).toEqual([chat]);
      expect(runtime.stopped).toHaveLength(stopped);

      await send(users.owner, text("reach-new"));
      expect((await approve(users.owner, "reach-new", 1)).status).toBe(204);
      expect(await chats(users.bob)).toEqual([chat]);
    });

    it("a deleted author shows as no name", async () => {
      const kit = get();
      const gone = await newMember(kit, "editor");
      const left = await newMember(kit, "editor");
      await send(gone, text("by-gone"));
      await send(left, text("by-left"));
      const { adapter } = await kit.auth.$context;
      await kit.auth.api.removeMember({
        body: {
          memberIdOrEmail: left.memberId,
          organizationId: kit.organizationId,
        },
        headers: kit.users.owner.headers,
      });
      await adapter.deleteMany({
        model: "session",
        where: [{ field: "userId", value: gone.id }],
      });
      await adapter.deleteMany({
        model: "member",
        where: [{ field: "userId", value: gone.id }],
      });
      await adapter.delete({
        model: "user",
        where: [{ field: "id", value: gone.id }],
      });
      const { skills } = await list(kit.users.owner);
      const author = (name: string) =>
        skills.find((s) => s.name === name)?.versions[0]?.authorName;
      expect(author("by-gone")).toBeNull();
      expect(author("by-left")).toMatch(/^fresh /);
      expect((await review(kit.users.owner, "by-gone", 1)).authorName).toBe(
        null,
      );
    });

    it("no skill text is in a log line or an audit row", async () => {
      const kit = get();
      const canary = "skillcanary-7c1e";
      await send(kit.users.owner, text("canaried", { body: canary }));
      await approve(kit.users.owner, "canaried", 1);
      expect(kit.log.text()).not.toContain(canary);
      for (const type of [
        "skill.submitted",
        "skill.approved",
        "skill.refused",
        "skill.withdrawn",
      ]) {
        expect(JSON.stringify(await storedAuditRows(kit, type))).not.toContain(
          canary,
        );
      }
    });

    // Last: it fills the server to its limit of 50 names.
    it("each refusal names its field", async () => {
      const kit = get();
      const { users } = kit;
      const field = async (body: unknown) => {
        const res = await kit.request(users.admin, "POST", "/api/skills", body);
        expect(res.status).toBe(400);
        return (
          (await res.json()) as { error: { code: string; field: string } }
        ).error;
      };
      expect(await field(text("Upper"))).toEqual({
        code: "SKILL_INVALID",
        field: "name",
        message: expect.any(String),
      });
      expect((await field(text("ok", { description: "a\nb" }))).field).toBe(
        "description",
      );
      expect(
        (await field(text("ok", { body: "a".repeat(65_537) }))).field,
      ).toBe("body");

      const busy = await newMember(kit, "editor");
      for (let i = 0; i < 5; i++) await send(busy, text(`busy-${i}`));
      const sixth = await kit.request(
        busy,
        "POST",
        "/api/skills",
        text("busy-5"),
      );
      expect([sixth.status, await sixth.json()]).toMatchObject([
        400,
        { error: { code: "SKILL_INVALID", field: "waiting" } },
      ]);

      // Fill the server to 50 names in use, straight through the store.
      const owner = users.owner;
      const inUse = (await list(owner)).skills.filter(
        (s) => s.inUse !== null,
      ).length;
      for (let i = inUse; i < 50; i++) {
        await withUser(kit.deps.db, owner.id, async (trx) => {
          const t = text(`fill-${i}`);
          const { version } = await submitSkill(trx, owner.actor, t);
          await approveSkill(trx, owner.actor, [SHIPPED], t.name, version);
        });
      }
      const res = await approve(owner, "busy-0", 1);
      expect([res.status, await res.json()]).toMatchObject([
        400,
        { error: { code: "SKILL_INVALID", field: "names" } },
      ]);
    });
  },
  { config: { assistant: cfg }, assistantRuntime: noRuntime },
);

forEachServerEngine("skills routes with the assistant off", (get) => {
  it("with the assistant off every skills route is 404 to an owner, and still 401 signed out and 403 to a person who is not a member", async () => {
    const { users } = get();
    for (const [user, status] of [
      [users.owner, 404],
      [users.mallory, 403],
      [null, 401],
    ] as const) {
      for (const [method, path, body] of ROUTES) {
        const res = await get().request(user, method, path, body);
        expect([method, path, res.status]).toEqual([method, path, status]);
      }
    }
  });
});

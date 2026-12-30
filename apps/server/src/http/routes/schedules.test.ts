import { randomBytes, randomUUID } from "node:crypto";
import {
  type AssistantConfig,
  claimFinish,
  claimNow,
  createSchedule,
  finishRun,
  noticeFacts,
  recordTold,
  type ScheduleInput,
  type ScheduleSettings,
  scheduleSettings,
  setScheduleSettings,
  withUser,
} from "@aios/core";
import { asOwner, sql as ownerSql } from "@aios/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { createBackground } from "../../assistant/background.js";
import { localSandbox, testMeter } from "../../testing/assistant.js";
import {
  callerOf,
  forEachServerEngine,
  newMember,
  personalSetupBody,
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";
import { callTool } from "../../testing/mcp.js";
import { type FakeTurn, startFakeModel } from "../../testing/model.js";
import { connect, testClient } from "../../testing/oauth.js";

// The runs go through the real `claude` binary.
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
  turnSeconds: 300,
  personalNotes: false,
  approvalSeconds: 300,
  meterUrl: "http://127.0.0.1:1",
  meterHost: "127.0.0.1",
  meterPort: 0,
};

/** With personal notes on, which a second part needs. */
const NOTES: AssistantConfig = {
  ...cfg,
  personalNotes: true,
  modelOperator: "Example",
  backgroundRuns: 2,
};

const HANG: FakeTurn = { hang: true };

const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({
  name: "Morning brief",
  prompt: "What changed?",
  mail: false,
  personal: false,
  at: "07:00",
  days: [1, 2, 3, 4, 5, 6, 7],
  zone: "UTC",
  ...over,
});

const LIMITS: ScheduleSettings = {
  stopped: false,
  monthLimit: 1_000_000_000,
  runLimit: 1_000_000_000,
  keepDays: 30,
};

/** Each of a person's routes, and what it is sent. */
const personal = (id: string, run: string) =>
  [
    ["GET", "/api/schedules", undefined],
    ["POST", "/api/schedules", input()],
    ["PUT", `/api/schedules/${id}`, input()],
    ["POST", `/api/schedules/${id}/pause`, undefined],
    ["POST", `/api/schedules/${id}/resume`, undefined],
    ["POST", `/api/schedules/${id}/run`, undefined],
    ["GET", `/api/schedules/runs/${run}`, undefined],
    ["POST", `/api/schedules/runs/${run}/finish`, undefined],
    ["DELETE", `/api/schedules/${id}`, undefined],
  ] as const;
const ADMIN = [
  ["GET", "/api/admin/schedules", undefined],
  ["PUT", "/api/admin/schedules/settings", { ...LIMITS, was: LIMITS }],
] as const;

type User = Pick<TestUser, "headers"> | null;
type Listed = {
  schedules: Record<string, unknown>[];
  runs: {
    id: string;
    scheduleId: string;
    outcome: string | null;
    reason: string | null;
    opened: boolean;
    hidden: boolean;
    waits: boolean;
  }[];
  state: string;
  keepDays: number;
  mail: boolean;
  folder: { state: string; key: boolean; empty: boolean };
  space: string;
};

const until = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 60_000, interval: 50 });

const errorOf = async (res: Response) => ({
  status: res.status,
  ...((await res.json()) as { error: { code: string } }).error,
});

forEachServerEngine(
  "schedule routes",
  (get) => {
    const req = (user: User, method: string, path: string, body?: unknown) =>
      get().request(user, method, path, body);

    const stored = () =>
      withUser(get().deps.db, get().users.admin.id, scheduleSettings);
    const settings = async (over: Partial<ScheduleSettings> = {}) =>
      req(get().users.admin, "PUT", "/api/admin/schedules/settings", {
        ...LIMITS,
        was: await stored(),
        ...over,
      });

    /** A model and a runner on it as `deps.background`, with a limit set. */
    const setup = async (turns: FakeTurn[] = [], slots = 2) => {
      const { deps, users, clock } = get();
      const model = await startFakeModel(turns);
      const meter = await testMeter(deps, model);
      const rt = localSandbox(model);
      const runner = createBackground(
        deps,
        { ...cfg, meterUrl: meter.url, backgroundRuns: slots },
        rt,
        meter,
      );
      deps.background = runner;
      onTestFinished(async () => {
        await runner.stopAll();
        deps.background = undefined;
        await meter.close();
        await model.close();
        await asOwner(deps.db, ownerSql`delete from app.schedules`);
      });
      await withUser(deps.db, users.admin.id, async (trx) =>
        setScheduleSettings(
          trx,
          users.admin.actor,
          LIMITS,
          await scheduleSettings(trx),
          clock.now(),
        ),
      );
      return { model, rt, runner };
    };

    const create = async (user: User, over: Partial<ScheduleInput> = {}) => {
      const res = await req(user, "POST", "/api/schedules", input(over));
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };
    const list = async (user: User) => {
      const res = await req(user, "GET", "/api/schedules");
      expect(res.status).toBe(200);
      return (await res.json()) as Listed;
    };
    const run = (user: User, id: string) =>
      req(user, "POST", `/api/schedules/${id}/run`);
    const started = async (user: User, id: string) => {
      // Refused while the last one's slot is not free yet.
      const res = await until(async () => {
        get().clock.advance(1);
        const r = await run(user, id);
        expect(r.status).toBe(202);
        return r;
      });
      return ((await res.json()) as { run: string }).run;
    };
    const ended = (user: User, id: string) =>
      until(async () => {
        const r = (await list(user)).runs.find((r) => r.id === id);
        if (!r?.outcome) throw new Error("the run has not ended");
        return r;
      });
    const answer = (user: User, id: string) =>
      req(user, "GET", `/api/schedules/runs/${id}`);
    const finish = (user: User, id: string) =>
      req(user, "POST", `/api/schedules/runs/${id}/finish`);
    const newAnswers = async (user: User) =>
      (
        (await (await req(user, "GET", "/api/me")).json()) as Listed & {
          newAnswers: number | null;
        }
      ).newAnswers;
    const rowsOf = async (type: string, user: TestUser) =>
      (await storedAuditRows(get(), type)).filter((r) => r.actorId === user.id);

    /** The deployment's assistant settings, until the test ends. */
    const configure = (assistant: AssistantConfig | undefined) => {
      const { config } = get().deps;
      config.assistant = assistant;
      onTestFinished(() => {
        config.assistant = undefined;
      });
    };
    const agree = (user: TestUser, to = NOTES) =>
      withUser(get().deps.db, user.id, async (trx) => {
        const facts = noticeFacts(to);
        if (facts === null) throw new Error("no notice");
        await recordTold(trx, user.id, facts);
      });
    /** A first answer of a new schedule with the box, stored without a run of the model. */
    const firstAnswer = async (m: TestUser) => {
      const { deps, clock } = get();
      const schedule = await create(m, { personal: true });
      const pepper = deps.config.personalKeyPepper;
      const first = await withUser(deps.db, m.id, async (trx) => {
        const at = clock.now();
        const { runId } = await claimNow(trx, m.id, schedule, at, randomUUID());
        const end = { outcome: "done", answer: "Without them." } as const;
        await finishRun(trx, pepper, m.id, runId, end, at);
        return runId;
      });
      clock.advance(1);
      return { schedule, first };
    };
    /** A new member who has unlocked and agreed. */
    const ready = async (role: "member" | "admin" = "member") => {
      const kit = get();
      const m = await newMember(kit, role);
      const { dek } = await setupPersonal(kit, m);
      await unlockAs(kit, m, dek);
      await agree(m);
      return m;
    };
    const waitsOf = async (user: User) =>
      (await list(user)).runs.filter((r) => r.waits).map((r) => r.id);
    const secondParts = async (m: TestUser) =>
      (
        await asOwner(
          get().deps.db,
          ownerSql<{ id: string }>`select id from app.schedule_runs
            where user_id = ${m.id} and kind = 'finish'`,
        )
      ).rows.map((r) => r.id);
    /** As through a proxy that says which protocol the browser used, on an address that is not local. */
    const behindProxy = async (
      user: TestUser,
      proto: "http" | "https",
      method: string,
      path: string,
    ) => {
      const { app, deps } = get();
      const { config } = deps;
      const local = config.publicUrl;
      config.publicUrl = "https://notes.example.com";
      try {
        return await app.request(`${local}${path}`, {
          method,
          headers: {
            cookie: user.headers.get("cookie") ?? "",
            origin: local,
            "x-forwarded-proto": proto,
          },
        });
      } finally {
        config.publicUrl = local;
      }
    };

    it("a schedule is made, listed, changed, paused, resumed and deleted", async () => {
      await setup();
      const kit = get();
      const m = await newMember(kit, "member");
      const boxes = { mail: true, personal: true };
      const id = await create(m, { zone: "Asia/Calcutta", ...boxes });
      expect(await list(m)).toEqual({
        schedules: [
          {
            ...input({ zone: "Asia/Kolkata", ...boxes }),
            id,
            paused: null,
            nextDueAt: expect.any(String),
            createdAt: expect.any(String),
          },
        ],
        runs: [],
        state: "on",
        keepDays: 30,
        mail: true,
        folder: { state: "unavailable", key: false, empty: true },
        space: "none",
      });
      const put = await req(
        m,
        "PUT",
        `/api/schedules/${id}`,
        input({ name: "Noon", at: "12:00" }),
      );
      expect(put.status).toBe(204);
      const one = async () => (await list(m)).schedules[0];
      expect(await one()).toMatchObject({ name: "Noon", at: "12:00" });
      for (const [act, paused] of [
        ["pause", "person"],
        ["resume", null],
      ] as const) {
        const res = await req(m, "POST", `/api/schedules/${id}/${act}`);
        expect(res.status).toBe(204);
        expect(await one()).toMatchObject({ paused });
      }
      expect((await req(m, "DELETE", `/api/schedules/${id}`)).status).toBe(204);
      expect((await list(m)).schedules).toEqual([]);

      const { mail } = kit.deps;
      kit.deps.mail = undefined;
      onTestFinished(() => {
        kit.deps.mail = mail;
      });
      expect((await list(m)).mail).toBe(false);
    });

    it("the list says why nothing runs", async () => {
      await setup();
      const m = await newMember(get(), "member");
      for (const [over, state] of [
        [{ stopped: true }, "stopped"],
        [{ stopped: true, monthLimit: null }, "stopped"],
        [{ monthLimit: null }, "no-limit"],
        [{ keepDays: 7 }, "on"],
      ] as const) {
        expect((await settings(over)).status).toBe(204);
        expect(await list(m)).toMatchObject({
          state,
          keepDays: "keepDays" in over ? 7 : 30,
        });
      }
    });

    it("a part that does not fit is 400 with its field, and the sixth active schedule is 409", async () => {
      await setup();
      const m = await newMember(get(), "member");
      const id = await create(m);
      for (const [over, field] of [
        [{ name: " " }, "name"],
        [{ name: "a".repeat(101) }, "name"],
        [{ prompt: "" }, "prompt"],
        [{ prompt: "a".repeat(32_769) }, "prompt"],
        [{ at: "24:00" }, "at"],
        [{ days: [] }, "days"],
        [{ days: [8] }, "days"],
        [{ zone: "Mars/Base" }, "zone"],
      ] as const) {
        for (const [method, path] of [
          ["POST", "/api/schedules"],
          ["PUT", `/api/schedules/${id}`],
        ] as const) {
          const res = await req(m, method, path, { ...input(), ...over });
          expect(await errorOf(res)).toMatchObject({
            status: 400,
            code: "INVALID_INPUT",
            field,
          });
        }
      }
      expect(
        (await req(m, "POST", "/api/schedules", { name: "only" })).status,
      ).toBe(400);
      for (let i = 0; i < 4; i++) await create(m);
      expect(
        await errorOf(await req(m, "POST", "/api/schedules", input())),
      ).toMatchObject({ status: 409, code: "TOO_MANY_SCHEDULES" });
      expect((await list(m)).schedules).toHaveLength(5);
    });

    it("another person's schedule and answer are 404 through every route", async () => {
      await setup([{ text: "Two notes." }]);
      const kit = get();
      const owner = await newMember(kit, "member");
      const id = await create(owner);
      const done = await started(owner, id);
      await ended(owner, done);
      const before = await list(owner);
      const others = [kit.users.bob, kit.users.admin, kit.users.owner];
      for (const [user, routes] of [
        ...others.map((u) => [u, personal(id, done)] as const),
        // Neither is an id, which PostgreSQL would raise on.
        [owner, personal("x", "x")] as const,
        [owner, personal(randomUUID(), randomUUID())] as const,
      ]) {
        for (const [method, path, body] of routes) {
          if (path === "/api/schedules") continue;
          const res = await req(user, method, path, body);
          expect([method, path, res.status]).toEqual([method, path, 404]);
          expect(await res.json()).toEqual({
            error: { code: "NOT_FOUND", message: expect.any(String) },
          });
        }
      }
      for (const user of others) {
        expect(await list(user)).toMatchObject({ schedules: [], runs: [] });
      }
      expect(await list(owner)).toEqual(before);
      expect(await newAnswers(kit.users.admin)).toBe(0);
    });

    it("with background runs off every route is 404, and /api/me says null", async () => {
      const kit = get();
      const { deps, users, clock } = kit;
      const { alice, admin } = users;
      expect(deps.background).toBeUndefined();
      const s = await withUser(deps.db, alice.id, (trx) =>
        createSchedule(
          trx,
          deps.config.personalKeyPepper,
          alice.id,
          input(),
          clock.now(),
        ),
      );
      const rows = () =>
        asOwner(
          deps.db,
          ownerSql`select s.*, t.* from app.schedules s, app.schedule_settings t`,
        ).then((r) => r.rows);
      const before = await rows();
      for (const [user, routes] of [
        [alice, personal(s.id, randomUUID())],
        [admin, ADMIN],
      ] as const) {
        for (const [method, path, body] of routes) {
          const res = await req(user, method, path, body);
          expect([method, path, res.status]).toEqual([method, path, 404]);
        }
      }
      expect(await rows()).toEqual(before);
      expect(await newAnswers(alice)).toBeNull();
      await setup();
      expect(await newAnswers(alice)).toBe(0);
    });

    it("a signed-out request, another origin and a person who is not a member are refused", async () => {
      await setup();
      const kit = get();
      const { alice, admin, mallory } = kit.users;
      const id = await create(alice);
      const mine = personal(id, randomUUID());
      for (const [method, path, body] of [...mine, ...ADMIN]) {
        expect([path, (await req(null, method, path, body)).status]).toEqual([
          path,
          401,
        ]);
        expect([path, (await req(mallory, method, path, body)).status]).toEqual(
          [path, 403],
        );
      }
      // A member is not told that the administrators' routes are there.
      for (const [method, path, body] of ADMIN) {
        expect((await req(alice, method, path, body)).status).toBe(404);
      }
      for (const [user, routes] of [
        [alice, mine],
        [admin, ADMIN],
      ] as const) {
        for (const [method, path, body] of routes) {
          if (method === "GET") continue;
          const res = await kit.app.request(
            `${kit.deps.config.publicUrl}${path}`,
            {
              method,
              headers: {
                cookie: user.headers.get("cookie") ?? "",
                origin: "https://evil.example",
                "content-type": "application/json",
              },
              body: JSON.stringify(body ?? {}),
            },
          );
          expect(await errorOf(res)).toMatchObject({
            status: 403,
            code: "BAD_ORIGIN",
          });
        }
      }
      expect((await list(alice)).schedules).toHaveLength(1);
    });

    it("an assistant or connector token cannot reach the routes", async () => {
      await setup();
      const kit = get();
      const a = await newMember(kit, "admin");
      const id = await create(a);
      const { accessToken } = await connect(kit, testClient(kit), a, [
        "notes:org:read",
        "offline_access",
      ]);
      // It is good where it belongs.
      expect((await callTool(kit, accessToken, "whoami", {})).status).toBe(200);
      for (const [method, path, body] of [
        ...personal(id, randomUUID()),
        ...ADMIN,
      ]) {
        const res = await kit.app.request(
          `${kit.deps.config.publicUrl}${path}`,
          {
            method,
            headers: {
              authorization: `Bearer ${accessToken}`,
              origin: kit.deps.config.publicUrl,
              "content-type": "application/json",
            },
            ...(body && { body: JSON.stringify(body) }),
          },
        );
        expect([method, path, res.status]).toEqual([method, path, 401]);
      }
      expect((await list(a)).schedules).toHaveLength(1);
    });

    it("a form from before the box for personal notes makes a schedule without it, and a change keeps it", async () => {
      await setup();
      const m = await newMember(get(), "member");
      const { personal: _, ...older } = input();
      const made = await req(m, "POST", "/api/schedules", older);
      expect(made.status).toBe(201);
      const { id } = (await made.json()) as { id: string };
      const one = async () => (await list(m)).schedules[0];
      expect(await one()).toMatchObject({ personal: false });
      for (const personal of [true, false]) {
        const put = (body: object) =>
          req(m, "PUT", `/api/schedules/${id}`, body);
        await put(input({ personal }));
        const name = `Later, ${personal}`;
        expect((await put({ ...older, name })).status).toBe(204);
        expect(await one()).toMatchObject({ name, personal });
      }
    });

    it("every answer carries no-store", async () => {
      await setup();
      const { alice, admin } = get().users;
      for (const [user, path, status] of [
        [alice, "/api/schedules", 200],
        [alice, "/api/schedules/runs/x", 404],
        [admin, "/api/admin/schedules", 200],
      ] as const) {
        const res = await req(user, "GET", path);
        expect([path, res.status]).toEqual([path, status]);
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
      expect((await settings()).headers.get("cache-control")).toBe("no-store");
    });

    it("each write is one audit row with ids and no text", async () => {
      await setup([{ text: "answer-canary" }]);
      const kit = get();
      const a = await newMember(kit, "admin");
      const canaries = ["name-canary", "prompt-canary", "answer-canary"];
      const text = { name: "name-canary", prompt: "prompt-canary" };
      const id = await create(a, text);
      const path = `/api/schedules/${id}`;
      const done = await started(a, id);
      await ended(a, done);
      expect(await (await answer(a, done)).json()).toEqual({
        answer: "answer-canary",
      });
      const stop = { ...LIMITS, stopped: true };
      for (const [method, to, body] of [
        ["PUT", path, input(text)],
        ["POST", `${path}/pause`, undefined],
        ["POST", `${path}/resume`, undefined],
        ["DELETE", path, undefined],
        ["PUT", "/api/admin/schedules/settings", { ...stop, was: LIMITS }],
      ] as const) {
        expect((await req(a, method, to, body)).status).toBe(204);
      }
      // Refused ones, whose errors and log lines hold none of it either.
      for (const bad of [
        { ...text, zone: "name-canary" },
        { ...text, name: "name-canary".repeat(10) },
        { ...text, days: "prompt-canary" },
      ]) {
        const res = await req(a, "POST", "/api/schedules", {
          ...input(),
          ...bad,
        });
        expect(res.status).toBe(400);
        const said = await res.text();
        for (const canary of canaries) expect(said).not.toContain(canary);
      }

      const row = (data: object) => ({
        actorId: a.id,
        subjectId: a.id,
        data,
      });
      const ids = row({ schedule: id });
      expect(await rowsOf("schedule.created", a)).toEqual([ids]);
      expect(await rowsOf("schedule.changed", a)).toEqual([ids, ids, ids]);
      expect(await rowsOf("schedule.deleted", a)).toEqual([ids]);
      expect(await rowsOf("schedule.run", a)).toEqual([
        row({
          schedule: id,
          run: done,
          outcome: "done",
          reason: null,
          turns: 1,
          tools: 0,
        }),
      ]);
      expect(await rowsOf("schedule.settings", a)).toEqual([
        {
          actorId: a.id,
          subjectId: null,
          data: { before: LIMITS, after: stop },
        },
      ]);
      const audit = await asOwner(
        kit.deps.db,
        ownerSql<{ row: string }>`select a::text as row from app.audit_log a`,
      );
      for (const canary of canaries) {
        expect(kit.log.text()).not.toContain(canary);
        expect(audit.rows.map((r) => r.row).join("\n")).not.toContain(canary);
      }
    });

    it("an answer is new until it is opened, and hidden from someone who left its team", async () => {
      await setup([{ text: "One." }, { text: "Two." }]);
      const kit = get();
      const m = await newMember(kit, "member");
      const team = {
        body: { teamId: kit.teams.t1, userId: m.id },
        headers: kit.users.admin.headers,
      };
      await kit.auth.api.addTeamMember(team);
      const id = await create(m);
      const first = await started(m, id);
      expect(await ended(m, first)).toMatchObject({
        scheduleId: id,
        outcome: "done",
        opened: false,
        hidden: false,
      });
      expect(await newAnswers(m)).toBe(1);
      const opened = await answer(m, first);
      expect(opened.status).toBe(200);
      expect(await opened.json()).toEqual({ answer: "One." });
      expect((await ended(m, first)).opened).toBe(true);
      expect(await newAnswers(m)).toBe(0);

      const second = await started(m, id);
      await ended(m, second);
      expect(await newAnswers(m)).toBe(1);
      await kit.auth.api.removeTeamMember(team);
      expect(await newAnswers(m)).toBe(0);
      expect((await ended(m, second)).hidden).toBe(true);
      expect((await answer(m, second)).status).toBe(404);
    });

    it("an answer that used the folder is 423 while locked and opens after an unlock, and another answer opens either way", async () => {
      await setup();
      const kit = get();
      const { deps, clock } = kit;
      const m = await newMember(kit, "member");
      const { dek } = await setupPersonal(kit, m);
      const id = await create(m);
      const pepper = deps.config.personalKeyPepper;
      /** A stored answer, of a run that read the folder or did not. */
      const stored = (readFolder: boolean) =>
        withUser(deps.db, m.id, async (trx) => {
          clock.advance(1);
          const { runId } = await claimNow(
            trx,
            m.id,
            id,
            clock.now(),
            randomUUID(),
          );
          const end = { outcome: "done", answer: "Lead.", readFolder } as const;
          await finishRun(trx, pepper, m.id, runId, end, clock.now());
          return runId;
        });
      const [folder, plain] = [await stored(true), await stored(false)];
      const refused = { status: 423, code: "PERSONAL_LOCKED" };

      expect((await answer(m, plain)).status).toBe(200);
      expect(await errorOf(await answer(m, folder))).toMatchObject(refused);
      expect(await newAnswers(m)).toBe(1);

      await unlockAs(kit, m, dek);
      const opened = await answer(m, folder);
      expect(opened.status).toBe(200);
      expect(await opened.json()).toEqual({ answer: "Lead." });
      expect((await answer(m, plain)).status).toBe(200);
      expect(await newAnswers(m)).toBe(0);

      // Another session of the same person has not unlocked it.
      const other = { headers: await signIn(kit, m.email, m.password) };
      expect(await errorOf(await answer(other, folder))).toMatchObject(refused);
      expect((await answer(other, plain)).status).toBe(200);
    });

    it("finishing needs an unlocked space, the notice of now and an answer that waits", async () => {
      const { model, runner } = await setup([], 1);
      const kit = get();
      const m = await newMember(kit, "member");
      const { schedule, first } = await firstAnswer(m);
      const box = (personal: boolean) =>
        req(m, "PUT", `/api/schedules/${schedule}`, input({ personal }));
      const refused = async (
        res: Response | Promise<Response>,
        status: number,
        code: string,
        more: object = {},
      ) => {
        expect(await errorOf(await res)).toEqual({
          status,
          code,
          message: expect.any(String),
          ...more,
        });
        expect(await secondParts(m)).toEqual([]);
      };
      const overHttp = () =>
        behindProxy(m, "http", "POST", `/api/schedules/runs/${first}/finish`);

      // Each step leaves every later reason to refuse in place, so the order shows.
      await settings({ stopped: true });
      await box(false);
      const { background } = kit.deps;
      configure(NOTES);
      kit.deps.background = undefined;
      await refused(finish(m, first), 404, "NOT_FOUND");
      kit.deps.background = background;
      configure({ ...NOTES, personalNotes: false });
      await refused(finish(m, first), 404, "NOT_FOUND");
      configure(NOTES);
      await refused(finish(m, "x"), 404, "NOT_FOUND");

      await refused(finish(m, first), 409, "PERSONAL_NOT_CONFIGURED");
      await refused(overHttp(), 409, "PERSONAL_NOT_CONFIGURED");
      const { dek } = await setupPersonal(kit, m);
      await refused(finish(m, first), 423, "PERSONAL_LOCKED");
      await unlockAs(kit, m, dek);
      await refused(overHttp(), 423, "PERSONAL_LOCKED");

      await refused(finish(m, first), 409, "NOTICE_CHANGED");
      await agree(m, { ...NOTES, modelOperator: "Other" });
      await refused(finish(m, first), 409, "NOTICE_CHANGED");
      await agree(m);

      const off = [409, "SCHEDULES_OFF"] as const;
      await refused(finish(m, randomUUID()), ...off, { state: "stopped" });
      await settings({ monthLimit: null });
      await refused(finish(m, randomUUID()), ...off, { state: "no-limit" });
      await settings();

      model.script([HANG]);
      const going = await started(m, schedule);
      await refused(finish(m, randomUUID()), 404, "NOT_FOUND");
      await refused(finish(m, first), 409, "SCHEDULE_BUSY");
      runner.stopRunning();
      await ended(m, going);

      model.script([HANG]);
      const other = await newMember(kit, "member");
      await started(other, await create(other));
      await refused(finish(m, first), 409, "NOT_WAITING");
      expect((await box(true)).status).toBe(204);
      await refused(finish(m, first), 503, "SCHEDULES_FULL");
      runner.stopRunning();

      model.script([{ text: "With them." }]);
      const res = await until(async () => {
        const r = await finish(m, first);
        expect(r.status).toBe(202);
        return r;
      });
      const { run: second } = (await res.json()) as { run: string };
      expect(await ended(m, second)).toMatchObject({ outcome: "done" });
      expect(await secondParts(m)).toEqual([second]);
      expect(await (await answer(m, second)).json()).toEqual({
        answer: "With them.",
      });
      expect(await errorOf(await finish(m, first))).toMatchObject({
        status: 409,
        code: "NOT_WAITING",
      });
    });

    it("a session without the passphrase can neither finish an answer nor open a second one", async () => {
      await setup([{ text: "With them." }]);
      configure(NOTES);
      const kit = get();
      const m = await ready();
      const { first } = await firstAnswer(m);
      const other = { headers: await signIn(kit, m.email, m.password) };
      const locked = { status: 423, code: "PERSONAL_LOCKED" };
      expect(await errorOf(await finish(other, first))).toMatchObject(locked);
      expect(await secondParts(m)).toEqual([]);

      const { run: second } = (await (await finish(m, first)).json()) as {
        run: string;
      };
      await ended(m, second);
      expect(await errorOf(await answer(other, second))).toMatchObject(locked);
      expect((await ended(m, second)).opened).toBe(false);
      expect((await answer(m, second)).status).toBe(200);
    });

    it("the list says whether the personal space is there and unlocked, and does not keep it unlocked, as a click does", async () => {
      await setup([HANG]);
      configure(NOTES);
      const kit = get();
      const { clock } = kit;
      const m = await newMember(kit, "member");
      const space = async () => (await list(m)).space;
      expect(await space()).toBe("none");
      const { dek } = await setupPersonal(kit, m);
      expect(await space()).toBe("locked");
      await unlockAs(kit, m, dek);
      expect(await space()).toBe("unlocked");
      for (const [proto, says] of [
        ["http", "locked"],
        ["https", "unlocked"],
      ] as const) {
        const res = await behindProxy(m, proto, "GET", "/api/schedules");
        expect(await res.json()).toMatchObject({ space: says });
      }

      await agree(m);
      const { first } = await firstAnswer(m);
      clock.advance(800_000);
      expect((await finish(m, first)).status).toBe(202);
      clock.advance(800_000);
      expect(await space()).toBe("unlocked");
      clock.advance(200_000);
      expect(await space()).toBe("locked");
      expect(kit.unlock.has(callerOf(m))).toBe(false);
    });

    it("two clicks at once start one run", async () => {
      await setup([HANG]);
      configure(NOTES);
      const m = await ready();
      const { first } = await firstAnswer(m);
      const clicks = await Promise.all([finish(m, first), finish(m, first)]);
      expect(clicks.map((r) => r.status).sort()).toEqual([202, 409]);
      const refused = clicks.find((r) => r.status === 409) as Response;
      expect((await errorOf(refused)).code).toBe("SCHEDULE_BUSY");
      expect(await secondParts(m)).toHaveLength(1);
    });

    it("another member, and an administrator, get 404 for finishing and for opening the answer", async () => {
      await setup([{ text: "With them." }]);
      configure(NOTES);
      const m = await ready();
      const others = [await ready(), await ready("admin")];
      const { first } = await firstAnswer(m);
      const gone = { status: 404, code: "NOT_FOUND" };
      for (const o of others)
        expect(await errorOf(await finish(o, first))).toMatchObject(gone);
      expect(await waitsOf(m)).toEqual([first]);

      const { run: second } = (await (await finish(m, first)).json()) as {
        run: string;
      };
      await ended(m, second);
      for (const o of others) {
        expect(await errorOf(await finish(o, second))).toMatchObject(gone);
        expect(await errorOf(await answer(o, second))).toMatchObject(gone);
        expect(await list(o)).toMatchObject({ schedules: [], runs: [] });
      }
      expect(await secondParts(m)).toEqual([second]);
      expect((await answer(m, second)).status).toBe(200);
    });

    it("with personal notes off nothing waits, the box is kept and a second answer still opens", async () => {
      await setup([{ text: "With them." }]);
      configure(NOTES);
      const m = await ready();
      const done = await firstAnswer(m);
      const { run: second } = (await (await finish(m, done.first)).json()) as {
        run: string;
      };
      await ended(m, second);
      const { first } = await firstAnswer(m);
      expect(await waitsOf(m)).toEqual([first]);

      configure({ ...NOTES, personalNotes: false });
      const off = await list(m);
      expect(off.runs.map((r) => r.waits)).toEqual([false, false, false]);
      expect(off.schedules.map((s) => s.personal)).toEqual([true, true]);
      expect(await (await answer(m, second)).json()).toEqual({
        answer: "With them.",
      });
      configure(NOTES);
      expect(await waitsOf(m)).toEqual([first]);
    });

    it("a new personal key through its route opens a finished answer, and says how many it emptied", async () => {
      await setup();
      configure(NOTES);
      const { deps, clock, log } = get();
      const m = await newMember(get(), "member");
      const { dek } = await setupPersonal(get(), m);
      const pepper = deps.config.personalKeyPepper;
      const finished = async () => {
        const { first } = await firstAnswer(m);
        const id = await withUser(deps.db, m.id, async (trx) => {
          const at = clock.now();
          const boot = randomUUID();
          const { runId } = await claimFinish(trx, m.id, first, [], at, boot);
          const end = { outcome: "done", answer: "With them.", dek } as const;
          await finishRun(trx, pepper, m.id, runId, end, at);
          return runId;
        });
        return { first, id };
      };
      const kept = await finished();
      const bad = await finished();
      await asOwner(
        deps.db,
        ownerSql`update app.schedule_runs set sealed = ${randomBytes(40)}
          where id = ${bad.id}`,
      );
      const newDek = randomBytes(32);
      const from = log.lines.length;
      const res = await req(m, "POST", "/api/personal/rotate", {
        ...(await personalSetupBody(newDek)),
        dek: dek.toString("base64"),
        newDek: newDek.toString("base64"),
      });
      expect(res.status).toBe(204);
      expect(log.lines.slice(from)).toContain(
        "personal: a new key emptied 1 finished answers that did not open",
      );
      expect((await answer(m, kept.id)).status).toBe(423);
      await unlockAs(get(), m, newDek);
      expect(await (await answer(m, kept.id)).json()).toEqual({
        answer: "With them.",
      });
      expect((await answer(m, bad.id)).status).toBe(404);
      expect(await waitsOf(m)).toEqual([bad.first]);
    });

    it("nothing waits for someone with no personal space", async () => {
      await setup();
      configure(NOTES);
      const m = await newMember(get(), "member");
      const { first } = await firstAnswer(m);
      const { space, runs } = await list(m);
      expect(space).toBe("none");
      expect(runs).toMatchObject([{ id: first, waits: false }]);
      await setupPersonal(get(), m);
      expect(await waitsOf(m)).toEqual([first]);
    });

    it("the end of a second part is one audit row, and the click is none", async () => {
      const { model } = await setup();
      configure(NOTES);
      const kit = get();
      const m = await ready();
      const { schedule, first } = await firstAnswer(m);
      const rows = async () =>
        (
          await asOwner(
            kit.deps.db,
            ownerSql<{ type: string }>`select type from app.audit_log
              where actor_id = ${m.id} or subject_id = ${m.id} order by seq`,
          )
        ).rows.map((r) => r.type);
      const before = await rows();
      const clicked = Promise.withResolvers<void>();
      model.script([{ text: "With them.", after: clicked.promise }]);
      const { run: second } = (await (await finish(m, first)).json()) as {
        run: string;
      };
      await until(() => expect(model.requests).toHaveLength(1));
      expect(await rows()).toEqual(before);
      clicked.resolve();
      await until(async () =>
        expect(await rows()).toEqual([...before, "schedule.run"]),
      );
      expect(await rowsOf("schedule.run", m)).toEqual([
        {
          actorId: m.id,
          subjectId: m.id,
          data: {
            schedule,
            run: second,
            outcome: "done",
            reason: null,
            turns: 1,
            tools: 0,
          },
        },
      ]);
    });

    it("an answer is refused to a revoked session that the cookie cache still accepts", async () => {
      await setup();
      const kit = get();
      const m = await newMember(kit, "member");
      await list(m);
      await kit.auth.api.revokeUserSessions({
        body: { userId: m.id },
        headers: kit.users.admin.headers,
      });
      expect((await req(m, "GET", "/api/schedules")).status).toBe(200);
      expect((await answer(m, randomUUID())).status).toBe(401);
      expect((await finish(m, randomUUID())).status).toBe(401);
    });

    it("run now works on a paused schedule and counts against the limits, and a second at once is refused", async () => {
      const { model, runner, rt } = await setup([HANG], 1);
      const kit = get();
      const [m, other] = [
        await newMember(kit, "member"),
        await newMember(kit, "member"),
      ];
      const id = await create(m);
      const hers = await create(other);
      await req(m, "POST", `/api/schedules/${id}/pause`);
      const going = await started(m, id);
      await until(() => expect(model.requests).toHaveLength(1));
      expect(await errorOf(await run(m, id))).toMatchObject({
        status: 409,
        code: "SCHEDULE_BUSY",
      });
      expect(await errorOf(await run(other, hers))).toMatchObject({
        status: 503,
        code: "SCHEDULES_FULL",
      });
      runner.stopRunning();
      await ended(m, going);
      expect((await list(m)).schedules[0]).toMatchObject({ paused: "person" });

      // What a run by hand costs is counted, and the next one is held by it.
      model.script([{ text: "ok" }]);
      const paid = await started(m, id);
      expect((await ended(m, paid)).outcome).toBe("done");
      await settings({ monthLimit: 1 });
      const held = await started(m, id);
      expect(await ended(m, held)).toMatchObject({
        outcome: "skipped",
        reason: "background",
      });
      expect(rt.started).toHaveLength(2);

      for (const [over, state] of [
        [{ stopped: true }, "stopped"],
        [{ monthLimit: null }, "no-limit"],
      ] as const) {
        await settings(over);
        expect(await errorOf(await run(m, id))).toMatchObject({
          status: 409,
          code: "SCHEDULES_OFF",
          state,
        });
      }
    });

    it("deleting a schedule through its route ends its run", async () => {
      const { model, rt } = await setup([HANG]);
      const m = await newMember(get(), "member");
      const id = await create(m);
      await started(m, id);
      await until(() => expect(model.requests).toHaveLength(1));
      expect((await req(m, "DELETE", `/api/schedules/${id}`)).status).toBe(204);
      await until(() => expect(rt.stopped).toHaveLength(1));
      expect((await list(m)).runs).toEqual([]);
      expect(await rowsOf("schedule.run", m)).toEqual([]);
    });

    it("stopping all schedules ends the runs that are going", async () => {
      const { model, rt } = await setup([HANG, HANG]);
      const kit = get();
      const people = [
        await newMember(kit, "member"),
        await newMember(kit, "member"),
      ];
      const runs: string[] = [];
      for (const m of people) runs.push(await started(m, await create(m)));
      await until(() => expect(model.requests).toHaveLength(2));
      // Another change of the settings ends none.
      expect((await settings({ keepDays: 7 })).status).toBe(204);
      // One that does not fit is no stop.
      expect((await settings({ stopped: true, keepDays: 31 })).status).toBe(
        400,
      );
      await new Promise((r) => setTimeout(r, 1_000));
      expect(model.open()).toBe(2);
      expect((await settings({ stopped: true })).status).toBe(204);
      for (const [i, m] of people.entries()) {
        expect(await ended(m, runs[i] ?? "")).toMatchObject({
          outcome: "interrupted",
          reason: "stopped",
        });
      }
      await until(() => expect(rt.live()).toBe(0));
    });

    it("a stale settings page is answered 409, writes no audit row and stops no run", async () => {
      const { model } = await setup([HANG]);
      const kit = get();
      const m = await newMember(kit, "member");
      const id = await started(m, await create(m));
      await until(() => expect(model.requests).toHaveLength(1));
      expect((await settings({ keepDays: 7 })).status).toBe(204);
      const audited = await storedAuditRows(kit, "schedule.settings");
      const stale = await req(
        kit.users.admin,
        "PUT",
        "/api/admin/schedules/settings",
        { ...LIMITS, stopped: true, was: LIMITS },
      );
      expect(await errorOf(stale)).toMatchObject({
        status: 409,
        code: "SETTINGS_CHANGED",
      });
      expect(await stored()).toEqual({ ...LIMITS, keepDays: 7 });
      expect(await storedAuditRows(kit, "schedule.settings")).toEqual(audited);
      await new Promise((r) => setTimeout(r, 1_000));
      expect(model.open()).toBe(1);
      expect((await list(m)).runs.find((r) => r.id === id)?.outcome).toBeNull();
    });

    it("an administrator's list names owner, time, state and cost, and no prompt", async () => {
      await setup([{ text: "answer-canary" }]);
      const kit = get();
      const m = await newMember(kit, "member");
      const id = await create(m, {
        name: "name-canary",
        prompt: "prompt-canary",
      });
      await ended(m, await started(m, id));
      await req(m, "POST", `/api/schedules/${id}/pause`);
      const res = await req(kit.users.admin, "GET", "/api/admin/schedules");
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("canary");
      const body = JSON.parse(text) as { schedules: { spent: number }[] };
      expect(body).toEqual({
        settings: LIMITS,
        schedules: [
          {
            id,
            userId: m.id,
            at: "07:00",
            days: [1, 2, 3, 4, 5, 6, 7],
            zone: "UTC",
            paused: "person",
            nextDueAt: null,
            lastOutcome: "done",
            lastReason: null,
            lastEndedAt: expect.any(String),
            spent: expect.any(Number),
          },
        ],
      });
      expect(body.schedules[0]?.spent).toBeGreaterThan(0);
    });

    it("settings that do not fit are 400 and change nothing", async () => {
      await setup();
      const kit = get();
      for (const bad of [
        { keepDays: 0 },
        { keepDays: 31 },
        { monthLimit: -1 },
        { runLimit: 0.5 },
        { runLimit: null },
        { stopped: "yes" },
        { more: 1 },
        { was: undefined },
        { was: { ...LIMITS, more: 1 } },
      ]) {
        const res = await settings(bad as Partial<ScheduleSettings>);
        expect([bad, (await errorOf(res)).code]).toEqual([
          bad,
          "INVALID_INPUT",
        ]);
      }
      const res = await req(kit.users.admin, "GET", "/api/admin/schedules");
      expect(await res.json()).toEqual({ settings: LIMITS, schedules: [] });
    });
  },
  { withMail: true },
);

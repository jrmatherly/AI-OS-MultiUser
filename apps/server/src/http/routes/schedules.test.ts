import { randomUUID } from "node:crypto";
import {
  type AssistantConfig,
  claimNow,
  createSchedule,
  finishRun,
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
  forEachServerEngine,
  newMember,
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
  gatewayUrl: "http://127.0.0.1:1",
  image: "sandbox:1",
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
  }[];
  state: string;
  keepDays: number;
  mail: boolean;
  folder: { state: string; key: boolean; empty: boolean };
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
    const newAnswers = async (user: User) =>
      (
        (await (await req(user, "GET", "/api/me")).json()) as Listed & {
          newAnswers: number | null;
        }
      ).newAnswers;
    const rowsOf = async (type: string, user: TestUser) =>
      (await storedAuditRows(get(), type)).filter((r) => r.actorId === user.id);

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

import { randomBytes, randomUUID } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import {
  type AssistantConfig,
  approveSkill,
  createNote,
  listNotes,
  setLimit,
  submitSkill,
  withdrawSkill,
  withUser,
} from "@aios/core";
import { asOwner, sql as ownerSql } from "@aios/core/testing";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { createAuth } from "../auth/auth.js";
import { removeMember } from "../auth/membership.js";
import {
  collect,
  inert,
  localSandbox,
  testMeter,
} from "../testing/assistant.js";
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
} from "../testing/kit.js";
import { type FakeTurn, startFakeModel } from "../testing/model.js";
import { ChatFullError, MAX_CHAT_BYTES } from "./chats.js";
import {
  type AssistantPool,
  BusyError,
  createPool,
  FullError,
  GoneError,
} from "./pool.js";
import { SandboxError, type SandboxRuntime } from "./sandbox.js";
import type { AssistantEvent } from "./turn.js";

type Approval = Extract<AssistantEvent, { type: "approval" }>;

// Every test runs the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const testAssistantConfig: AssistantConfig = {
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

// The model the kit's own meter forwards to.
const kitModel = await startFakeModel([]);
afterAll(() => kitModel.close());

// Each test brings its own fake model, so the kit's pool starts sandboxes on the current test's runtime.
let current: ReturnType<typeof localSandbox> | undefined;
const runtime: SandboxRuntime = {
  start: (userId, signal) => {
    if (current === undefined) throw new Error("no runtime for this test");
    return current.start(userId, signal);
  },
};

forEachServerEngine(
  "the assistant pool",
  (get) => {
    let t1Note: string;
    let t2Note: string;
    let kitPool: AssistantPool | undefined;
    const signal = new AbortController().signal;

    beforeAll(async () => {
      const { deps, users, teams } = get();
      kitPool = deps.assistant;
      const create = (user: TestUser, teamId: string, body: string) =>
        withUser(deps.db, user.id, (trx) =>
          createNote(
            trx,
            user.actor,
            { scope: "team", teamId },
            { path: `${body}.md`, title: body, body },
          ),
        ) as Promise<{ id: string }>;
      t1Note = (await create(users.alice, teams.t1, "aliceteamword")).id;
      t2Note = (await create(users.bob, teams.t2, "bobteamword")).id;
    });
    afterAll(() => kitPool?.stopAll());

    /** A fresh model and runtime, and a fresh pool on them as `deps.assistant`. */
    const setup = async (
      turns: FakeTurn[],
      cfg: Partial<AssistantConfig> = {},
    ) => {
      const model = await startFakeModel(turns);
      const meter = await testMeter(get().deps, model);
      const rt = localSandbox(model);
      current = rt;
      // The pool reads `config` at each turn, so a test may change it between turns.
      const config = { ...testAssistantConfig, meterUrl: meter.url, ...cfg };
      const pool = createPool(get().deps, config, rt, meter);
      get().deps.assistant = pool;
      onTestFinished(async () => {
        await pool.stopAll();
        await meter.close();
        await model.close();
      });
      return { model, meter, runtime: rt, pool, config };
    };

    /** The kit's own meter, for a pool whose runtime runs no `claude`. */
    const kitMeter = () => {
      const meter = get().deps.meter;
      if (meter === undefined) throw new Error("the kit built no meter");
      return meter;
    };

    /** A new member, in `teamId` when given, so a test may ban or move them. */
    const person = async (teamId?: string): Promise<TestUser> => {
      const kit = get();
      const m = await newMember(kit, "editor");
      if (teamId === undefined) return m;
      await kit.auth.api.addTeamMember({
        body: { teamId, userId: m.id },
        headers: kit.users.admin.headers,
      });
      return { ...m, actor: { ...m.actor, teamIds: [teamId] } };
    };

    const read = (id: () => string): FakeTurn => ({
      tool: "mcp__notes__read_note",
      input: { id: id() },
    });

    const lastOf = async (it: AsyncIterable<unknown>) =>
      (await collect(it)).at(-1);

    it("the kit builds a pool and a meter, and its turn is recorded", async () => {
      kitModel.script([{ text: "hi" }]);
      const rt = localSandbox(kitModel);
      current = rt;
      const { deps, users } = get();
      const { alice } = users;
      if (kitPool === undefined) throw new Error("the kit built no pool");
      const usage = async () =>
        Number(
          (
            await asOwner(
              deps.db,
              ownerSql<{ n: string }>`
                select count(*)::text as n from app.assistant_usage
                where user_id = ${alice.id}`,
            )
          ).rows[0]?.n,
        );
      const before = await usage();
      expect(
        await lastOf(await kitPool.turn(alice.actor, { prompt: "a", signal })),
      ).toMatchObject({ type: "done" });
      expect(rt.started).toEqual([alice.id]);
      expect(deps.meter).toBeDefined();
      await vi.waitFor(async () =>
        expect(await usage()).toBeGreaterThan(before),
      );
      await kitPool.stopUser(alice.id);
    });

    it("a second turn while one runs is refused", async () => {
      const { pool } = await setup([{ text: "first" }]);
      const { alice } = get().users;
      const first = await pool.turn(alice.actor, { prompt: "a", signal });
      await expect(
        pool.turn(alice.actor, { prompt: "b", signal }),
      ).rejects.toBeInstanceOf(BusyError);
      expect((await collect(first)).at(-1)?.type).toBe("done");
    });

    it("two people run at once, each in their own sandbox", async () => {
      const { pool, runtime } = await setup([{ text: "hi" }, { text: "hi" }]);
      const { alice, bob } = get().users;
      const [a, b] = await Promise.all([
        pool.turn(alice.actor, { prompt: "a", signal }),
        pool.turn(bob.actor, { prompt: "b", signal }),
      ]);
      const ends = await Promise.all([lastOf(a), lastOf(b)]);
      expect(ends).toMatchObject([{ type: "done" }, { type: "done" }]);
      expect(runtime.started).toEqual([alice.id, bob.id]);
    });

    it("a person's second turn reuses their sandbox", async () => {
      const { pool, runtime } = await setup([{ text: "1" }, { text: "2" }]);
      const { alice } = get().users;
      await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
      expect(
        await lastOf(await pool.turn(alice.actor, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id]);
    });

    it("an idle sandbox is stopped by sweep after idleSeconds, and not before", async () => {
      const { pool, runtime } = await setup([{ text: "hi" }]);
      const { alice } = get().users;
      const { clock } = get();
      await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
      clock.advance(599_000);
      await pool.sweep();
      expect(runtime.stopped).toEqual([]);
      clock.advance(1_000);
      await pool.sweep();
      expect(runtime.stopped).toEqual([alice.id]);
    });

    it("at the cap the longest-idle sandbox makes room", async () => {
      const { pool, runtime } = await setup(
        [{ text: "1" }, { text: "2" }, { text: "3" }],
        { maxSandboxes: 2 },
      );
      const { alice, bob, carol } = get().users;
      await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
      get().clock.advance(1_000);
      await collect(await pool.turn(bob.actor, { prompt: "b", signal }));
      expect(
        await lastOf(await pool.turn(carol.actor, { prompt: "c", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.stopped).toEqual([alice.id]);
    });

    it("at the cap with every sandbox busy the turn is refused with FullError", async () => {
      const { pool, model } = await setup([{ hang: true }], {
        maxSandboxes: 1,
      });
      const { alice, bob } = get().users;
      const events = collect(
        await pool.turn(alice.actor, { prompt: "a", signal }),
      );
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      await expect(
        pool.turn(bob.actor, { prompt: "b", signal }),
      ).rejects.toBeInstanceOf(FullError);
      await pool.stopUser(alice.id);
      expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
    });

    it("two people starting at once at a cap of one: one runs, one gets FullError", async () => {
      const { pool, runtime } = await setup([{ text: "hi" }], {
        maxSandboxes: 1,
      });
      const { alice, bob } = get().users;
      const [a, b] = await Promise.allSettled([
        pool.turn(alice.actor, { prompt: "a", signal }),
        pool.turn(bob.actor, { prompt: "b", signal }),
      ]);
      expect(b.status === "rejected" && b.reason).toBeInstanceOf(FullError);
      if (a.status !== "fulfilled") throw a.reason;
      expect(await lastOf(a.value)).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id]);
    });

    it("leaving a team ends the conversation", async () => {
      const { pool, model, runtime } = await setup([
        read(() => t1Note),
        { text: "read it" },
        { text: "again" },
      ]);
      const kit = get();
      const alice = await person(kit.teams.t1);
      const events = await collect(
        await pool.turn(alice.actor, { prompt: "read it", signal }),
      );
      expect(JSON.stringify(model.requests[1])).toContain("aliceteamword");
      const { conversation } = events.at(-1) as { conversation: string };
      const removed = await kit.request(
        kit.users.admin,
        "POST",
        "/api/auth/organization/remove-team-member",
        { teamId: kit.teams.t1, userId: alice.id },
      );
      expect(removed.status).toBe(200);
      const now = { ...alice.actor, teamIds: [] };
      await expect(
        pool.turn(now, { prompt: "again", conversation, signal }),
      ).rejects.toBeInstanceOf(GoneError);
      expect(runtime.stopped).toEqual([alice.id]);
      expect(
        await lastOf(await pool.turn(now, { prompt: "again", signal })),
      ).toMatchObject({ type: "done" });
      expect(JSON.stringify(model.requests.at(-1))).not.toContain(
        "aliceteamword",
      );
    });

    it("a changed role starts a fresh sandbox", async () => {
      const { pool, runtime } = await setup([{ text: "1" }, { text: "2" }]);
      const { alice } = get().users;
      await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
      const demoted = { ...alice.actor, orgRole: "member" as const };
      expect(
        await lastOf(await pool.turn(demoted, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id, alice.id]);
      expect(runtime.stopped).toEqual([alice.id]);
    });

    it("a sandbox that fails a turn is dropped, with its conversations, and the next turn starts a fresh one", async () => {
      const { runtime, config, meter } = await setup([
        { text: "1" },
        { text: "2" },
      ]);
      let dead = false;
      const pool = createPool(
        get().deps,
        config,
        {
          async start(userId, signal) {
            const s = await runtime.start(userId, signal);
            if (runtime.started.length > 1) return s;
            return {
              ...s,
              spawn: (command, opts) =>
                dead
                  ? {
                      stdin: new PassThrough(),
                      stdout: Readable.from([]),
                      exit: Promise.resolve(1),
                      kill: () => {},
                    }
                  : s.spawn(command, opts),
            };
          },
        },
        meter,
      );
      onTestFinished(() => pool.stopAll());
      const { alice } = get().users;
      const first = await lastOf(
        await pool.turn(alice.actor, { prompt: "a", signal }),
      );
      const { conversation } = first as { conversation: string };
      dead = true;
      expect(
        await lastOf(await pool.turn(alice.actor, { prompt: "b", signal })),
      ).toEqual({ type: "error", code: "SANDBOX" });
      await expect(
        pool.turn(alice.actor, { prompt: "c", conversation, signal }),
      ).rejects.toBeInstanceOf(GoneError);
      expect(
        await lastOf(await pool.turn(alice.actor, { prompt: "d", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id, alice.id]);
      expect(runtime.stopped).toEqual([alice.id]);
    });

    it("a conversation id the sandbox never issued is refused with GoneError", async () => {
      const { pool } = await setup([{ text: "1" }]);
      const { alice } = get().users;
      await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
      await expect(
        pool.turn(alice.actor, {
          prompt: "b",
          conversation: randomUUID(),
          signal,
        }),
      ).rejects.toBeInstanceOf(GoneError);
    });

    it("dropUser ends the run and stops the sandbox", async () => {
      const { pool, model, runtime } = await setup([{ hang: true }]);
      const kit = get();
      const { alice } = kit.users;
      const events = collect(
        await pool.turn(alice.actor, { prompt: "a", signal }),
      );
      // Once claude is waiting on the model, so a live process must be killed.
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      kit.deps.keyBus.dropUser(alice.id);
      expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
      await vi.waitFor(() => expect(runtime.stopped).toEqual([alice.id]), {
        timeout: 30_000,
      });
      await vi.waitFor(() => expect(runtime.live()).toBe(0), {
        timeout: 30_000,
      });
      expect(kit.keyBus.droppedUsers).toContain(alice.id);
    });

    it("a ban ends the run and stops the sandbox", async () => {
      const { pool, model, runtime } = await setup([{ hang: true }]);
      const kit = get();
      const m = await person();
      const events = collect(await pool.turn(m.actor, { prompt: "a", signal }));
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      // The HTTP path is disabled; the server calls it as this does.
      await kit.auth.api.banUser({
        body: { userId: m.id },
        headers: kit.users.admin.headers,
      });
      expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]), {
        timeout: 30_000,
      });
    });

    it("removing a member stops their sandbox", async () => {
      const { pool, runtime } = await setup([{ text: "hi" }]);
      const kit = get();
      const m = await person();
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      await removeMember(kit.deps, kit.users.admin, m.id);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]), {
        timeout: 30_000,
      });
    });

    it("dropSession ends that session's run and keeps the sandbox", async () => {
      const { pool, model, runtime } = await setup([
        { hang: true },
        { text: "after" },
      ]);
      const kit = get();
      const { alice } = kit.users;
      const events = collect(
        await pool.turn(alice.actor, { prompt: "a", signal }),
      );
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      kit.deps.keyBus.dropSession(alice.actor.sessionId);
      expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
      expect(runtime.stopped).toEqual([]);
      expect(
        await lastOf(await pool.turn(alice.actor, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id]);
    });

    it("dropSession of another session leaves the run alone", async () => {
      const { pool } = await setup([{ text: "hi" }]);
      const kit = get();
      const { alice } = kit.users;
      const it = await pool.turn(alice.actor, { prompt: "a", signal });
      kit.deps.keyBus.dropSession(kit.users.bob.actor.sessionId);
      expect(await lastOf(it)).toMatchObject({ type: "done" });
    });

    it("stopAll stops every sandbox, and a turn after it is refused with SandboxError", async () => {
      const { pool, runtime } = await setup([{ text: "1" }, { text: "2" }]);
      const { alice, bob } = get().users;
      await collect(await pool.turn(alice.actor, { prompt: "a", signal }));
      await collect(await pool.turn(bob.actor, { prompt: "b", signal }));
      await pool.stopAll();
      expect([...runtime.stopped].sort()).toEqual([alice.id, bob.id].sort());
      await expect(
        pool.turn(alice.actor, { prompt: "c", signal }),
      ).rejects.toBeInstanceOf(SandboxError);
    });

    it("stopUser while the sandbox is starting refuses the turn and stops the sandbox", async () => {
      const { pool, runtime } = await setup([{ text: "after" }]);
      const { alice } = get().users;
      const turn = pool.turn(alice.actor, { prompt: "a", signal });
      const stopped = pool.stopUser(alice.id);
      await expect(turn).rejects.toBeInstanceOf(SandboxError);
      await stopped;
      expect(runtime.stopped).toEqual([alice.id]);
      expect(
        await lastOf(await pool.turn(alice.actor, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id, alice.id]);
    });

    it("a completed turn writes one assistant.turn row with counts and no text", async () => {
      await setup([
        read(() => t1Note),
        read(() => t2Note),
        { text: "done reading" },
      ]);
      const kit = get();
      const m = await person(kit.teams.t1);
      const pool = kit.deps.assistant as AssistantPool;
      await collect(
        await pool.turn(m.actor, { prompt: "promptcanary", signal }),
      );
      const rows = (await storedAuditRows(kit, "assistant.turn")).filter(
        (r) => r.actorId === m.id,
      );
      expect(rows).toEqual([
        {
          actorId: m.id,
          subjectId: null,
          data: {
            turns: 3,
            tools: 2,
            refused: 1,
            outcome: "done",
            personal: false,
          },
        },
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/promptcanary|aliceteamword/);
    });

    const rowsOf = async (userId: string) =>
      (await storedAuditRows(get(), "assistant.turn"))
        .filter((r) => r.actorId === userId)
        .map((r) => r.data);
    const stoppedRow = {
      turns: 0,
      tools: 0,
      refused: 0,
      outcome: "STOPPED",
      personal: false,
    };

    it.each([
      ["its signal aborts", "signal"],
      ["stopSession names its session", "session"],
      ["its deadline passes", "deadline"],
    ] as const)(
      "a turn never iterated ends when %s: the person is free and one STOPPED row is written",
      async (_, how) => {
        const { pool, model, config } = await setup([{ text: "next" }], {
          turnSeconds: how === "deadline" ? 1 : 60,
        });
        const m = await person();
        const stop = new AbortController();
        await pool.turn(m.actor, { prompt: "a", signal: stop.signal });
        if (how === "signal") stop.abort();
        if (how === "session") pool.stopSession(m.actor.sessionId);
        await vi.waitFor(
          async () => expect(await rowsOf(m.id)).toEqual([stoppedRow]),
          { timeout: 30_000 },
        );
        expect(model.requests).toEqual([]);
        // A real turn must not race the short deadline on a slow machine.
        config.turnSeconds = 60;
        expect(
          await lastOf(await pool.turn(m.actor, { prompt: "b", signal })),
        ).toMatchObject({ type: "done" });
      },
    );

    it("an iterated turn writes one row, whatever happens after it ends", async () => {
      const { pool, config } = await setup([{ text: "hi" }], {
        turnSeconds: 1,
      });
      const m = await person();
      const stop = new AbortController();
      // The pool's 1 s deadline is armed here; the real turn then runs under 60 s.
      const events = await pool.turn(m.actor, {
        prompt: "a",
        signal: stop.signal,
      });
      config.turnSeconds = 60;
      expect((await collect(events)).at(-1)).toMatchObject({ type: "done" });
      stop.abort();
      pool.stopSession(m.actor.sessionId);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect((await rowsOf(m.id)).map((d) => d.outcome)).toEqual(["done"]);
    });

    it("a run stopped at the limit is written as LIMIT, and the person is free to be refused next", async () => {
      const { pool } = await setup([
        { tool: "mcp__notes__list_notes", input: { scope: "org" } },
        { text: "never" },
      ]);
      const m = await person();
      const { deps, users } = get();
      await withUser(deps.db, users.admin.id, (trx) =>
        setLimit(trx, users.admin.actor, m.id, 1),
      );
      const limited = { type: "error", code: "LIMIT" };
      expect(
        await lastOf(await pool.turn(m.actor, { prompt: "a", signal })),
      ).toEqual(limited);
      await vi.waitFor(async () =>
        expect((await rowsOf(m.id)).map((d) => d.outcome)).toEqual(["LIMIT"]),
      );
      expect(
        await lastOf(await pool.turn(m.actor, { prompt: "b", signal })),
      ).toEqual(limited);
    });

    /** A runtime whose starts and stops wait until released, recorded in order. Its sandboxes run nothing. */
    const heldRuntime = () => {
      const log: string[] = [];
      const waiting = new Map<string, () => void>();
      const hold = (name: string) =>
        new Promise<void>((resolve) => {
          log.push(`${name} begun`);
          waiting.set(name, () => {
            log.push(`${name} done`);
            resolve();
          });
        });
      let n = 0;
      const runtime: SandboxRuntime = {
        async start() {
          const i = ++n;
          await hold(`start ${i}`);
          return {
            ...inert,
            spawn: () => {
              throw new Error("held sandboxes run nothing");
            },
            stop: () => hold(`stop ${i}`),
          };
        },
      };
      const release = async (name: string) => {
        await vi.waitFor(() => expect([...waiting.keys()]).toContain(name));
        waiting.get(name)?.();
        waiting.delete(name);
      };
      return { runtime, log, release };
    };
    const inOrder = [
      "start 1 begun",
      "start 1 done",
      "stop 1 begun",
      "stop 1 done",
      "start 2 begun",
      "start 2 done",
    ];

    it("a start after stopUser during a slow start waits for that stop", async () => {
      const h = heldRuntime();
      const pool = createPool(
        get().deps,
        testAssistantConfig,
        h.runtime,
        kitMeter(),
      );
      const { alice } = get().users;
      const first = pool.turn(alice.actor, { prompt: "a", signal });
      const stopped = pool.stopUser(alice.id);
      const second = pool.turn(alice.actor, { prompt: "b", signal });
      await h.release("start 1");
      await expect(first).rejects.toBeInstanceOf(SandboxError);
      await h.release("stop 1");
      await stopped;
      await h.release("start 2");
      await second;
      expect(h.log).toEqual(inOrder);
      const all = pool.stopAll();
      await h.release("stop 2");
      await all;
    });

    it("a start still waiting for a stop when the pool shuts down never starts", async () => {
      const h = heldRuntime();
      const pool = createPool(
        get().deps,
        testAssistantConfig,
        h.runtime,
        kitMeter(),
      );
      const { alice } = get().users;
      const first = pool.turn(alice.actor, { prompt: "a", signal });
      void pool.stopUser(alice.id);
      const second = pool.turn(alice.actor, { prompt: "b", signal });
      await h.release("start 1");
      await expect(first).rejects.toBeInstanceOf(SandboxError);
      const all = pool.stopAll();
      const refused = expect(second).rejects.toBeInstanceOf(SandboxError);
      await h.release("stop 1");
      await Promise.all([refused, all]);
      expect(h.log).toEqual(inOrder.slice(0, 4));
    });

    it("a start after an idle sweep waits for the sweep's stop", async () => {
      const h = heldRuntime();
      const pool = createPool(
        get().deps,
        testAssistantConfig,
        h.runtime,
        kitMeter(),
      );
      const { alice } = get().users;
      const stop = new AbortController();
      const first = pool.turn(alice.actor, {
        prompt: "a",
        signal: stop.signal,
      });
      await h.release("start 1");
      await first;
      stop.abort(); // ends the turn, which was never iterated
      get().clock.advance(600_000);
      const swept = pool.sweep();
      const second = pool.turn(alice.actor, { prompt: "b", signal });
      await h.release("stop 1");
      await swept;
      await h.release("start 2");
      await second;
      expect(h.log).toEqual(inOrder);
      const all = pool.stopAll();
      await h.release("stop 2");
      await all;
    });

    it("a second stopUser resolves only when the first one's stop is done", async () => {
      const h = heldRuntime();
      const pool = createPool(
        get().deps,
        testAssistantConfig,
        h.runtime,
        kitMeter(),
      );
      const { alice } = get().users;
      const turn = pool.turn(alice.actor, { prompt: "a", signal });
      await h.release("start 1");
      await turn;
      const first = pool.stopUser(alice.id);
      const second = pool
        .stopUser(alice.id)
        .then(() => h.log.push("second stopUser"));
      await new Promise((resolve) => setTimeout(resolve, 10));
      await h.release("stop 1");
      await Promise.all([first, second]);
      expect(h.log).toEqual([...inOrder.slice(0, 4), "second stopUser"]);
    });

    it("a start that fails frees the person: the next turn tries again", async () => {
      let starts = 0;
      const pool = createPool(
        get().deps,
        testAssistantConfig,
        {
          async start() {
            starts += 1;
            throw new SandboxError("the gateway is down");
          },
        },
        kitMeter(),
      );
      const { alice } = get().users;
      for (const prompt of ["a", "b"])
        await expect(
          pool.turn(alice.actor, { prompt, signal }),
        ).rejects.toBeInstanceOf(SandboxError);
      expect(starts).toBe(2);
    });

    it("sweep leaves a sandbox alone while its turn runs past idleSeconds", async () => {
      const { pool, model, runtime } = await setup([{ hang: true }], {
        idleSeconds: 1,
      });
      const { alice } = get().users;
      const events = collect(
        await pool.turn(alice.actor, { prompt: "a", signal }),
      );
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      get().clock.advance(2_000);
      await pool.sweep();
      expect(runtime.stopped).toEqual([]);
      await pool.stopUser(alice.id);
      expect((await events).at(-1)).toEqual({ type: "error", code: "STOPPED" });
    });

    it("an iterated turn past its deadline is recorded as TIMEOUT, once", async () => {
      await setup([{ hang: true }], { turnSeconds: 1 });
      const m = await person();
      const pool = get().deps.assistant as AssistantPool;
      expect(
        await lastOf(await pool.turn(m.actor, { prompt: "a", signal })),
      ).toEqual({ type: "error", code: "TIMEOUT" });
      expect((await rowsOf(m.id)).map((d) => d.outcome)).toEqual(["TIMEOUT"]);
    });

    it("an abandoned turn frees the person and writes its row", async () => {
      const { pool } = await setup([{ text: "first" }, { text: "second" }]);
      const kit = get();
      const m = await person();
      for await (const _ of await pool.turn(m.actor, { prompt: "a", signal }))
        break;
      expect(
        await lastOf(await pool.turn(m.actor, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      const rows = (await storedAuditRows(kit, "assistant.turn")).filter(
        (r) => r.actorId === m.id,
      );
      expect(rows.map((r) => r.data.outcome)).toEqual(["STOPPED", "done"]);
    });

    it("a turn abandoned at an approval asks the model nothing more", async () => {
      const m = await person(get().teams.t1);
      const { pool, model, runtime } = await setup([
        createT1("abandoned.md"),
        { text: "never" },
      ]);
      for await (const e of await pool.turn(m.actor, { prompt: "a", signal }))
        if (e.type === "approval") break;
      await vi.waitFor(() => expect(runtime.live()).toBe(0), {
        timeout: 10_000,
      });
      expect(model.requests).toHaveLength(1);
      expect(await t1Paths(m)).not.toContain("abandoned.md");
    });

    /** Iterates to the end, calling onApproval at each approval without waiting on it. */
    const drive = async (
      events: AsyncIterable<AssistantEvent>,
      onApproval: (e: Approval) => unknown,
    ) => {
      const seen: AssistantEvent[] = [];
      for await (const e of events) {
        seen.push(e);
        if (e.type === "approval") void onApproval(e);
      }
      return seen;
    };
    const approvalsIn = (events: AssistantEvent[]) =>
      events.filter((e): e is Approval => e.type === "approval");
    const stopped = { type: "error", code: "STOPPED" };

    /** A new member of t1 with personal notes set up and unlocked, and one personal note. */
    const unlocked = async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { dek } = await setupPersonal(kit, m);
      await unlockAs(kit, m, dek);
      const note = (await withUser(kit.deps.db, m.id, (trx) =>
        createNote(
          trx,
          m.actor,
          { scope: "personal", ownerId: m.id },
          { path: "mine.md", title: "mine", body: "personalword" },
          dek,
        ),
      )) as { id: string };
      return { m, dek, note: note.id };
    };
    const readPersonal = (id: string): FakeTurn => ({
      tool: "mcp__notes__read_personal_note",
      input: { id },
    });
    const createT1 = (path: string): FakeTurn => ({
      tool: "mcp__notes__create_note",
      input: {
        scope: "team",
        teamId: get().teams.t1,
        path,
        title: path,
        body: "b",
      },
    });
    const t1Paths = async (user: TestUser) =>
      (
        await withUser(get().deps.db, user.id, (trx) =>
          listNotes(trx, user.actor, { scope: "team", teamId: get().teams.t1 }),
        )
      ).map((n) => n.path);
    const readOk = { type: "tool", name: "read_personal_note", ok: true };
    const personalCfg = { personalNotes: true };

    it("a personal tool marks the sandbox, and a later turn in it is still marked", async () => {
      const { m, note } = await unlocked();
      const { pool } = await setup(
        [
          readPersonal(note),
          { text: "read" },
          createT1("marked-later.md"),
          { text: "ok" },
        ],
        personalCfg,
      );
      const first = await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      expect(first[0]).toEqual(readOk);
      const { conversation } = first.at(-1) as { conversation: string };
      const second = await drive(
        await pool.turn(m.actor, {
          prompt: "b",
          conversation,
          signal,
          personal: true,
        }),
        (e) => pool.answer(m.id, e.id, false),
      );
      expect(approvalsIn(second).map((e) => e.personal)).toEqual([true]);
    });

    it("a marked sandbox is stopped once its key is gone", async () => {
      const { m, note } = await unlocked();
      const { pool, runtime } = await setup(
        [readPersonal(note), { text: "read" }],
        personalCfg,
      );
      const events = await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      const { conversation } = events.at(-1) as { conversation: string };
      get().unlock.drop(callerOf(m));
      await pool.sweep();
      expect(runtime.stopped).toEqual([m.id]);
      await expect(
        pool.turn(m.actor, { prompt: "b", conversation, signal }),
      ).rejects.toBeInstanceOf(GoneError);
    });

    it("a marked run is stopped once its key is gone", async () => {
      const { m, note } = await unlocked();
      const { pool, runtime } = await setup(
        [readPersonal(note), createT1("swept-run.md"), { text: "never" }],
        personalCfg,
      );
      const events = await drive(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
        () => {
          get().unlock.drop(callerOf(m));
          return pool.sweep();
        },
      );
      expect(events.at(-1)).toEqual(stopped);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
      expect(await t1Paths(m)).not.toContain("swept-run.md");
    });

    it("checkKey stops a marked run at once, and leaves an unmarked one", async () => {
      const a = await unlocked();
      const b = await unlocked();
      const { pool, runtime } = await setup(
        [
          { text: "unmarked" },
          readPersonal(a.note),
          createT1("checked-run.md"),
          { text: "never" },
        ],
        personalCfg,
      );
      await collect(
        await pool.turn(b.m.actor, { prompt: "b", signal, personal: true }),
      );
      get().unlock.drop(callerOf(b.m));
      pool.checkKey(b.m.id);
      let answered: boolean | undefined;
      const events = await drive(
        await pool.turn(a.m.actor, { prompt: "a", signal, personal: true }),
        (e) => {
          get().unlock.drop(callerOf(a.m));
          pool.checkKey(a.m.id);
          // Synchronously, so the pool's own sweep timer cannot be what stopped it.
          answered = pool.answer(a.m.id, e.id, true);
        },
      );
      expect(answered).toBe(false);
      expect(events.at(-1)).toEqual(stopped);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([a.m.id]));
      expect(await t1Paths(a.m)).not.toContain("checked-run.md");
    });

    /** Another session of `m`, with no key unless `dek` is given. */
    const secondSession = async (m: TestUser, dek?: Buffer) => {
      const kit = get();
      const headers = await signIn(kit, m.email, m.password);
      const session = await kit.auth.api.getSession({ headers });
      if (session === null) throw new Error("no second session");
      const other = {
        ...m,
        headers,
        actor: { ...m.actor, sessionId: session.session.id },
      };
      if (dek !== undefined) await unlockAs(kit, other, dek);
      return other;
    };

    it("a second session's read does not unmark the first", async () => {
      const { m, dek, note } = await unlocked();
      const kit = get();
      const other = await secondSession(m, dek);
      const { pool, runtime } = await setup(
        [readPersonal(note), { text: "a" }, readPersonal(note), { text: "b" }],
        personalCfg,
      );
      await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      const second = await collect(
        await pool.turn(other.actor, { prompt: "b", signal, personal: true }),
      );
      expect(second[0]).toEqual(readOk);
      kit.unlock.drop(callerOf(m));
      await pool.sweep();
      expect(runtime.started).toEqual([m.id]);
      expect(runtime.stopped).toEqual([m.id]);
    });

    it("a session with no key of its own gets a fresh sandbox, not the marked one", async () => {
      const { m, note } = await unlocked();
      const other = await secondSession(m);
      const { pool, runtime } = await setup(
        [readPersonal(note), { text: "read" }, { text: "fresh" }],
        personalCfg,
      );
      const first = await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      const { conversation } = first.at(-1) as { conversation: string };
      await expect(
        pool.turn(other.actor, { prompt: "b", conversation, signal }),
      ).rejects.toBeInstanceOf(GoneError);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
      expect(
        await lastOf(await pool.turn(other.actor, { prompt: "c", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([m.id, m.id]);
    });

    it("a session with its own key continues the marked sandbox", async () => {
      const { m, dek, note } = await unlocked();
      const other = await secondSession(m, dek);
      const { pool, runtime } = await setup(
        [readPersonal(note), { text: "read" }, { text: "continued" }],
        personalCfg,
      );
      const first = await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      const { conversation } = first.at(-1) as { conversation: string };
      expect(
        await lastOf(
          await pool.turn(other.actor, { prompt: "b", conversation, signal }),
        ),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([m.id]);
      expect(runtime.stopped).toEqual([]);
    });

    it("a keyless session's turn while a marked run waits is refused, and the run goes on", async () => {
      const { m, note } = await unlocked();
      const other = await secondSession(m);
      const { pool, runtime } = await setup(
        [readPersonal(note), createT1("busy-keyless.md"), { text: "ok" }],
        personalCfg,
      );
      let refused: unknown;
      let answered: boolean | undefined;
      const events = await drive(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
        async (e) => {
          refused = await pool.turn(other.actor, { prompt: "b", signal }).then(
            () => "ran",
            (err: unknown) => err,
          );
          answered = pool.answer(m.id, e.id, true);
        },
      );
      expect(refused).toBeInstanceOf(BusyError);
      expect(answered).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(await t1Paths(m)).toContain("busy-keyless.md");
      expect(runtime.stopped).toEqual([]);
    });

    it("a turn after the key is gone stops the marked run instead of waiting behind it", async () => {
      const { m, note } = await unlocked();
      const { pool } = await setup(
        [readPersonal(note), createT1("gone-first.md"), { text: "second" }],
        personalCfg,
      );
      let second: Promise<AsyncIterable<AssistantEvent>> | undefined;
      const events = await drive(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
        () => {
          get().unlock.drop(callerOf(m));
          second = pool.turn(m.actor, { prompt: "b", signal });
          // Handled here so a refusal fails the expectation below, not the run.
          second.catch(() => {});
        },
      );
      expect(events.at(-1)).toEqual(stopped);
      if (second === undefined) throw new Error("no approval was shown");
      expect(await lastOf(await second)).toMatchObject({ type: "done" });
      expect(await t1Paths(m)).not.toContain("gone-first.md");
    });

    it("a turn after the key expired starts a fresh, unmarked sandbox", async () => {
      const { m, note } = await unlocked();
      // Idle far longer than the key, so only the key's expiry can stop it.
      const { pool, runtime } = await setup(
        [
          readPersonal(note),
          { text: "read" },
          createT1("after-expiry.md"),
          { text: "ok" },
        ],
        { ...personalCfg, idleSeconds: 100_000 },
      );
      const first = await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      const { conversation } = first.at(-1) as { conversation: string };
      get().clock.advance(get().deps.config.personalIdleSeconds * 1000 + 1);
      await expect(
        pool.turn(m.actor, { prompt: "b", conversation, signal }),
      ).rejects.toBeInstanceOf(GoneError);
      const events = await drive(
        await pool.turn(m.actor, { prompt: "c", signal, personal: true }),
        (e) => pool.answer(m.id, e.id, false),
      );
      expect(approvalsIn(events).map((e) => e.personal)).toEqual([false]);
      expect(runtime.started).toEqual([m.id, m.id]);
      expect(runtime.stopped).toEqual([m.id]);
    });

    it("an unmarked sandbox outlives a lock", async () => {
      const { m } = await unlocked();
      const { pool, runtime } = await setup(
        [{ text: "1" }, { text: "2" }],
        personalCfg,
      );
      await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      get().unlock.drop(callerOf(m));
      pool.checkKey(m.id);
      await pool.sweep();
      expect(
        await lastOf(await pool.turn(m.actor, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([m.id]);
      expect(runtime.stopped).toEqual([]);
    });

    it("answer settles the waiting approval of that person only", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([createT1("answered.md"), { text: "ok" }]);
      const { bob } = get().users;
      const answers: boolean[] = [];
      await drive(await pool.turn(m.actor, { prompt: "a", signal }), (e) => {
        answers.push(
          pool.answer(bob.id, e.id, true),
          pool.answer(m.id, e.id, true),
          pool.answer(m.id, e.id, true),
        );
      });
      expect(answers).toEqual([false, true, false]);
      expect(await t1Paths(m)).toContain("answered.md");
    });

    it("stopRun ends the run with STOPPED and keeps the sandbox", async () => {
      const { pool, model, runtime } = await setup([
        { hang: true },
        { text: "after" },
      ]);
      const m = await person();
      const events = collect(await pool.turn(m.actor, { prompt: "a", signal }));
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      pool.stopRun(m.id);
      expect((await events).at(-1)).toEqual(stopped);
      expect(
        await lastOf(await pool.turn(m.actor, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([m.id]);
      expect(runtime.stopped).toEqual([]);
    });

    it("stopRun refuses a waiting approval, and the stopped run asks the model nothing more", async () => {
      const m = await person(get().teams.t1);
      const { pool, model, runtime } = await setup([
        createT1("stop-run.md"),
        { text: "never" },
      ]);
      const events = await drive(
        await pool.turn(m.actor, { prompt: "a", signal }),
        () => pool.stopRun(m.id),
      );
      expect(events.at(-1)).toEqual(stopped);
      expect(await t1Paths(m)).not.toContain("stop-run.md");
      // The sandbox stays, so only the run's own stop can end its process.
      await vi.waitFor(() => expect(runtime.live()).toBe(0), {
        timeout: 10_000,
      });
      expect(model.requests).toHaveLength(1);
      expect(runtime.stopped).toEqual([]);
    });

    it("dropUser stops a marked sandbox", async () => {
      const { m, note } = await unlocked();
      const { pool, runtime } = await setup(
        [readPersonal(note), { text: "read" }],
        personalCfg,
      );
      await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      get().deps.keyBus.dropUser(m.id);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
    });

    it("a second session that continues a marked sandbox is stopped when its own key goes", async () => {
      const { m, dek, note } = await unlocked();
      const other = await secondSession(m, dek);
      const { pool, runtime } = await setup(
        [
          readPersonal(note),
          { text: "read" },
          createT1("second-key.md"),
          { text: "never" },
        ],
        personalCfg,
      );
      await collect(
        await pool.turn(m.actor, { prompt: "a", signal, personal: true }),
      );
      let answered: boolean | undefined;
      const events = await drive(
        await pool.turn(other.actor, { prompt: "b", signal, personal: true }),
        (e) => {
          get().unlock.drop(callerOf(other));
          pool.checkKey(m.id);
          answered = pool.answer(m.id, e.id, true);
        },
      );
      expect(answered).toBe(false);
      expect(events.at(-1)).toEqual(stopped);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
      expect(await t1Paths(m)).not.toContain("second-key.md");
    });

    /**
     * Drives a turn of `m` that waits on an approval, runs `change` while it
     * waits, then allows it. Returns whether the allow found the approval.
     */
    const changeWhileWaiting = async (
      pool: AssistantPool,
      m: TestUser,
      change: () => Promise<unknown>,
      personal = false,
    ) => {
      let answered: boolean | undefined;
      const events = await drive(
        await pool.turn(m.actor, { prompt: "a", signal, personal }),
        async (e) => {
          await change();
          answered = pool.answer(m.id, e.id, true);
        },
      );
      return { answered, events };
    };

    it("removing a person from a team ends their run at once", async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { pool, runtime } = await setup([
        createT1("team-removed.md"),
        { text: "never" },
        { text: "fresh" },
      ]);
      const { answered, events } = await changeWhileWaiting(
        pool,
        m,
        async () => {
          const r = await kit.request(
            kit.users.admin,
            "POST",
            "/api/auth/organization/remove-team-member",
            { teamId: kit.teams.t1, userId: m.id },
          );
          expect(r.status).toBe(200);
        },
      );
      expect(answered).toBe(false);
      expect(events.at(-1)).toEqual(stopped);
      expect(await t1Paths(m)).not.toContain("team-removed.md");
      const now = { ...m.actor, teamIds: [] };
      expect(
        await lastOf(await pool.turn(now, { prompt: "b", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([m.id, m.id]);
    });

    it("a team removal whose audit row fails still ends the run", async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { pool } = await setup([
        createT1("audit-failed.md"),
        { text: "never" },
      ]);
      const auth = createAuth({
        ...kit.deps,
        audit: async () => {
          throw new Error("audit: down");
        },
        onAccessChange: (id) => pool.stopRun(id),
      });
      const { answered, events } = await changeWhileWaiting(
        pool,
        m,
        async () => {
          await expect(
            auth.api.removeTeamMember({
              body: { teamId: kit.teams.t1, userId: m.id },
              headers: kit.users.admin.headers,
            }),
          ).rejects.toThrow("audit: down");
        },
      );
      expect(answered).toBe(false);
      expect(events.at(-1)).toEqual(stopped);
      expect(await t1Paths(m)).not.toContain("audit-failed.md");
    });

    it("changing a person's role ends their run at once", async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { pool } = await setup([
        createT1("role-changed.md"),
        { text: "never" },
      ]);
      const { answered, events } = await changeWhileWaiting(
        pool,
        m,
        async () => {
          const r = await kit.request(
            kit.users.admin,
            "POST",
            "/api/auth/organization/update-member-role",
            { memberId: m.memberId, role: "member" },
          );
          expect(r.status).toBe(200);
        },
      );
      expect(answered).toBe(false);
      expect(events.at(-1)).toEqual(stopped);
      expect(await t1Paths(m)).not.toContain("role-changed.md");
    });

    it("adding a person to a team does not end their run", async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { pool } = await setup([createT1("team-added.md"), { text: "ok" }]);
      const { answered, events } = await changeWhileWaiting(
        pool,
        m,
        async () => {
          const r = await kit.request(
            kit.users.admin,
            "POST",
            "/api/auth/organization/add-team-member",
            { teamId: kit.teams.t2, userId: m.id },
          );
          expect(r.status).toBe(200);
        },
      );
      expect(answered).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(await t1Paths(m)).toContain("team-added.md");
    });

    it("a purge stops the person's sandbox", async () => {
      const kit = get();
      const m = await person();
      const { pool, runtime } = await setup([{ text: "hi" }]);
      await removeMember(kit.deps, kit.users.admin, m.id);
      // The removal stopped no sandbox: the turn starts one after it.
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      expect(runtime.stopped).toEqual([]);
      const r = await kit.request(
        kit.users.admin,
        "DELETE",
        `/api/admin/users/${m.id}/personal`,
      );
      expect(r.status).toBe(204);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
    });

    it("a key rotation stops the person's sandbox", async () => {
      const kit = get();
      const { m, dek } = await unlocked();
      const { pool, runtime } = await setup([{ text: "hi" }]);
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      const newDek = randomBytes(32);
      const r = await kit.request(m, "POST", "/api/personal/rotate", {
        ...(await personalSetupBody(newDek)),
        dek: dek.toString("base64"),
        newDek: newDek.toString("base64"),
      });
      expect(r.status).toBe(204);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
    });

    it("locking the personal space ends a marked run at once", async () => {
      const kit = get();
      const { m, note } = await unlocked();
      const { pool } = await setup(
        [readPersonal(note), createT1("locked-run.md"), { text: "never" }],
        personalCfg,
      );
      const { answered, events } = await changeWhileWaiting(
        pool,
        m,
        async () => {
          const r = await kit.request(m, "POST", "/api/personal/lock");
          expect(r.status).toBe(204);
        },
        true,
      );
      expect(answered).toBe(false);
      expect(events.at(-1)).toEqual(stopped);
      expect(await t1Paths(m)).not.toContain("locked-run.md");
    });

    it("locking the personal space leaves an unmarked run", async () => {
      const kit = get();
      const { m } = await unlocked();
      const { pool } = await setup(
        [createT1("unmarked-lock.md"), { text: "ok" }],
        personalCfg,
      );
      const { answered, events } = await changeWhileWaiting(
        pool,
        m,
        async () => {
          const r = await kit.request(m, "POST", "/api/personal/lock");
          expect(r.status).toBe(204);
        },
        true,
      );
      expect(answered).toBe(true);
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(await t1Paths(m)).toContain("unmarked-lock.md");
    });

    it("the turn's audit row says whether the sandbox was marked", async () => {
      const { m, note } = await unlocked();
      const { pool } = await setup(
        [
          { text: "plain" },
          readPersonal(note),
          { text: "read" },
          { text: "later" },
        ],
        personalCfg,
      );
      for (const prompt of ["a", "b", "c"])
        await collect(
          await pool.turn(m.actor, { prompt, signal, personal: true }),
        );
      expect((await rowsOf(m.id)).map((d) => d.personal)).toEqual([
        false,
        true,
        true,
      ]);
    });

    /** A pool on a fresh model whose assistant.turn rows wait for `release`; `held` resolves when one waits. */
    const heldAudit = async (
      turns: FakeTurn[],
      cfg: Partial<AssistantConfig> = {},
    ) => {
      const { deps } = get();
      let release = () => {};
      let entered = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const held = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const audit: typeof deps.audit = async (row) => {
        if (row.type === "assistant.turn") {
          entered();
          await gate;
        }
        return deps.audit(row);
      };
      const model = await startFakeModel(turns);
      const meter = await testMeter(deps, model);
      const pool = createPool(
        { ...deps, audit },
        { ...testAssistantConfig, meterUrl: meter.url, ...cfg },
        localSandbox(model),
        meter,
      );
      onTestFinished(async () => {
        release();
        await pool.stopAll();
        await meter.close();
        await model.close();
      });
      return { pool, held, release };
    };

    it("start refuses in the order the pool checks", async () => {
      const { pool, held, release } = await heldAudit(
        [{ text: "held" }, { hang: true }],
        { maxSandboxes: 1 },
      );
      const m = await person();
      const other = await person();
      const go = (who: TestUser, chat?: string) => () =>
        pool.start(who.actor, { prompt: "p", chat, personal: false });
      // Stopped before its sandbox is used, so no process reads the prompt.
      const full = pool.start(m.actor, {
        prompt: "x".repeat(MAX_CHAT_BYTES),
        personal: false,
      }).chat;
      pool.stopRun(m.id);
      const running = await vi.waitFor(
        () => pool.start(m.actor, { prompt: "held", personal: false }).chat,
      );
      await held;
      expect(go(m, running)).toThrow(BusyError);
      expect(go(m, full)).toThrow(ChatFullError);
      expect(go(m, randomUUID())).toThrow(GoneError);
      release();
      await vi.waitFor(() =>
        expect(pool.list(m.actor, true).map((c) => c.running)).toEqual([
          false,
          false,
        ]),
      );
      pool.start(m.actor, { prompt: "hang", personal: false });
      expect(go(m, randomUUID())).toThrow(BusyError);
      expect(go(m, full)).toThrow(BusyError);
      expect(go(other, randomUUID())).toThrow(GoneError);
      expect(go(other)).toThrow(FullError);
      await pool.stopAll();
      expect(go(m, randomUUID())).toThrow(SandboxError);
      expect(go(other)).toThrow(SandboxError);
    });

    it("a turn in a chat that has not finished is busy", async () => {
      const { pool, held, release } = await heldAudit([
        { text: "1" },
        { text: "2" },
      ]);
      const m = await person();
      const { chat } = pool.start(m.actor, { prompt: "a", personal: false });
      await held;
      expect(() =>
        pool.start(m.actor, { prompt: "b", chat, personal: false }),
      ).toThrow(BusyError);
      expect(() =>
        pool.start(m.actor, { prompt: "c", personal: false }),
      ).not.toThrow();
      release();
    });

    /** A sandbox log the test feeds. It ends only when told, or when its signal aborts. */
    const feed = () => {
      const items: ({ line: string } | { lost: true })[] = [];
      let wake = () => {};
      let ended = false;
      let failure: Error | undefined;
      return {
        /** As OpenShell's log does when it is stopped with no watch open. */
        loseAtStop: false,
        push(line: string) {
          items.push({ line });
          wake();
        },
        end() {
          ended = true;
          wake();
        },
        /** As OpenShell's log does when the gateway restarted: lines lost, and it goes on. */
        gap() {
          items.push({ lost: true });
          wake();
        },
        /** As OpenShell's log does when the sandbox is gone: lines lost, then the end. */
        lose() {
          this.gap();
          this.end();
        },
        fail(e: Error) {
          failure = e;
          this.end();
        },
        async *log(signal: AbortSignal) {
          const aborted = new Promise<void>((r) =>
            signal.addEventListener("abort", () => r(), { once: true }),
          );
          for (;;) {
            for (let i = items.shift(); i; i = items.shift()) yield i;
            if (failure) throw failure;
            if (signal.aborted && this.loseAtStop)
              yield { lost: true as const };
            if (ended || signal.aborted) return;
            await Promise.race([new Promise<void>((r) => (wake = r)), aborted]);
          }
        },
      };
    };

    /** The current local runtime, with each person's log from `feeds`. `events` records each stop. */
    const fed = async (
      turns: FakeTurn[],
      cfg: Partial<AssistantConfig> = {},
    ) => {
      const s = await setup(turns, cfg);
      const feeds = new Map<string, ReturnType<typeof feed>>();
      const events: string[] = [];
      const kit = get();
      const pool = createPool(
        {
          ...kit.deps,
          audit: async (e) => {
            await kit.deps.audit(e);
            events.push(e.type);
          },
        },
        s.config,
        {
          async start(userId, signal) {
            const sb = await s.runtime.start(userId, signal);
            const f = feed();
            feeds.set(userId, f);
            return {
              ...sb,
              log: (signal) => f.log(signal),
              stop: () => {
                events.push("stop");
                return sb.stop();
              },
            };
          },
        },
        s.meter,
      );
      onTestFinished(() => {
        for (const f of feeds.values()) f.end();
        return pool.stopAll();
      });
      const feedOf = (userId: string) => {
        const f = feeds.get(userId);
        if (f === undefined) throw new Error("no sandbox started");
        return f;
      };
      return { ...s, pool, feedOf, events };
    };

    const netRows = async (userId: string) =>
      (await storedAuditRows(get(), "assistant.network"))
        .filter((r) => r.actorId === userId)
        .map((r) => r.data);

    const lineTo = (host: string) =>
      `NET:OPEN [INFO] ALLOWED /bin/claude(1) -> ${host}:443 [p]`;
    const recordOf = (...hosts: string[]) => ({
      requests: hosts.map((host) => ({
        host,
        port: 443,
        allowed: 1,
        denied: 0,
      })),
      more: false,
      lost: false,
      unparsed: 0,
    });

    /** Waits for `ok` on the event loop alone, so faked timers do not move. */
    const soon = async (ok: () => boolean) => {
      for (let i = 0; i < 10_000 && !ok(); i++)
        await new Promise((r) => setImmediate(r));
      return ok();
    };

    it("a turn's end writes what the log showed by then, and a second turn with nothing new writes no row", async () => {
      const { pool, feedOf } = await fed([{ text: "1" }, { text: "2" }]);
      const m = await person();
      const first = await pool.turn(m.actor, { prompt: "a", signal });
      feedOf(m.id).push(lineTo("a.example"));
      await collect(first);
      expect(await netRows(m.id)).toEqual([recordOf("a.example")]);
      await collect(await pool.turn(m.actor, { prompt: "b", signal }));
      expect(await netRows(m.id)).toEqual([recordOf("a.example")]);
    });

    it("a line that arrives after a turn's end is in the next row, and in no row twice", async () => {
      const { pool, feedOf } = await fed([
        { text: "1" },
        { text: "2" },
        { text: "3" },
      ]);
      const m = await person();
      const n = await person();
      for (const who of [m, n]) {
        const it = await pool.turn(who.actor, { prompt: "a", signal });
        feedOf(who.id).push(lineTo("a.example"));
        await collect(it);
        feedOf(who.id).push(lineTo("b.example"));
      }
      await collect(await pool.turn(m.actor, { prompt: "b", signal }));
      expect(await netRows(m.id)).toEqual([
        recordOf("a.example"),
        recordOf("b.example"),
      ]);
      // With no second turn, the stop's row holds it.
      feedOf(n.id).end();
      await pool.stopUser(n.id);
      expect(await netRows(n.id)).toEqual([
        recordOf("a.example"),
        recordOf("b.example"),
      ]);
    });

    it("a stop waits for the log, then writes the last row and stops the sandbox", async () => {
      const { pool, feedOf, events } = await fed([{ text: "1" }]);
      const m = await person();
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      events.length = 0;
      const stopped = pool.stopUser(m.id);
      await new Promise((r) => setImmediate(r));
      feedOf(m.id).push(lineTo("late.example"));
      feedOf(m.id).end();
      await stopped;
      expect(await netRows(m.id)).toEqual([recordOf("late.example")]);
      expect(events).toEqual(["assistant.network", "stop"]);
    });

    it("after a stopped start, the next sandbox's log is read to its stop", async () => {
      const { pool, feedOf, runtime } = await fed([{ text: "1" }]);
      const m = await person();
      const { start } = runtime;
      let waits = false;
      runtime.start = (_, stop) =>
        new Promise((_resolve, reject) => {
          runtime.start = start;
          waits = true;
          stop?.addEventListener("abort", () =>
            reject(new SandboxError("stopped")),
          );
        });
      const first = pool.turn(m.actor, { prompt: "a", signal });
      expect(await soon(() => waits)).toBe(true);
      pool.stopRun(m.id);
      await expect(first).rejects.toBeInstanceOf(SandboxError);
      await collect(await pool.turn(m.actor, { prompt: "b", signal }));
      const stopped = pool.stopUser(m.id);
      await new Promise((r) => setImmediate(r));
      feedOf(m.id).push(lineTo("late.example"));
      feedOf(m.id).end();
      await stopped;
      expect(await netRows(m.id)).toEqual([recordOf("late.example")]);
    });

    it("stopping a live sandbox during a turn ends the run at once and deletes the sandbox five seconds later", async () => {
      const { pool, model, runtime } = await fed([
        { text: "1" },
        { hang: true },
      ]);
      const m = await person();
      const { chat } = pool.start(m.actor, { prompt: "a", personal: false });
      await vi.waitFor(
        () => expect(pool.list(m.actor, true)[0]?.running).toBe(false),
        { timeout: 60_000 },
      );
      expect(pool.list(m.actor, true).map((c) => c.id)).toEqual([chat]);
      // Long since the last turn ended, so only the running turn holds the stop for five seconds.
      get().clock.advance(6_000);
      const before = model.requests.length;
      const events = collect(await pool.turn(m.actor, { prompt: "b", signal }));
      await vi.waitFor(
        () => expect(model.requests.length).toBeGreaterThan(before),
        {
          timeout: 60_000,
        },
      );
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        void pool.stopUser(m.id);
        expect(pool.list(m.actor, true)).toEqual([]);
        expect((await events).at(-1)).toEqual({
          type: "error",
          code: "STOPPED",
        });
        await vi.advanceTimersByTimeAsync(4_999);
        expect(await soon(() => runtime.stopped.length > 0)).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await soon(() => runtime.stopped.length > 0)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("an idle sandbox waits only for what is left of five seconds since its last turn", async () => {
      const { pool, runtime } = await fed(
        [
          { text: "1" },
          { text: "2" },
          { text: "3" },
          { text: "4" },
          { text: "5" },
        ],
        { maxSandboxes: 2 },
      );
      const { clock } = get();
      const [m, n, o] = [await person(), await person(), await person()];
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      clock.advance(2_000);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        void pool.stopUser(m.id);
        await vi.advanceTimersByTimeAsync(2_999);
        expect(await soon(() => runtime.stopped.includes(m.id))).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await soon(() => runtime.stopped.includes(m.id))).toBe(true);
      } finally {
        vi.useRealTimers();
      }
      await collect(await pool.turn(n.actor, { prompt: "b", signal }));
      clock.advance(6_000);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        void pool.stopUser(n.id);
        expect(await soon(() => runtime.stopped.includes(n.id))).toBe(true);
      } finally {
        vi.useRealTimers();
      }
      // A full pool: the idlest sandbox ended its turn 6,000 ms ago.
      await collect(await pool.turn(n.actor, { prompt: "c", signal }));
      await collect(await pool.turn(m.actor, { prompt: "d", signal }));
      clock.advance(6_000);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      let started: Promise<AsyncIterable<AssistantEvent>> | undefined;
      try {
        started = pool.turn(o.actor, { prompt: "e", signal });
        expect(await soon(() => runtime.started.at(-1) === o.id)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
      expect(await lastOf(await started)).toMatchObject({ type: "done" });
    });

    it("a log that ends early marks every later row lost, and says so once", async () => {
      const { pool, feedOf } = await fed([
        { text: "1" },
        { text: "2" },
        { text: "3" },
        { text: "4" },
      ]);
      const kit = get();
      const from = kit.log.lines.length;
      const m = await person();
      const n = await person();
      const first = await pool.turn(m.actor, { prompt: "a", signal });
      feedOf(m.id).push(lineTo("a.example"));
      feedOf(m.id).lose();
      await collect(first);
      for (const prompt of ["b", "c"])
        await collect(await pool.turn(m.actor, { prompt, signal }));
      const dark = { ...recordOf(), lost: true };
      expect(await netRows(m.id)).toEqual([
        { ...recordOf("a.example"), lost: true },
        dark,
        dark,
      ]);
      const failed = await pool.turn(n.actor, { prompt: "d", signal });
      feedOf(n.id).fail(new TypeError("gateway text"));
      await collect(failed);
      expect(await netRows(n.id)).toEqual([dark]);
      expect(
        kit.log.lines.slice(from).filter((l) => l.includes("network log")),
      ).toEqual([
        "assistant: network log ended",
        "assistant: network log ended: TypeError",
      ]);
    });

    it("a record that lost lines goes on", async () => {
      const { pool, feedOf } = await fed([
        { text: "1" },
        { text: "2" },
        { text: "3" },
      ]);
      const from = get().log.lines.length;
      const m = await person();
      const first = await pool.turn(m.actor, { prompt: "a", signal });
      feedOf(m.id).gap();
      feedOf(m.id).push(lineTo("a.example"));
      await collect(first);
      const second = await pool.turn(m.actor, { prompt: "b", signal });
      feedOf(m.id).push(lineTo("b.example"));
      await collect(second);
      // Nothing new: no row, and so no `lost` that stays.
      await collect(await pool.turn(m.actor, { prompt: "c", signal }));
      expect(await netRows(m.id)).toEqual([
        { ...recordOf("a.example"), lost: true },
        recordOf("b.example"),
      ]);
      expect(
        get()
          .log.lines.slice(from)
          .filter((l) => l.includes("network log")),
      ).toEqual([]);
    });

    it("a log that says at the stop that lines were lost has that in the last row", async () => {
      const { pool, feedOf } = await fed([{ text: "1" }]);
      const m = await person();
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      get().clock.advance(6_000);
      feedOf(m.id).loseAtStop = true;
      await pool.stopUser(m.id);
      expect(await netRows(m.id)).toEqual([{ ...recordOf(), lost: true }]);
    });

    it("the local sandbox writes no network row, and its stop does not wait", async () => {
      const { pool, runtime } = await setup([{ text: "1" }]);
      const m = await person();
      await collect(await pool.turn(m.actor, { prompt: "a", signal }));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        void pool.stopUser(m.id);
        expect(await soon(() => runtime.stopped.includes(m.id))).toBe(true);
      } finally {
        vi.useRealTimers();
      }
      expect(await netRows(m.id)).toEqual([]);
    });

    /**
     * A person with one answered question in a chat, and then a gateway that is
     * away: a command in the sandbox fails, and `ready` waits, until `back`.
     */
    const awayAfterOne = async (
      turns: FakeTurn[],
      cfg: Partial<AssistantConfig> = {},
      m?: TestUser,
    ) => {
      const s = await setup(turns, cfg);
      const who = m ?? (await person());
      let away: PromiseWithResolvers<void> | undefined;
      let waits = 0;
      const pool = createPool(
        get().deps,
        s.config,
        {
          async start(userId, signal) {
            const sb = await s.runtime.start(userId, signal);
            return {
              ...sb,
              async ready(signal) {
                if (away === undefined) return;
                waits += 1;
                const aborted = new Promise<void>((resolve) =>
                  signal.addEventListener("abort", () => resolve()),
                );
                await Promise.race([away.promise, aborted]);
              },
              place: async (...args) => {
                if (away) throw new SandboxError("away");
                return sb.place(...args);
              },
              spawn: (...args) =>
                away
                  ? {
                      stdin: new PassThrough(),
                      stdout: Readable.from([]),
                      exit: Promise.resolve(1),
                      kill: () => {},
                    }
                  : sb.spawn(...args),
            };
          },
        },
        s.meter,
      );
      get().deps.assistant = pool;
      onTestFinished(() => pool.stopAll());
      const personal = cfg.personalNotes ?? false;
      const ask = (prompt: string, chat?: string) =>
        pool.start(who.actor, { prompt, chat, personal }).chat;
      /** The chat's events from its start to the end of its last turn. */
      const read = async (chat: string) =>
        (
          await collect(pool.follow(who.actor, chat, 0, signal, true).entries)
        ).map((e) => e.event);
      const chat = ask("firstquestion");
      expect((await read(chat)).at(-1)?.type).toBe("done");
      away = Promise.withResolvers();
      return {
        ...s,
        pool,
        m: who,
        chat,
        ask,
        read,
        /** Resolves once a turn waits. */
        waiting: async () => expect(await soon(() => waits > 0)).toBe(true),
        back: () => {
          away?.resolve();
          away = undefined;
        },
        gone: () => away?.reject(new SandboxError("gone")),
      };
    };
    const SANDBOX = { type: "error", code: "SANDBOX" };

    it.each([
      ["with a skill", 2],
      ["with no skill", 0],
    ])(
      "a gateway that comes back keeps the conversation, %s",
      async (_, placed) => {
        const { deps, users } = get();
        const { owner } = users;
        if (placed > 0) {
          const name = "probe-away";
          await withUser(deps.db, owner.id, async (trx) => {
            const { version } = await submitSkill(trx, owner.actor, {
              name,
              description: "Use it when asked.",
              body: "b",
              personal: false,
              audience: "everyone",
            });
            await approveSkill(trx, owner.actor, [], name, version);
          });
          onTestFinished(() =>
            withUser(deps.db, owner.id, async (trx) => {
              await withdrawSkill(trx, owner.actor, [], name);
            }),
          );
        }
        const s = await awayAfterOne([{ text: "1" }, { text: "2" }]);
        expect(s.ask("b", s.chat)).toBe(s.chat);
        await s.waiting();
        // One that opens the page now is shown the question, then the answer.
        const events = s.read(s.chat);
        s.back();
        expect((await events).map((e) => e.type)).toEqual([
          "prompt",
          "text",
          "done",
          "prompt",
          "text",
          "done",
        ]);
        expect(s.pool.list(s.m.actor, true)).toMatchObject([
          { id: s.chat, running: false },
        ]);
        expect(s.runtime.placed).toHaveLength(placed);
        expect(s.runtime.started).toEqual([s.m.id]);
        expect(s.runtime.stopped).toEqual([]);
        expect(JSON.stringify(s.model.requests[1])).toContain("firstquestion");
      },
    );

    it("a sandbox that is gone still ends the turn as SANDBOX and drops the person", async () => {
      const s = await awayAfterOne([{ text: "1" }, { text: "2" }]);
      s.ask("b", s.chat);
      await s.waiting();
      const events = s.read(s.chat);
      s.gone();
      expect((await events).at(-1)).toEqual(SANDBOX);
      expect(s.pool.list(s.m.actor, true)).toEqual([]);
      await vi.waitFor(() => expect(s.runtime.stopped).toEqual([s.m.id]));
      await vi.waitFor(async () =>
        expect((await rowsOf(s.m.id)).map((d) => d.outcome)).toEqual([
          "done",
          "SANDBOX",
        ]),
      );
      s.back();
      const next = s.ask("c");
      expect((await s.read(next)).at(-1)?.type).toBe("done");
      expect(s.runtime.started).toEqual([s.m.id, s.m.id]);
    });

    it("a stop while waiting for the gateway ends as STOPPED, and keeps the sandbox", async () => {
      const s = await awayAfterOne([{ text: "1" }, { text: "2" }]);
      s.ask("b", s.chat);
      await s.waiting();
      const events = s.read(s.chat);
      s.pool.stopRun(s.m.id);
      expect((await events).at(-1)).toEqual(stopped);
      expect(s.runtime.stopped).toEqual([]);
      s.back();
      s.ask("c", s.chat);
      expect((await s.read(s.chat)).at(-1)?.type).toBe("done");
      expect(s.runtime.started).toEqual([s.m.id]);
    });

    it("the idle clock, the turn's own time and a changed skill leave a turn that waits for the gateway", async () => {
      const s = await awayAfterOne([{ text: "1" }, { text: "2" }]);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        s.ask("b", s.chat);
        await s.waiting();
        vi.advanceTimersByTime(s.config.turnSeconds * 1000);
      } finally {
        vi.useRealTimers();
      }
      get().clock.advance(s.config.idleSeconds * 1000);
      await s.pool.sweep();
      s.pool.skillChanged("any");
      expect(s.runtime.stopped).toEqual([]);
      const events = s.read(s.chat);
      s.back();
      expect((await events).at(-1)?.type).toBe("done");
      expect((await rowsOf(s.m.id)).map((d) => d.outcome)).toEqual([
        "done",
        "done",
      ]);
    });

    it("locking the personal space while a marked turn waits for the gateway ends it and stops the sandbox", async () => {
      const { m, note } = await unlocked();
      const s = await awayAfterOne(
        [readPersonal(note), { text: "read" }],
        personalCfg,
        m,
      );
      s.ask("b", s.chat);
      await s.waiting();
      const events = s.read(s.chat);
      const r = await get().request(m, "POST", "/api/personal/lock");
      expect(r.status).toBe(204);
      // The follower is let go with no word of the chat's text.
      expect((await events).at(-1)).toEqual({ type: "prompt", text: "b" });
      expect(s.pool.list(m.actor, true)).toEqual([]);
      await vi.waitFor(() => expect(s.runtime.stopped).toEqual([m.id]));
      await vi.waitFor(async () =>
        expect((await rowsOf(m.id)).map((d) => d.outcome)).toEqual([
          "done",
          "STOPPED",
        ]),
      );
    });
  },
  {
    config: { assistant: testAssistantConfig },
    assistantRuntime: runtime,
    assistantUpstream: kitModel.url,
  },
);

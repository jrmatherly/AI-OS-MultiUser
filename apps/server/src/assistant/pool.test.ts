import { randomUUID } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { type AssistantConfig, createNote, withUser } from "@aios/core";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { removeMember } from "../auth/membership.js";
import { collect, localSandbox } from "../testing/assistant.js";
import {
  forEachServerEngine,
  newMember,
  storedAuditRows,
  type TestUser,
} from "../testing/kit.js";
import { type FakeTurn, startFakeModel } from "../testing/model.js";
import {
  type AssistantPool,
  BusyError,
  createPool,
  FullError,
  GoneError,
} from "./pool.js";
import { SandboxError, type SandboxRuntime } from "./sandbox.js";

// Every test runs the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const testAssistantConfig: AssistantConfig = {
  gatewayUrl: "http://127.0.0.1:1",
  provider: "model",
  image: "sandbox:1",
  model: "claude-test",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 60,
  personalNotes: false,
  approvalSeconds: 300,
};

// Each test brings its own fake model, so the kit's pool starts sandboxes on the current test's runtime.
let current: ReturnType<typeof localSandbox> | undefined;
const runtime: SandboxRuntime = {
  start: (userId) => {
    if (current === undefined) throw new Error("no runtime for this test");
    return current.start(userId);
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
      const rt = localSandbox(model);
      current = rt;
      // The pool reads `config` at each turn, so a test may change it between turns.
      const config = { ...testAssistantConfig, ...cfg };
      const pool = createPool(get().deps, config, rt);
      get().deps.assistant = pool;
      onTestFinished(async () => {
        await pool.stopAll();
        await model.close();
      });
      return { model, runtime: rt, pool, config };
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

    it("the kit builds a pool from its assistant config and runtime", async () => {
      const { runtime } = await setup([{ text: "hi" }]);
      const { alice } = get().users;
      if (kitPool === undefined) throw new Error("the kit built no pool");
      expect(
        await lastOf(await kitPool.turn(alice.actor, { prompt: "a", signal })),
      ).toMatchObject({ type: "done" });
      expect(runtime.started).toEqual([alice.id]);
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
      const { runtime } = await setup([{ text: "1" }, { text: "2" }]);
      let dead = false;
      const pool = createPool(get().deps, testAssistantConfig, {
        async start(userId) {
          const s = await runtime.start(userId);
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
      });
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
          data: { turns: 3, tools: 2, refused: 1, outcome: "done" },
        },
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/promptcanary|aliceteamword/);
    });

    const rowsOf = async (userId: string) =>
      (await storedAuditRows(get(), "assistant.turn"))
        .filter((r) => r.actorId === userId)
        .map((r) => r.data);
    const stoppedRow = { turns: 0, tools: 0, refused: 0, outcome: "STOPPED" };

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
      const pool = createPool(get().deps, testAssistantConfig, h.runtime);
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

    it("a start after an idle sweep waits for the sweep's stop", async () => {
      const h = heldRuntime();
      const pool = createPool(get().deps, testAssistantConfig, h.runtime);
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
      const pool = createPool(get().deps, testAssistantConfig, h.runtime);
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
      const pool = createPool(get().deps, testAssistantConfig, {
        async start() {
          starts += 1;
          throw new SandboxError("the gateway is down");
        },
      });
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
  },
  { config: { assistant: testAssistantConfig }, assistantRuntime: runtime },
);

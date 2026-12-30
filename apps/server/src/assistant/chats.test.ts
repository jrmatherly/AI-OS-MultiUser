import { randomUUID } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import {
  type AssistantConfig,
  createNote,
  type Target,
  withUser,
} from "@aios/core";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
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
  setupPersonal,
  signIn,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../testing/kit.js";
import { type FakeTurn, startFakeModel } from "../testing/model.js";
import {
  ChatFullError,
  createChats,
  type Entry,
  MAX_CHAT_BYTES,
  MAX_CHATS,
} from "./chats.js";
import {
  type AssistantPool,
  BusyError,
  createPool,
  FullError,
  GoneError,
} from "./pool.js";
import { type Sandbox, SandboxError, type SandboxRuntime } from "./sandbox.js";

// Every test that runs a turn runs the real `claude` binary.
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

// The kit's own pool starts sandboxes on the current test's runtime.
let current: SandboxRuntime | undefined;
const runtime: SandboxRuntime = {
  start: (userId, signal) => {
    if (current === undefined) throw new Error("no runtime for this test");
    return current.start(userId, signal);
  },
};

const never = new AbortController().signal;
const types = (entries: Entry[]) => entries.map((e) => e.event.type);

/** A sandbox that runs nothing: a test that uses it stops each run before its events. */
const idle: Sandbox = {
  ...inert,
  spawn: () => {
    throw new Error("this sandbox runs nothing");
  },
  stop: async () => {},
};

it("a follower that is never read leaves its chat when its signal aborts", () => {
  const chats = createChats(() => 0);
  const chat = chats.open(undefined, "q");
  const stop = new AbortController();
  chats.follow(chat, "s", 0, stop.signal, () => true);
  expect(chat.followers.size).toBe(1);
  stop.abort();
  expect(chat.followers.size).toBe(0);
});

forEachServerEngine(
  "the assistant's conversations",
  (get) => {
    let t1Note: string;

    beforeAll(async () => {
      const { deps, users, teams } = get();
      t1Note = (
        await withUser(deps.db, users.alice.id, (trx) =>
          createNote(
            trx,
            users.alice.actor,
            { scope: "team", teamId: teams.t1 },
            { path: "chatread.md", title: "chatread", body: "chatreadword" },
          ),
        )
      ).id;
    });

    /** A fresh model, and a pool on `wrap` of its runtime as `deps.assistant`. */
    const setup = async (
      turns: FakeTurn[],
      cfg: Partial<AssistantConfig> = {},
      wrap: (rt: SandboxRuntime) => SandboxRuntime = (rt) => rt,
    ) => {
      const model = await startFakeModel(turns);
      const meter = await testMeter(get().deps, model);
      const local = localSandbox(model);
      const rt = wrap(local);
      current = rt;
      const config = { ...testAssistantConfig, meterUrl: meter.url, ...cfg };
      const pool = createPool(get().deps, config, rt, meter);
      get().deps.assistant = pool;
      onTestFinished(async () => {
        await pool.stopAll();
        await meter.close();
        await model.close();
      });
      return { model, meter, runtime: local, pool, config };
    };

    /** A pool on `rt` alone, with no model. */
    const bare = (rt: SandboxRuntime) => {
      const { meter } = get().deps;
      if (meter === undefined) throw new Error("the kit built no meter");
      const pool = createPool(get().deps, testAssistantConfig, rt, meter);
      get().deps.assistant = pool;
      onTestFinished(() => pool.stopAll());
      return pool;
    };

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

    /** A new member of t1 with personal notes set up and unlocked, and one personal note. */
    const unlocked = async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { dek } = await setupPersonal(kit, m);
      await unlockAs(kit, m, dek);
      const target: Target = { scope: "personal", ownerId: m.id };
      const note = await withUser(kit.deps.db, m.id, (trx) =>
        createNote(
          trx,
          m.actor,
          target,
          { path: "mine.md", title: "mine", body: "personalword" },
          dek,
        ),
      );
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
    const personalCfg = { personalNotes: true };

    const start = (
      pool: AssistantPool,
      m: Pick<TestUser, "actor">,
      prompt: string,
      chat?: string,
      personal = false,
    ) => pool.start(m.actor, { prompt, chat, personal }).chat;

    /** Every entry of the chat from `after`, to the end of its turn. */
    const entriesOf = (
      pool: AssistantPool,
      m: Pick<TestUser, "actor">,
      chat: string,
      after = 0,
      signal = never,
    ) => collect(pool.follow(m.actor, chat, after, signal, true).entries);

    /** The first entry of that type, read by a follower that then leaves. */
    const until = async (
      pool: AssistantPool,
      m: Pick<TestUser, "actor">,
      chat: string,
      type: Entry["event"]["type"],
    ) => {
      for await (const e of pool.follow(m.actor, chat, 0, never, true).entries)
        if (e.event.type === type) return e;
      throw new Error(`the chat ended with no ${type}`);
    };

    /** Starts a turn once the person is free and stops it before its sandbox is used. */
    const quick = async (
      pool: AssistantPool,
      m: TestUser,
      prompt: string,
      chat?: string,
    ) => {
      const id = await vi.waitFor(() => start(pool, m, prompt, chat));
      pool.stopRun(m.id);
      return id;
    };

    const rowsOf = async (userId: string) =>
      (await storedAuditRows(get(), "assistant.turn"))
        .filter((r) => r.actorId === userId)
        .map((r) => r.data);

    const sleep = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));

    it("a follower that leaves does not end the run", async () => {
      const { pool } = await setup([{ text: "answer" }]);
      const m = await person();
      const chat = start(pool, m, "q");
      const stop = new AbortController();
      const left = entriesOf(pool, m, chat, 0, stop.signal);
      stop.abort();
      await left;
      expect(types(await entriesOf(pool, m, chat))).toEqual([
        "prompt",
        "text",
        "done",
      ]);
    });

    it("a second follower gets the same entries, and one that starts late gets them all", async () => {
      const { pool } = await setup([{ text: "answer" }]);
      const m = await person();
      const chat = start(pool, m, "q");
      const [a, b] = await Promise.all([
        entriesOf(pool, m, chat),
        entriesOf(pool, m, chat),
      ]);
      expect(types(a)).toEqual(["prompt", "text", "done"]);
      expect(b).toEqual(a);
      expect(await entriesOf(pool, m, chat)).toEqual(a);
    });

    it("following from a sequence number yields only later entries, and head is the last one held", async () => {
      const { pool } = await setup([{ text: "answer" }]);
      const m = await person();
      const chat = start(pool, m, "q");
      const all = await entriesOf(pool, m, chat);
      const [prompt] = all;
      if (prompt === undefined) throw new Error("no prompt");
      const later = pool.follow(m.actor, chat, prompt.seq, never, true);
      expect(later.head).toBe(all.at(-1)?.seq);
      const entries = await collect(later.entries);
      expect(entries[0]?.event.type).toBe("text");
      expect(entries).toEqual(all.slice(1));
    });

    it("a waiting follower ends on its own signal", async () => {
      const { pool, model } = await setup([{ hang: true }]);
      const m = await person();
      const chat = start(pool, m, "q");
      const stop = new AbortController();
      const got = entriesOf(pool, m, chat, 0, stop.signal);
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      stop.abort();
      expect(types(await got)).toEqual(["prompt"]);
      expect(pool.list(m.actor, true)[0]?.running).toBe(true);
    });

    it("an entry carries the time it was appended", async () => {
      const { pool } = await setup([{ text: "answer" }]);
      const { clock } = get();
      const m = await person();
      const t0 = clock.now();
      const chat = start(pool, m, "q");
      clock.advance(5_000);
      const all = await entriesOf(pool, m, chat);
      expect(all.map((e) => e.at)).toEqual([t0, t0 + 5_000, t0 + 5_000]);
    });

    it("a second turn in the chat resumes the conversation", async () => {
      const { pool, model } = await setup([
        { text: "first answer" },
        { text: "second answer" },
      ]);
      const m = await person();
      const chat = start(pool, m, "firstprompt");
      await entriesOf(pool, m, chat);
      start(pool, m, "secondprompt", chat);
      expect(types(await entriesOf(pool, m, chat))).toEqual([
        "prompt",
        "text",
        "done",
        "prompt",
        "text",
        "done",
      ]);
      const carried = JSON.stringify(model.requests[1]?.body.messages);
      expect(carried).toContain("firstprompt");
      expect(carried).toContain("first answer");
    });

    it("a second turn can start as soon as done is seen", async () => {
      const { pool } = await setup([{ text: "1" }, { text: "2" }]);
      const m = await person();
      const chat = start(pool, m, "a");
      for await (const e of pool.follow(m.actor, chat, 0, never, true).entries)
        if (e.event.type === "done") {
          expect(() => start(pool, m, "b", chat)).not.toThrow();
          break;
        }
      expect(types(await entriesOf(pool, m, chat))).toEqual([
        "prompt",
        "text",
        "done",
        "prompt",
        "text",
        "done",
      ]);
    });

    it("a turn in a chat whose first answer failed starts afresh", async () => {
      const { pool, model } = await setup([
        { status: 500 },
        { text: "second answer" },
      ]);
      const m = await person();
      const chat = start(pool, m, "firstprompt");
      await entriesOf(pool, m, chat);
      start(pool, m, "secondprompt", chat);
      const all = await entriesOf(pool, m, chat);
      expect(all.map((e) => e.event)).toEqual([
        { type: "prompt", text: "firstprompt" },
        { type: "error", code: "MODEL" },
        { type: "prompt", text: "secondprompt" },
        { type: "text", text: "second answer" },
        { type: "done", conversation: expect.any(String), turns: 1 },
      ]);
      expect(JSON.stringify(model.requests[1]?.body.messages)).not.toContain(
        "firstprompt",
      );
    });

    it("an unknown chat is gone, and so is one ended", async () => {
      const { pool } = await setup([{ text: "1" }]);
      const m = await person();
      expect(() => start(pool, m, "a", randomUUID())).toThrow(GoneError);
      const chat = start(pool, m, "a");
      await entriesOf(pool, m, chat);
      expect(pool.end(m.actor, chat, true)).toBe(true);
      expect(() => pool.follow(m.actor, chat, 0, never, true)).toThrow(
        GoneError,
      );
      expect(pool.list(m.actor, true)).toEqual([]);
      expect(pool.end(m.actor, chat, true)).toBe(false);
    });

    it("ending the running chat stops its run and ends a waiting follower", async () => {
      const { pool, model } = await setup([{ hang: true }, { text: "after" }]);
      const m = await person();
      const chat = start(pool, m, "a");
      const got = entriesOf(pool, m, chat);
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      expect(pool.end(m.actor, chat, true)).toBe(true);
      expect(types(await got)).toEqual(["prompt"]);
      await vi.waitFor(async () =>
        expect((await rowsOf(m.id)).map((d) => d.outcome)).toEqual(["STOPPED"]),
      );
      const next = start(pool, m, "b");
      expect((await entriesOf(pool, m, next)).at(-1)?.event.type).toBe("done");
    });

    it("a turn while one runs is busy, and adds nothing", async () => {
      const { pool, model } = await setup([{ hang: true }]);
      const m = await person();
      const chat = start(pool, m, "a");
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      expect(() => start(pool, m, "b", chat)).toThrow(BusyError);
      expect(() => start(pool, m, "c")).toThrow(BusyError);
      expect(pool.list(m.actor, true).map((c) => c.id)).toEqual([chat]);
      expect(pool.follow(m.actor, chat, 0, never, true).head).toBe(1);
    });

    it("a sandbox that cannot start tells the follower, and the chat is gone", async () => {
      const { log } = get();
      let fail = () => {};
      const gap = new Promise<void>((resolve) => {
        fail = resolve;
      });
      const pool = bare({
        async start() {
          await gap;
          throw new SandboxError("gatewaycanary: the gateway is down");
        },
      });
      const m = await person();
      const from = log.lines.length;
      const chat = start(pool, m, "promptcanary");
      const got = entriesOf(pool, m, chat, 1);
      fail();
      expect(await got).toEqual([
        {
          seq: 2,
          at: get().clock.now(),
          event: { type: "error", code: "SANDBOX" },
        },
      ]);
      expect(pool.list(m.actor, true)).toEqual([]);
      expect(() => pool.follow(m.actor, chat, 0, never, true)).toThrow(
        GoneError,
      );
      expect(await rowsOf(m.id)).toEqual([]);
      expect(log.lines.slice(from).join("\n")).not.toMatch(
        /gatewaycanary|promptcanary/,
      );
    });

    it("a sandbox that fails inside a turn tells the follower, and the chat is gone", async () => {
      const dead: Sandbox = {
        ...inert,
        spawn: () => ({
          stdin: new PassThrough(),
          stdout: Readable.from([]),
          exit: Promise.resolve(1),
          kill: () => {},
        }),
        stop: async () => {},
      };
      const pool = bare({ start: async () => dead });
      const m = await person();
      const chat = start(pool, m, "a");
      const all = await entriesOf(pool, m, chat);
      expect(all.map((e) => [e.seq, e.event])).toEqual([
        [1, { type: "prompt", text: "a" }],
        [2, { type: "error", code: "SANDBOX" }],
      ]);
      expect(pool.list(m.actor, true)).toEqual([]);
      expect(() => pool.follow(m.actor, chat, 0, never, true)).toThrow(
        GoneError,
      );
    });

    it("a stop while the sandbox starts shows at once", async () => {
      let release = () => {};
      const gap = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { pool } = await setup([{ text: "after" }], {}, (rt) => ({
        async start(userId, signal) {
          await gap;
          return rt.start(userId, signal);
        },
      }));
      const m = await person();
      const chat = start(pool, m, "a");
      const got = entriesOf(pool, m, chat);
      pool.stopRun(m.id);
      expect((await got).map((e) => e.event)).toEqual([
        { type: "prompt", text: "a" },
        { type: "error", code: "STOPPED" },
      ]);
      expect(() => start(pool, m, "b")).toThrow(BusyError);
      release();
      const next = await vi.waitFor(() => start(pool, m, "c"));
      expect((await entriesOf(pool, m, next)).at(-1)?.event.type).toBe("done");
    });

    describe("a run stopped while its sandbox starts", () => {
      /** Each person's first start waits until its signal aborts. Their next one is real. */
      const held = async (cfg: Partial<AssistantConfig> = {}) => {
        const signals = new Map<string, AbortSignal>();
        const cleaned: string[] = [];
        const s = await setup(
          [{ text: "1" }, { text: "2" }, { text: "3" }],
          cfg,
          (rt) => ({
            async start(userId, signal) {
              if (signals.has(userId)) return rt.start(userId, signal);
              if (signal === undefined) throw new Error("no signal");
              signals.set(userId, signal);
              await new Promise((resolve) =>
                signal.addEventListener("abort", resolve),
              );
              await new Promise((r) => setImmediate(r));
              cleaned.push(userId);
              throw new SandboxError("stopped");
            },
          }),
        );
        const waiting = async (m: TestUser, prompt: string) => {
          const chat = start(s.pool, m, prompt);
          await vi.waitFor(() => expect(signals.has(m.id)).toBe(true));
          return chat;
        };
        return { ...s, signals, cleaned, waiting };
      };

      it("the conversation goes on in a new sandbox, and nothing says it failed", async () => {
        const { pool, runtime, waiting } = await held();
        const { log } = get();
        const m = await person();
        const from = log.lines.length;
        const chat = await waiting(m, "a");
        const got = entriesOf(pool, m, chat);
        pool.stopRun(m.id);
        expect((await got).map((e) => e.event)).toEqual([
          { type: "prompt", text: "a" },
          { type: "error", code: "STOPPED" },
        ]);
        await vi.waitFor(() => start(pool, m, "b", chat));
        const all = await entriesOf(pool, m, chat);
        expect(types(all).slice(0, 3)).toEqual(["prompt", "error", "prompt"]);
        expect(all.at(-1)?.event.type).toBe("done");
        start(pool, m, "c", chat);
        expect((await entriesOf(pool, m, chat)).at(-1)?.event.type).toBe(
          "done",
        );
        // The third question is in the second one's sandbox.
        expect(runtime.started).toEqual([m.id]);
        expect(log.lines.slice(from).join("\n")).not.toMatch(/fail/);
      });

      it("its place is free, and another person's start goes on", async () => {
        const { pool, signals, waiting } = await held({ maxSandboxes: 2 });
        const [m, o, third] = [await person(), await person(), await person()];
        const chat = await waiting(m, "a");
        await waiting(o, "b");
        expect(() => start(pool, third, "c")).toThrow(FullError);
        pool.stopRun(m.id);
        await vi.waitFor(() => start(pool, third, "c"));
        expect(signals.get(o.id)?.aborted).toBe(false);
        // Nobody was made to leave for the third person.
        expect(pool.list(m.actor, true).map((c) => c.id)).toEqual([chat]);
        expect(() => start(pool, m, "d", chat)).toThrow(FullError);
      });

      it("ending the conversation ends the start, and the next question is answered", async () => {
        const { pool, cleaned, waiting } = await held();
        const m = await person();
        const chat = await waiting(m, "a");
        expect(pool.end(m.actor, chat, true)).toBe(true);
        const next = await vi.waitFor(() => start(pool, m, "b"));
        expect(cleaned).toEqual([m.id]);
        expect(pool.list(m.actor, true).map((c) => c.id)).toEqual([next]);
        expect((await entriesOf(pool, m, next)).at(-1)?.event.type).toBe(
          "done",
        );
      });

      it("a shutdown ends the start and waits for its cleanup", async () => {
        const { pool, runtime, cleaned, waiting } = await held();
        const m = await person();
        await waiting(m, "a");
        await pool.stopAll();
        expect(cleaned).toEqual([m.id]);
        expect(runtime.started).toEqual([]);
      });
    });

    it("a settled approval keeps no body, and says how it was settled", async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const id = (
        await withUser(kit.deps.db, m.id, (trx) =>
          createNote(
            trx,
            m.actor,
            { scope: "team", teamId: kit.teams.t1 },
            { path: "settle.md", title: "Settle", body: "oldbody" },
          ),
        )
      ).id;
      const { pool } = await setup([
        {
          tool: "mcp__notes__update_note",
          input: {
            id,
            baseRevision: 1,
            body: "[x](https://a.example/) newbody",
          },
        },
        { text: "ok" },
      ]);
      const chat = start(pool, m, "a");
      const shown = await until(pool, m, chat, "approval");
      expect(shown.event).toMatchObject({ before: "oldbody" });
      if (shown.event.type !== "approval") throw new Error("not an approval");
      pool.answer(m.id, shown.event.id, true);
      await entriesOf(pool, m, chat);
      const all = await entriesOf(pool, m, chat);
      expect(all.find((e) => e.seq === shown.seq)?.event).toMatchObject({
        type: "approval",
        path: "settle.md",
        title: "Settle",
        after: "",
        before: null,
        beforePath: null,
        beforeTitle: null,
        links: [],
        settled: "allowed",
      });
      expect(all.map((e) => e.event)).toContainEqual({
        type: "settled",
        id: shown.event.id,
        outcome: "allowed",
      });
    });

    it("a turn that is stopped settles its waiting approval for every reader", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([
        createT1("stopped-chat.md"),
        { text: "never" },
      ]);
      const chat = start(pool, m, "a");
      const reading = entriesOf(pool, m, chat);
      const shown = await until(pool, m, chat, "approval");
      pool.stopRun(m.id);
      const all = await reading;
      expect(types(all)).toEqual(["prompt", "approval", "settled", "error"]);
      expect(all[2]?.event).toEqual({
        type: "settled",
        id: (shown.event as { id: string }).id,
        outcome: "refused",
      });
      expect(all[3]?.event).toEqual({ type: "error", code: "STOPPED" });
      expect((await entriesOf(pool, m, chat))[1]?.event).toMatchObject({
        after: "",
        settled: "refused",
      });
    });

    it("an approval read again later carries the time that is left", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([createT1("later.md"), { text: "ok" }]);
      const chat = start(pool, m, "a");
      const first = await until(pool, m, chat, "approval");
      expect(first.event).toMatchObject({ seconds: 300 });
      get().clock.advance(100_000);
      const again = await until(pool, m, chat, "approval");
      expect(again).toEqual({
        ...first,
        event: { ...first.event, seconds: 200 },
      });
      pool.answer(m.id, (first.event as { id: string }).id, false);
      await entriesOf(pool, m, chat);
      const stored = (await entriesOf(pool, m, chat))[1];
      expect(stored?.event).toMatchObject({ seconds: 300, settled: "refused" });
    });

    it("an approval nobody answers is refused, and the turn goes on", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup(
        [createT1("unanswered.md"), { text: "ok" }],
        {
          approvalSeconds: 2,
        },
      );
      const chat = start(pool, m, "a");
      await vi.waitFor(
        () => expect(pool.list(m.actor, true)[0]?.running).toBe(false),
        { timeout: 60_000, interval: 200 },
      );
      const events = (await entriesOf(pool, m, chat)).map((e) => e.event);
      expect(events.slice(2)).toEqual([
        { type: "settled", id: expect.any(String), outcome: "expired" },
        { type: "tool", name: "create_note", ok: false },
        { type: "text", text: "ok" },
        { type: "done", conversation: expect.any(String), turns: 2 },
      ]);
    });

    it("an approval can be given more time once", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([createT1("extended.md"), { text: "ok" }], {
        approvalSeconds: 6,
      });
      const chat = start(pool, m, "a");
      const shown = await until(pool, m, chat, "approval");
      const id = (shown.event as { id: string }).id;
      const reading = entriesOf(pool, m, chat, shown.seq);
      await sleep(4_000);
      expect(pool.extend(m.id, id)).toBe(true);
      await sleep(4_000);
      const waiting = await until(pool, m, chat, "approval");
      expect(waiting.event).toMatchObject({ extended: true, seconds: 6 });
      expect(waiting.event).not.toHaveProperty("settled");
      expect(pool.extend(m.id, id)).toBe(false);
      const events = (await reading).map((e) => e.event);
      expect(events).toEqual([
        { type: "extended", id, seconds: 6 },
        { type: "settled", id, outcome: "expired" },
        { type: "tool", name: "create_note", ok: false },
        { type: "text", text: "ok" },
        { type: "done", conversation: expect.any(String), turns: 2 },
      ]);
    });

    it("more time for a settled or unknown approval, or another person's, is refused", async () => {
      const m = await person(get().teams.t1);
      const other = await person(get().teams.t1);
      const { pool } = await setup([
        createT1("not-extended.md"),
        { text: "ok" },
      ]);
      const chat = start(pool, m, "a");
      const shown = await until(pool, m, chat, "approval");
      const id = (shown.event as { id: string }).id;
      expect(pool.extend(m.id, randomUUID())).toBe(false);
      expect(pool.extend(other.id, id)).toBe(false);
      pool.answer(m.id, id, false);
      expect(pool.extend(m.id, id)).toBe(false);
      expect(types(await entriesOf(pool, m, chat))).not.toContain("extended");
    });

    it("a chat at its size limit takes no further turn", async () => {
      const pool = bare({ start: async () => idle });
      const m = await person();
      const chat = await quick(pool, m, "x".repeat(MAX_CHAT_BYTES));
      await vi.waitFor(() =>
        expect(() => start(pool, m, "more", chat)).toThrow(ChatFullError),
      );
    });

    it("a twenty-first chat removes the least recently used idle one", async () => {
      const pool = bare({ start: async () => idle });
      const m = await person();
      const first = await quick(pool, m, "first");
      const behind = pool
        .follow(m.actor, first, 0, never, true)
        .entries[Symbol.asyncIterator]();
      expect((await behind.next()).value?.event.type).toBe("prompt");
      for (let i = 1; i < MAX_CHATS; i++) await quick(pool, m, `chat ${i}`);
      expect(pool.list(m.actor, true)).toHaveLength(MAX_CHATS);
      await quick(pool, m, "twenty-first");
      const ids = pool.list(m.actor, true).map((c) => c.id);
      expect(ids).toHaveLength(MAX_CHATS);
      expect(ids).not.toContain(first);
      await vi.waitFor(() =>
        expect(() => start(pool, m, "again", first)).toThrow(GoneError),
      );
      expect(await behind.next()).toEqual({ done: true, value: undefined });
    });

    it("a title is cut at 80 characters, never inside one", async () => {
      const pool = bare({ start: async () => idle });
      const m = await person();
      const chat = await quick(pool, m, `${"a".repeat(79)}\u{1F600}b`);
      expect(pool.list(m.actor, true)).toMatchObject([
        { id: chat, title: `${"a".repeat(79)}\u{1F600}` },
      ]);
    });

    it("the list is newest first, only the running chat is running, and a title is cut at 80", async () => {
      const { pool } = await setup([{ hang: true }]);
      const { clock } = get();
      const m = await person();
      const long = await quick(pool, m, "a".repeat(100));
      clock.advance(1_000);
      const short = await quick(pool, m, "b");
      clock.advance(1_000);
      await quick(pool, m, "again", long);
      clock.advance(1_000);
      const running = await vi.waitFor(() => start(pool, m, "c"));
      const t = clock.now();
      expect(pool.list(m.actor, true)).toEqual([
        { id: running, title: "c", startedAt: t, usedAt: t, running: true },
        {
          id: long,
          title: "a".repeat(80),
          startedAt: t - 3_000,
          usedAt: t - 1_000,
          running: false,
        },
        {
          id: short,
          title: "b",
          startedAt: t - 2_000,
          usedAt: t - 2_000,
          running: false,
        },
      ]);
    });

    it("dropping the person's sandbox removes their chats and ends a waiting follower", async () => {
      const { pool, model } = await setup([{ hang: true }]);
      const m = await person();
      const chat = start(pool, m, "a");
      const got = entriesOf(pool, m, chat);
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      await pool.stopUser(m.id);
      expect(types(await got)).toEqual(["prompt"]);
      expect(pool.list(m.actor, true)).toEqual([]);
    });

    it("a reader that is behind gets nothing after its chat is ended", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { hang: true },
      ]);
      const chat = start(pool, m, "a");
      const behind = pool
        .follow(m.actor, chat, 0, never, true)
        .entries[Symbol.asyncIterator]();
      expect((await behind.next()).value?.event.type).toBe("prompt");
      await until(pool, m, chat, "tool");
      expect(pool.end(m.actor, chat, true)).toBe(true);
      expect(await behind.next()).toEqual({ done: true, value: undefined });
    });

    it("a reader that is behind gets nothing after its sandbox is dropped", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { hang: true },
      ]);
      const chat = start(pool, m, "a");
      const behind = pool
        .follow(m.actor, chat, 0, never, true)
        .entries[Symbol.asyncIterator]();
      expect((await behind.next()).value?.event.type).toBe("prompt");
      await until(pool, m, chat, "tool");
      await pool.stopUser(m.id);
      expect(await behind.next()).toEqual({ done: true, value: undefined });
    });

    it("a locked reader held up across a mark and a fresh sandbox gets nothing", async () => {
      const { m, note } = await unlocked();
      const locked = await secondSession(m);
      const { pool, runtime } = await setup(
        [
          { text: "first" },
          readPersonal(note),
          { text: "read" },
          { text: "fresh" },
        ],
        personalCfg,
      );
      const chat = start(pool, m, "a", undefined, true);
      const behind = pool
        .follow(locked.actor, chat, 0, never, true)
        .entries[Symbol.asyncIterator]();
      expect((await behind.next()).value?.event.type).toBe("prompt");
      await entriesOf(pool, m, chat);
      start(pool, m, "b", chat, true);
      expect(types(await entriesOf(pool, m, chat))).toContain("tool");
      start(pool, locked, "c");
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
      expect(await behind.next()).toEqual({ done: true, value: undefined });
    });

    it("a change of access removes the person's chats", async () => {
      const kit = get();
      const m = await person(kit.teams.t1);
      const { pool, model, runtime } = await setup([{ hang: true }]);
      const chat = start(pool, m, "a");
      const got = entriesOf(pool, m, chat);
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      const r = await kit.request(
        kit.users.admin,
        "POST",
        "/api/auth/organization/remove-team-member",
        { teamId: kit.teams.t1, userId: m.id },
      );
      expect(r.status).toBe(200);
      expect(pool.list(m.actor, true)).toEqual([]);
      expect(types(await got)).toEqual(["prompt"]);
      expect(runtime.stopped).toEqual([]);
    });

    it("a session with another role or team cannot read the chats", async () => {
      const m = await person(get().teams.t1);
      const { pool } = await setup([{ text: "1" }]);
      const chat = start(pool, m, "a");
      await entriesOf(pool, m, chat);
      const fewer = { actor: { ...m.actor, teamIds: [] } };
      expect(pool.list(fewer.actor, true)).toEqual([]);
      expect(() => pool.follow(fewer.actor, chat, 0, never, true)).toThrow(
        GoneError,
      );
      expect(pool.list(m.actor, true)).toHaveLength(1);
    });

    it("a session with no key cannot read a marked sandbox's chats", async () => {
      const { m, note } = await unlocked();
      const locked = await secondSession(m);
      const { pool } = await setup(
        [readPersonal(note), { text: "read" }],
        personalCfg,
      );
      const chat = start(pool, m, "a", undefined, true);
      await entriesOf(pool, m, chat);
      expect(pool.list(locked.actor, true)).toEqual([]);
      expect(() => pool.follow(locked.actor, chat, 0, never, true)).toThrow(
        GoneError,
      );
      expect(pool.end(locked.actor, chat, true)).toBe(false);
      expect(() => start(pool, locked, "b", chat)).toThrow(GoneError);
    });

    it("a follower with no key gets nothing after the sandbox is marked", async () => {
      const { m, note } = await unlocked();
      const locked = await secondSession(m);
      const { pool } = await setup(
        [
          createT1("before-mark.md"),
          readPersonal(note),
          { text: "personalanswer" },
        ],
        personalCfg,
      );
      const chat = start(pool, m, "a", undefined, true);
      const got = entriesOf(pool, locked, chat);
      const shown = await until(pool, m, chat, "approval");
      pool.answer(m.id, (shown.event as { id: string }).id, true);
      const seen = (await got).map((e) => e.event);
      expect(seen.slice(0, 2).map((e) => e.type)).toEqual([
        "prompt",
        "approval",
      ]);
      expect(seen).not.toContainEqual(
        expect.objectContaining({ name: "read_personal_note" }),
      );
      expect(seen.map((e) => e.type)).not.toContain("text");
      expect(JSON.stringify(seen)).not.toContain("personalanswer");
      expect(types(await entriesOf(pool, m, chat)).at(-1)).toBe("done");
    });

    it("locking the space ends a marked run and removes the chat", async () => {
      const { m, note } = await unlocked();
      const { pool, runtime } = await setup(
        [readPersonal(note), { hang: true }],
        personalCfg,
      );
      const chat = start(pool, m, "a", undefined, true);
      const got = entriesOf(pool, m, chat);
      await until(pool, m, chat, "tool");
      get().unlock.drop(callerOf(m));
      pool.checkKey(m.id);
      expect(types(await got)).not.toContain("done");
      expect(pool.list(m.actor, true)).toEqual([]);
      await vi.waitFor(() => expect(runtime.stopped).toEqual([m.id]));
    });

    it("a signed-out reader's follower ends, and the turn goes on", async () => {
      const kit = get();
      const m = await person();
      const reader = await secondSession(m);
      const { pool, model } = await setup([{ hang: true }]);
      const chat = start(pool, m, "a");
      const got = entriesOf(pool, reader, chat);
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      kit.deps.keyBus.dropSession(reader.actor.sessionId);
      expect(types(await got)).toEqual(["prompt"]);
      expect(pool.list(m.actor, true)[0]?.running).toBe(true);
    });
  },
  { config: { assistant: testAssistantConfig }, assistantRuntime: runtime },
);

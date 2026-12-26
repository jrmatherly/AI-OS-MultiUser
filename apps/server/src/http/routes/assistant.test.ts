import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  type AssistantConfig,
  createNote,
  DEFAULT_LIMIT,
  listNotes,
  monthOf,
  recordUsage,
  setLimit,
  withUser,
} from "@aios/core";
import { shippedSkills } from "@aios/skills";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { MAX_CHAT_BYTES } from "../../assistant/chats.js";
import { type AssistantPool, createPool } from "../../assistant/pool.js";
import type { SandboxRuntime } from "../../assistant/sandbox.js";
import { offeredTools } from "../../assistant/turn.js";
import {
  collect,
  localSandbox,
  sseEvents,
  sseUntil,
  testMeter,
} from "../../testing/assistant.js";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  setupPersonal,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";
import {
  type FakeModel,
  type FakeTurn,
  startFakeModel,
} from "../../testing/model.js";

// Every turn runs the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const testAssistantConfig: AssistantConfig = {
  gatewayUrl: "http://127.0.0.1:1",
  image: "sandbox:1",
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

// A GET may carry no body.
const bodyFor = (method: string) =>
  method === "POST" ? { prompt: "a" } : undefined;

// Each test builds its own pool; the kit's pool, from these overrides, only needs stopping.
const noRuntime: SandboxRuntime = {
  start: () => {
    throw new Error("each test builds its own pool");
  },
};

/** Sets up a fresh model, a runtime on it and a pool on that as `deps.assistant`. */
const setupOn =
  (get: () => Kit) =>
  async (
    turns: FakeTurn[],
    opts: { cfg?: Partial<AssistantConfig>; runtime?: SandboxRuntime } = {},
  ) => {
    const kit = get();
    const model = await startFakeModel(turns);
    const meter = await testMeter(kit.deps, model);
    const rt = localSandbox(model);
    const config = { ...testAssistantConfig, meterUrl: meter.url, ...opts.cfg };
    const pool = createPool(kit.deps, config, opts.runtime ?? rt, meter);
    kit.deps.assistant = pool;
    onTestFinished(async () => {
      await pool.stopAll();
      await meter.close();
      await model.close();
    });
    return { model, meter, runtime: rt, pool, config };
  };

/** The chat routes, as `user`. */
const chatsOn = (get: () => Kit) => {
  type User = Pick<TestUser, "headers">;
  const read = (user: User, chat: string, after: number | string = 0) =>
    get().request(
      user,
      "GET",
      `/api/assistant/chats/${chat}/events?after=${after}`,
    );
  return {
    read,
    /** Posts a turn and gives its chat. */
    async post(user: User, body: unknown) {
      const res = await get().request(
        user,
        "POST",
        "/api/assistant/turns",
        body,
      );
      expect(res.status).toBe(200);
      return ((await res.json()) as { chat: string }).chat;
    },
    /** The chat's events from 0 to the end of its turn, without `ready`. */
    async events(user: User, chat: string) {
      const res = await read(user, chat);
      expect(res.status).toBe(200);
      return (await sseEvents(res)).filter((e) => e.event !== "ready");
    },
  };
};

/** The tool names the model was offered on its first request. */
const offered = (model: FakeModel) =>
  model.requests[0]?.body.tools.map((t) => t.name).sort();

forEachServerEngine(
  "assistant routes",
  (get) => {
    let t1Note: string;
    let alice: TestUser;
    let kitPool: AssistantPool | undefined;
    beforeAll(async () => {
      const kit = get();
      kitPool = kit.deps.assistant;
      alice = kit.users.alice;
      const note = await withUser(kit.deps.db, alice.id, (trx) =>
        createNote(
          trx,
          alice.actor,
          { scope: "team", teamId: kit.teams.t1 },
          { path: "routeword.md", title: "routeword", body: "routeword" },
        ),
      );
      t1Note = (note as { id: string }).id;
    });
    afterAll(() => kitPool?.stopAll());

    const setup = setupOn(get);
    const { read, post, events } = chatsOn(get);
    const turns = (user: Pick<TestUser, "headers"> | null, body: unknown) =>
      get().request(user, "POST", "/api/assistant/turns", body);
    const answer = (
      user: Pick<TestUser, "headers">,
      id: string,
      body: unknown,
    ) => get().request(user, "POST", `/api/assistant/approvals/${id}`, body);
    const more = (user: Pick<TestUser, "headers">, id: string) =>
      get().request(user, "POST", `/api/assistant/approvals/${id}/more`);
    const stopRun = (user: Pick<TestUser, "headers">) =>
      get().request(user, "DELETE", "/api/assistant/run");
    const list = async (user: Pick<TestUser, "headers">) => {
      const res = await get().request(user, "GET", "/api/assistant/chats");
      expect(res.status).toBe(200);
      return ((await res.json()) as { chats: { id: string }[] }).chats;
    };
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
    const t1Paths = async () =>
      (
        await withUser(get().deps.db, alice.id, (trx) =>
          listNotes(trx, alice.actor, {
            scope: "team",
            teamId: get().teams.t1,
          }),
        )
      ).map((n) => n.path);

    it("a turn answers with its chat, and the chat's events can be read to the end", async () => {
      await setup([{ text: "hello" }]);
      const res = await turns(alice, { prompt: "a" });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { chat: string };
      expect(body).toEqual({ chat: expect.any(String) });
      expect((await events(alice, body.chat)).at(-1)?.event).toBe("done");
    });

    it("a member's turn streams tool, text and done, and nothing after", async () => {
      await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { text: "it says routeword" },
      ]);
      const chat = await post(alice, { prompt: "what does it say" });
      const res = await read(alice, chat);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const all = (await sseEvents(res)).filter((e) => e.event !== "ready");
      expect(all.map((e) => e.event)).toEqual([
        "prompt",
        "tool",
        "text",
        "done",
      ]);
      expect(all.map((e) => e.data)).toMatchObject([
        { type: "prompt", text: "what does it say" },
        { type: "tool", name: "read_note", ok: true },
        { type: "text" },
        { type: "done", turns: 2 },
      ]);
    });

    it("a skill's start reaches the chat's stream", async () => {
      // Here, not in the kit, so every other test keeps a turn with no skill.
      const { deps } = get();
      const kept = deps.skills;
      deps.skills = [
        {
          name: "probe",
          description: "Use probe when asked.",
          body: "probecanary",
          personal: false,
          audience: "everyone",
          kit: "probe",
          kitSha256: "0",
        },
      ];
      onTestFinished(() => {
        deps.skills = kept;
      });
      await setup([
        { tool: "Skill", input: { skill: "aios:probe" } },
        { text: "done" },
      ]);
      const chat = await post(alice, { prompt: "a" });
      expect(
        (await events(alice, chat)).filter((e) => e.event === "skill"),
      ).toEqual([
        {
          event: "skill",
          data: { type: "skill", name: "probe", ok: true },
          id: expect.any(String),
        },
      ]);
    });

    it.each([
      [{}, "prompt"],
      [{ prompt: 5 }, "prompt"],
      [{ prompt: "  " }, "prompt"],
      [{ prompt: "a".repeat(32_769) }, "prompt"],
      [{ prompt: "é".repeat(16_385) }, "prompt"], // 32,770 bytes in 16,385 characters
      [{ prompt: "a", chat: "not-a-uuid" }, "chat"],
    ])(
      "a bad body is refused before any sandbox starts",
      async (body, field) => {
        const { runtime } = await setup([]);
        const res = await turns(alice, body);
        expect(res.status).toBe(400);
        const { error } = (await res.json()) as {
          error: { code: string; message: string };
        };
        expect(error.code).toBe("INVALID_INPUT");
        expect(error.message).toContain(field);
        expect(runtime.started).toEqual([]);
      },
    );

    it("a prompt of exactly 32,768 bytes is accepted", async () => {
      await setup([{ text: "long" }]);
      const chat = await post(alice, { prompt: "é".repeat(16_384) });
      expect((await events(alice, chat)).at(-1)?.event).toBe("done");
    });

    it("a second turn while one runs answers 409 ASSISTANT_BUSY", async () => {
      await setup([{ hang: true }]);
      await post(alice, { prompt: "a" });
      const res = await turns(alice, { prompt: "b" });
      expect([res.status, await res.json()]).toEqual([
        409,
        {
          error: {
            code: "ASSISTANT_BUSY",
            message: "A turn is already running",
          },
        },
      ]);
      expect((await stopRun(alice)).status).toBe(204);
    });

    it("an unknown conversation answers 410 CONVERSATION_GONE", async () => {
      await setup([]);
      const res = await turns(alice, { prompt: "a", chat: randomUUID() });
      expect([res.status, await res.json()]).toEqual([
        410,
        {
          error: {
            code: "CONVERSATION_GONE",
            message: "That conversation is gone",
          },
        },
      ]);
    });

    it("a chat at its size limit answers 409", async () => {
      const { pool } = await setup([]);
      // Stopped before its sandbox is used, so no process reads the prompt.
      const { chat } = pool.start(alice.actor, {
        prompt: "x".repeat(MAX_CHAT_BYTES),
        personal: false,
      });
      pool.stopRun(alice.id);
      // Busy until the stopped start settles.
      const refused = await vi.waitFor(async () => {
        const res = await turns(alice, { prompt: "b", chat });
        const body = (await res.json()) as { error: { code: string } };
        expect(body.error.code).not.toBe("ASSISTANT_BUSY");
        return [res.status, body];
      });
      expect(refused).toEqual([
        409,
        {
          error: {
            code: "CONVERSATION_FULL",
            message: "That conversation is full",
          },
        },
      ]);
    });

    it("no free sandbox answers 503 ASSISTANT_FULL", async () => {
      await setup([{ hang: true }], { cfg: { maxSandboxes: 1 } });
      const kit = get();
      await post(alice, { prompt: "a" });
      const res = await turns(kit.users.bob, { prompt: "b" });
      expect([res.status, await res.json()]).toEqual([
        503,
        { error: { code: "ASSISTANT_FULL", message: "No sandbox is free" } },
      ]);
      expect((await stopRun(alice)).status).toBe(204);
    });

    it("a reader that drops does not end the run", async () => {
      const { pool } = await setup([createT1("readerdrop.md"), { text: "ok" }]);
      const follow = vi.spyOn(pool, "follow");
      const kit = get();
      const server = serve({ fetch: kit.app.fetch, port: 0 });
      onTestFinished(() => {
        server.close();
      });
      const { port } = server.address() as AddressInfo;
      const chat = await post(alice, { prompt: "a" });
      const ac = new AbortController();
      const res = await fetch(
        `http://127.0.0.1:${port}/api/assistant/chats/${chat}/events`,
        {
          signal: ac.signal,
          headers: {
            ...Object.fromEntries(alice.headers),
            origin: kit.deps.config.publicUrl,
          },
        },
      );
      expect(res.status).toBe(200);
      const approval = await sseUntil(res, "approval");
      ac.abort();
      // The route's follower lets go of the chat.
      const signal = follow.mock.calls[0]?.[3];
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
      const { id } = approval.data as { id: string };
      expect((await answer(alice, id, { allow: true })).status).toBe(204);
      expect((await events(alice, chat)).at(-1)?.event).toBe("done");
      expect(await t1Paths()).toContain("readerdrop.md");
    });

    it("a HEAD request leaves no reader on the chat", async () => {
      const { pool } = await setup([createT1("head.md"), { text: "ok" }]);
      const follow = vi.spyOn(pool, "follow");
      const chat = await post(alice, { prompt: "a" });
      const res = await get().request(
        alice,
        "HEAD",
        `/api/assistant/chats/${chat}/events`,
      );
      expect(res.status).toBe(200);
      const signal = follow.mock.calls[0]?.[3];
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
      // The turn still waits for its approval, so its end is not what released the reader.
      await sseUntil(await read(alice, chat), "approval");
    });

    it("two readers of one chat get the same events", async () => {
      await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { text: "both" },
      ]);
      const chat = await post(alice, { prompt: "a" });
      const [one, two] = await Promise.all([
        events(alice, chat),
        events(alice, chat),
      ]);
      expect(one.at(-1)?.event).toBe("done");
      expect(two).toEqual(one);
    });

    it("the events carry their sequence number as the id", async () => {
      const { pool } = await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { text: "ids" },
      ]);
      const chat = await post(alice, { prompt: "a" });
      const ids = (await events(alice, chat)).map((e) => e.id);
      const seqs = (
        await collect(
          pool.follow(alice.actor, chat, 0, new AbortController().signal, true)
            .entries,
        )
      ).map((e) => String(e.seq));
      expect(ids).toEqual(["1", "2", "3", "4"]);
      expect(ids).toEqual(seqs);
    });

    it("reading from after=<n> starts after n", async () => {
      await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { text: "after" },
      ]);
      const chat = await post(alice, { prompt: "a" });
      const all = await events(alice, chat);
      const res = await read(alice, chat, 2);
      expect(res.status).toBe(200);
      const later = (await sseEvents(res)).filter((e) => e.event !== "ready");
      expect(later.map((e) => e.id)).toEqual(["3", "4"]);
      expect(later).toEqual(all.slice(2));
    });

    it("a bad after is refused, and an id that is not a UUID is gone", async () => {
      await setup([{ text: "bad" }]);
      const chat = await post(alice, { prompt: "a" });
      await events(alice, chat);
      for (const after of [
        "-1",
        "1.5",
        "x",
        "",
        "1e3",
        "0x1",
        "1".repeat(16),
      ]) {
        const res = await read(alice, chat, after);
        expect([after, res.status, await res.json()]).toMatchObject([
          after,
          400,
          { error: { code: "INVALID_INPUT" } },
        ]);
      }
      const res = await read(alice, "not-a-uuid");
      expect([res.status, await res.json()]).toMatchObject([
        410,
        { error: { code: "CONVERSATION_GONE" } },
      ]);
    });

    it("the stream says when it has caught up", async () => {
      await setup([
        { text: "finished" },
        createT1("caught.md"),
        { text: "ok" },
      ]);
      const finished = await post(alice, { prompt: "a" });
      await events(alice, finished);
      const res = await read(alice, finished);
      const all = await sseEvents(res);
      expect(all.map((e) => e.event)).toEqual([
        "prompt",
        "text",
        "done",
        "ready",
      ]);
      expect(all.at(-1)).toMatchObject({ data: {}, id: undefined });

      const running = await post(alice, { prompt: "b", chat: finished });
      // Its first reader waits at the approval, so the chat then holds 5 entries.
      const first = await sseUntil(await read(alice, running, 3), "approval");
      const second = await read(alice, running);
      const [until, whole] = (second.body as ReadableStream<Uint8Array>).tee();
      await sseUntil(new Response(until), "ready");
      const { id } = first.data as { id: string };
      expect((await answer(alice, id, { allow: true })).status).toBe(204);
      const events2 = await sseEvents(new Response(whole));
      expect(events2.map((e) => e.event).slice(0, 6)).toEqual([
        "prompt",
        "text",
        "done",
        "prompt",
        "approval",
        "ready",
      ]);
      expect(events2.filter((e) => e.event === "ready")).toHaveLength(1);
      expect(events2.at(-1)?.event).toBe("done");
      await first.rest();
    });

    it("DELETE /api/assistant/run ends the answer with STOPPED and keeps the chat, and answers 204 with no run", async () => {
      const { model } = await setup([{ hang: true }]);
      const chat = await post(alice, { prompt: "a" });
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      expect((await stopRun(alice)).status).toBe(204);
      expect((await events(alice, chat)).at(-1)?.data).toEqual({
        type: "error",
        code: "STOPPED",
      });
      expect(await list(alice)).toMatchObject([{ id: chat, running: false }]);
      expect((await stopRun(alice)).status).toBe(204);
    });

    it("DELETE /api/assistant/chats/:id forgets it: its events are 410 and the list leaves it out", async () => {
      await setup([{ text: "1" }, { text: "2" }]);
      const kept = await post(alice, { prompt: "a" });
      await events(alice, kept);
      const chat = await post(alice, { prompt: "b" });
      await events(alice, chat);
      const del = () =>
        get().request(alice, "DELETE", `/api/assistant/chats/${chat}`);
      expect((await del()).status).toBe(204);
      expect((await read(alice, chat)).status).toBe(410);
      expect((await list(alice)).map((c) => c.id)).toEqual([kept]);
      expect((await del()).status).toBe(404);
    });

    it("another person cannot read, end or answer in a chat", async () => {
      const kit = get();
      const bob = kit.users.bob;
      await setup([createT1("bobs.md"), { text: "ok" }]);
      const chat = await post(alice, { prompt: "a" });
      const approval = await sseUntil(await read(alice, chat), "approval");
      const { id } = approval.data as { id: string };
      const statuses = [
        (await read(bob, chat)).status,
        (await kit.request(bob, "DELETE", `/api/assistant/chats/${chat}`))
          .status,
        (await answer(bob, id, { allow: true })).status,
      ];
      expect(statuses).toEqual([410, 404, 404]);
      expect((await answer(alice, id, { allow: false })).status).toBe(204);
      expect((await approval.rest()).at(-1)?.event).toBe("done");
      expect(await t1Paths()).not.toContain("bobs.md");
    });

    it("more time answers 204 once, then 404", async () => {
      const kit = get();
      await setup([createT1("more.md"), { text: "ok" }]);
      const chat = await post(alice, { prompt: "a" });
      const approval = await sseUntil(await read(alice, chat), "approval");
      const { id } = approval.data as { id: string };
      const statuses = [];
      for (const [user, which] of [
        [kit.users.bob, id],
        [alice, randomUUID()],
        [alice, "x".repeat(129)],
        [alice, id],
        [alice, id],
      ] as const)
        statuses.push((await more(user, which)).status);
      expect(statuses).toEqual([404, 404, 404, 204, 404]);
      expect((await answer(alice, id, { allow: true })).status).toBe(204);
      const rest = await approval.rest();
      expect(rest.map((e) => e.event)).toContain("extended");
      expect(rest.at(-1)?.event).toBe("done");
      expect((await more(alice, id)).status).toBe(404);
    });

    const ROUTES = [
      ["GET", "/api/assistant"],
      ["POST", "/api/assistant/notice"],
      ["POST", "/api/assistant/turns"],
      ["GET", "/api/assistant/chats"],
      ["GET", `/api/assistant/chats/${randomUUID()}/events`],
      ["DELETE", `/api/assistant/chats/${randomUUID()}`],
      ["DELETE", "/api/assistant/run"],
      ["DELETE", "/api/assistant/session"],
      ["POST", "/api/assistant/approvals/x"],
      ["POST", "/api/assistant/approvals/x/more"],
    ] as const;

    it("a signed-out request is refused as every member route is", async () => {
      const kit = get();
      const { runtime } = await setup([]);
      const me = (await kit.request(null, "GET", "/api/me")).status;
      expect(me).toBe(401);
      for (const [method, path] of ROUTES) {
        const res = await kit.request(null, method, path, bodyFor(method));
        expect([method, path, res.status]).toEqual([method, path, me]);
      }
      expect(runtime.started).toEqual([]);
    });

    it("a signed-in person with no member row is refused", async () => {
      const kit = get();
      const { runtime } = await setup([]);
      const mallory = kit.users.mallory;
      const me = (await kit.request(mallory, "GET", "/api/me")).status;
      expect(me).toBe(403);
      for (const [method, path] of ROUTES) {
        const res = await kit.request(mallory, method, path, bodyFor(method));
        expect([method, path, res.status]).toEqual([method, path, me]);
      }
      expect(runtime.started).toEqual([]);
    });

    it("a request from another origin is refused", async () => {
      const kit = get();
      const { runtime } = await setup([]);
      const cookie = alice.headers.get("cookie") ?? "";
      const res = await kit.app.request(
        `${kit.deps.config.publicUrl}/api/assistant/turns`,
        {
          method: "POST",
          headers: {
            cookie,
            origin: "https://evil.example",
            "content-type": "application/json",
          },
          body: JSON.stringify({ prompt: "a" }),
        },
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "BAD_ORIGIN" } });
      expect(runtime.started).toEqual([]);
    });

    it("DELETE stops the caller's sandbox and not another person's", async () => {
      const kit = get();
      const { runtime } = await setup([{ text: "1" }, { text: "2" }]);
      for (const user of [alice, kit.users.bob]) {
        const chat = await post(user, { prompt: "a" });
        expect((await events(user, chat)).at(-1)?.event).toBe("done");
      }
      const res = await kit.request(alice, "DELETE", "/api/assistant/session");
      expect(res.status).toBe(204);
      expect(runtime.stopped).toEqual([alice.id]);
    });

    it("GET /api/assistant answers available", async () => {
      const res = await get().request(alice, "GET", "/api/assistant");
      expect([res.status, await res.json()]).toEqual([
        200,
        {
          available: true,
          personalNotes: false,
          told: false,
          notice: null,
          idleSeconds: 600,
          skills: [],
          budget: expect.any(Object),
        },
      ]);
    });

    const limitFor = (userId: string, micros: number | null) => {
      const { deps, users } = get();
      return withUser(deps.db, users.admin.id, (trx) =>
        setLimit(trx, users.admin.actor, userId, micros),
      );
    };
    /** Charges `user` for one answer now, and gives what they have spent this month. */
    const spend = async (user: TestUser) => {
      const { deps, clock } = get();
      const after = await withUser(deps.db, user.id, (trx) =>
        recordUsage(
          trx,
          {
            userId: user.id,
            runId: randomUUID(),
            served: {
              model: "claude-test",
              tokens: {
                input: 100_000,
                output: 10_000,
                cacheRead: 0,
                cacheWrite5m: 0,
                cacheWrite1h: 0,
              },
              fast: false,
              usInference: false,
              webSearches: 0,
            },
            estimated: false,
          },
          clock.now(),
        ),
      );
      expect(after.spent).toBeGreaterThan(0);
      return after.spent;
    };
    const refusedForLimit = async (res: Response) => {
      expect([res.status, await res.json()]).toEqual([
        429,
        {
          error: {
            code: "ASSISTANT_LIMIT",
            message: "You have reached your spending limit",
          },
        },
      ]);
    };

    it("a person at their limit is refused a new question, and no sandbox starts", async () => {
      const m = await newMember(get(), "member");
      await limitFor(m.id, await spend(m));
      const { runtime } = await setup([{ text: "never" }]);
      await refusedForLimit(await turns(m, { prompt: "a" }));
      expect(runtime.started).toEqual([]);
    });

    // How deploy/ASSISTANT.md tells an operator to keep everyone out until the trial is over.
    it("with a default limit of zero, a person who has spent nothing is refused, and one with their own limit is not", async () => {
      await limitFor(DEFAULT_LIMIT, 0);
      onTestFinished(async () => {
        await limitFor(DEFAULT_LIMIT, null);
      });
      const trial = await newMember(get(), "member");
      await limitFor(trial.id, 1_000_000);
      const { runtime } = await setup([{ text: "hello" }]);
      await refusedForLimit(
        await turns(await newMember(get(), "member"), { prompt: "a" }),
      );
      expect(runtime.started).toEqual([]);
      const chat = await post(trial, { prompt: "a" });
      expect((await events(trial, chat)).at(-1)?.event).toBe("done");
    });

    it("a person under their limit, and a person with no limit, are not refused", async () => {
      const under = await newMember(get(), "member");
      const unlimited = await newMember(get(), "member");
      await spend(under);
      await spend(unlimited);
      await limitFor(under.id, 1_000_000_000);
      await setup([{ text: "1" }, { text: "2" }]);
      for (const m of [under, unlimited]) {
        const chat = await post(m, { prompt: "a" });
        expect((await events(m, chat)).at(-1)?.event).toBe("done");
      }
    });

    it("another person's spend does not refuse this one", async () => {
      const spender = await newMember(get(), "member");
      const other = await newMember(get(), "member");
      const spent = await spend(spender);
      await limitFor(spender.id, spent);
      await limitFor(other.id, spent);
      await setup([{ text: "hello" }]);
      await refusedForLimit(await turns(spender, { prompt: "a" }));
      const chat = await post(other, { prompt: "a" });
      expect((await events(other, chat)).at(-1)?.event).toBe("done");
    });

    it("the second after the month ends the same person is not refused", async () => {
      const m = await newMember(get(), "member");
      await limitFor(m.id, await spend(m));
      await setup([{ text: "hello" }]);
      await refusedForLimit(await turns(m, { prompt: "a" }));
      const { clock } = get();
      const by = monthOf(clock.now()).end.getTime() - clock.now() + 1_000;
      clock.advance(by);
      onTestFinished(() => clock.advance(-by));
      const chat = await post(m, { prompt: "a" });
      expect((await events(m, chat)).at(-1)?.event).toBe("done");
    });

    it("GET /api/assistant says what the person has used, their limit and when it starts again", async () => {
      const m = await newMember(get(), "member");
      const spent = await spend(m);
      await limitFor(m.id, 5_000_000);
      const now = get().clock.now();
      const res = await get().request(m, "GET", "/api/assistant");
      expect(res.status).toBe(200);
      expect(((await res.json()) as { budget: unknown }).budget).toEqual({
        month: monthOf(now).month,
        spent,
        limit: 5_000_000,
        resetsAt: monthOf(now).end.toISOString(),
      });
    });

    it("a turn stopped at the limit reaches the chat's stream as LIMIT", async () => {
      const m = await newMember(get(), "member");
      await limitFor(m.id, 1);
      await setup([
        { tool: "mcp__notes__list_notes", input: { scope: "org" } },
        { text: "never" },
      ]);
      const chat = await post(m, { prompt: "a" });
      expect((await events(m, chat)).at(-1)?.data).toEqual({
        type: "error",
        code: "LIMIT",
      });
    });

    it("the assistant's answer lists the skills this person is offered", async () => {
      const { deps, users } = get();
      const kept = deps.skills;
      deps.skills = shippedSkills();
      onTestFinished(() => {
        deps.skills = kept;
      });
      const names = async (user: TestUser) => {
        const res = await get().request(user, "GET", "/api/assistant");
        expect(res.status).toBe(200);
        return (
          (await res.json()) as { skills: { name: string }[] }
        ).skills.map((s) => s.name);
      };
      expect(await names(alice)).toContain("onboard-organization");
      expect(await names(users.bob)).not.toContain("onboard-organization");
    });

    it("the notice route is 404 with personal notes off", async () => {
      const res = await get().request(alice, "POST", "/api/assistant/notice", {
        version: "x",
      });
      expect(res.status).toBe(404);
    });

    it("a turn that asks for personal notes gets none when the deployment has them off", async () => {
      const { model } = await setup([{ text: "plain" }]);
      const chat = await post(alice, { prompt: "a", personal: true });
      expect((await events(alice, chat)).at(-1)?.event).toBe("done");
      expect(offered(model)).toEqual(offeredTools(false).sort());
    });

    it("a turn streams an approval, and an allowed answer lets the write through", async () => {
      await setup([createT1("allowed.md"), { text: "ok" }]);
      const chat = await post(alice, { prompt: "a" });
      const approval = await sseUntil(await read(alice, chat), "approval");
      expect(approval.data).toMatchObject({
        type: "approval",
        tool: "create_note",
        path: "allowed.md",
      });
      const { id } = approval.data as { id: string };
      const ok = await answer(alice, id, { allow: true });
      expect(ok.status).toBe(204);
      expect((await approval.rest()).at(-1)?.event).toBe("done");
      expect(await t1Paths()).toContain("allowed.md");
    });

    it("an answer to an unknown, settled or other person's approval is 404", async () => {
      const kit = get();
      await setup([createT1("settled.md"), { text: "ok" }]);
      const chat = await post(alice, { prompt: "a" });
      const approval = await sseUntil(await read(alice, chat), "approval");
      const { id } = approval.data as { id: string };
      const statuses = [];
      for (const [user, which] of [
        [kit.users.bob, id],
        [alice, randomUUID()],
        [alice, "x".repeat(129)],
        [alice, id],
        [alice, id],
      ] as const) {
        const r = await answer(user, which, { allow: true });
        statuses.push(r.status);
        if (r.status === 404)
          expect(await r.json()).toMatchObject({
            error: { code: "NOT_FOUND" },
          });
      }
      expect(statuses).toEqual([404, 404, 404, 204, 404]);
      expect((await approval.rest()).at(-1)?.event).toBe("done");
    });

    it.each([[{}], [{ allow: "yes" }], [{ allow: 1 }], [[true]]])(
      "an answer with a body that is not { allow: boolean } is 400",
      async (body) => {
        await setup([]);
        const res = await answer(alice, randomUUID(), body);
        expect([res.status, await res.json()]).toMatchObject([
          400,
          { error: { code: "INVALID_INPUT" } },
        ]);
      },
    );

    it("a waiting chat's reader gets a keep-alive line", async () => {
      await setup([createT1("kept.md"), { text: "ok" }]);
      // Only intervals: the turn's own timeouts and the claude process keep the real clock.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const chat = await post(alice, { prompt: "a" });
      const res = await read(alice, chat);
      const [events, raw] = (res.body as ReadableStream<Uint8Array>).tee();
      const approval = await sseUntil(new Response(events), "approval");
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(15_000);
      const { id } = approval.data as { id: string };
      expect((await answer(alice, id, { allow: true })).status).toBe(204);
      await approval.rest();
      expect(await new Response(raw).text()).toContain(": keep-alive\n\n");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("the stream asks a proxy not to buffer it", async () => {
      await setup([{ text: "ok" }]);
      const chat = await post(alice, { prompt: "a" });
      const res = await read(alice, chat);
      expect(res.headers.get("x-accel-buffering")).toBe("no");
      await sseEvents(res);
    });

    it("the log holds the path and no prompt", async () => {
      await setup([{ text: "logged" }]);
      const chat = await post(alice, { prompt: "promptcanary" });
      await events(alice, chat);
      const log = get().log.text();
      expect(log).toContain("/api/assistant/turns");
      expect(log).not.toContain("promptcanary");
    });
  },
  { config: { assistant: testAssistantConfig }, assistantRuntime: noRuntime },
);

const personalConfig: AssistantConfig = {
  ...testAssistantConfig,
  personalNotes: true,
  modelOperator: "Example Models Ltd",
};

forEachServerEngine(
  "assistant routes with personal notes on",
  (get) => {
    let kitPool: AssistantPool | undefined;
    let aliceDek: Buffer;
    beforeAll(async () => {
      const kit = get();
      kitPool = kit.deps.assistant;
      const { dek } = await setupPersonal(kit, kit.users.alice);
      aliceDek = dek;
      await unlockAs(kit, kit.users.alice, dek);
    });
    afterAll(() => kitPool?.stopAll());
    const setup = setupOn(get);
    const { events } = chatsOn(get);
    type User = Pick<TestUser, "headers">;
    type Notice = { host: string; operator: string; version: string };
    const state = async (user: User) => {
      const res = await get().request(user, "GET", "/api/assistant");
      expect(res.status).toBe(200);
      return (await res.json()) as { told: boolean; notice: Notice };
    };
    const agree = async (user: User, version?: string) =>
      get().request(user, "POST", "/api/assistant/notice", {
        version: version ?? (await state(user)).notice.version,
      });
    /** Alice's request, with the proxy reporting `proto`. */
    const asAlice = (
      proto: string,
      method: string,
      path: string,
      body?: unknown,
    ) => {
      const kit = get();
      return kit.app.request(`${kit.deps.config.publicUrl}${path}`, {
        method,
        headers: {
          cookie: kit.users.alice.headers.get("cookie") ?? "",
          origin: kit.deps.config.publicUrl,
          "content-type": "application/json",
          "x-forwarded-proto": proto,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    };
    /** Alice's turn with personal: true, over `proto`, read to its end. Gives its chat. */
    const personalTurn = async (proto = "https") => {
      const res = await asAlice(proto, "POST", "/api/assistant/turns", {
        prompt: "a",
        personal: true,
      });
      expect(res.status).toBe(200);
      const { chat } = (await res.json()) as { chat: string };
      expect((await events(get().users.alice, chat)).at(-1)?.event).toBe(
        "done",
      );
      return chat;
    };
    /** Replaces the deployment's assistant config until the test ends. */
    const reconfigure = (change: Partial<AssistantConfig>) => {
      const kit = get();
      kit.deps.config.assistant = { ...personalConfig, ...change };
      onTestFinished(() => {
        kit.deps.config.assistant = personalConfig;
      });
    };

    it("GET /api/assistant says whether personal notes are on", async () => {
      const res = await get().request(
        get().users.admin,
        "GET",
        "/api/assistant",
      );
      expect([res.status, await res.json()]).toEqual([
        200,
        {
          available: true,
          personalNotes: true,
          told: false,
          notice: {
            host: "api.anthropic.com",
            operator: "Example Models Ltd",
            version: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
          idleSeconds: 600,
          skills: [],
          budget: expect.any(Object),
        },
      ]);
    });

    it("the notice's host is a host and nothing more", async () => {
      reconfigure({ modelBaseUrl: "https://gw.example:8443" });
      expect((await state(get().users.admin)).notice.host).toBe(
        "gw.example:8443",
      );
    });

    it("GET /api/assistant says told only after the notice is recorded", async () => {
      const carol = get().users.carol;
      expect((await state(carol)).told).toBe(false);
      expect((await agree(carol)).status).toBe(204);
      expect((await state(carol)).told).toBe(true);
    });

    it("the notice is recorded only for the version shown", async () => {
      const kit = get();
      const admin = kit.users.admin;
      const res = await agree(admin, "0".repeat(64));
      expect([res.status, await res.json()]).toEqual([
        409,
        {
          error: { code: "NOTICE_CHANGED", message: "The notice has changed" },
        },
      ]);
      expect((await state(admin)).told).toBe(false);
      const rows = await storedAuditRows(kit, "assistant.notice");
      expect(rows.filter((r) => r.actorId === admin.id)).toEqual([]);
    });

    it("agreeing writes one audit row with what was shown", async () => {
      const kit = get();
      const owner = kit.users.owner;
      const { notice } = await state(owner);
      expect((await agree(owner)).status).toBe(204);
      const rows = await storedAuditRows(kit, "assistant.notice");
      expect(rows.filter((r) => r.actorId === owner.id)).toEqual([
        {
          actorId: owner.id,
          subjectId: owner.id,
          data: {
            version: notice.version,
            host: notice.host,
            operator: notice.operator,
          },
        },
      ]);
    });

    it("a turn that asks for personal notes gets none until the person was told", async () => {
      const alice = get().users.alice;
      expect((await state(alice)).told).toBe(false);
      const before = await setup([{ text: "plain" }]);
      await personalTurn();
      expect(offered(before.model)).toEqual(offeredTools(false).sort());
      expect((await agree(alice)).status).toBe(204);
      const after = await setup([{ text: "plain" }]);
      await personalTurn();
      expect(offered(after.model)).toEqual(offeredTools(true).sort());
    });

    it("over plain HTTP from another host, personal is ignored", async () => {
      expect((await agree(get().users.alice)).status).toBe(204);
      const { model } = await setup([{ text: "plain" }]);
      await personalTurn("http");
      expect(offered(model)).toEqual(offeredTools(false).sort());
    });

    it("a marked chat reads as having no key over plain HTTP, and reads over HTTPS", async () => {
      const kit = get();
      const alice = kit.users.alice;
      expect((await agree(alice)).status).toBe(204);
      const note = (await withUser(kit.deps.db, alice.id, (trx) =>
        createNote(
          trx,
          alice.actor,
          { scope: "personal", ownerId: alice.id },
          { path: "marked.md", title: "marked", body: "markedword" },
          aliceDek,
        ),
      )) as { id: string };
      await setup([
        { tool: "mcp__notes__read_personal_note", input: { id: note.id } },
        { text: "ok" },
      ]);
      const chat = await personalTurn();
      const listed = async (proto: string) => {
        const res = await asAlice(proto, "GET", "/api/assistant/chats");
        const { chats } = (await res.json()) as { chats: { id: string }[] };
        return chats.map((c) => c.id);
      };
      const eventsPath = `/api/assistant/chats/${chat}/events?after=0`;
      const chatPath = `/api/assistant/chats/${chat}`;
      expect(await listed("http")).toEqual([]);
      expect((await asAlice("http", "GET", eventsPath)).status).toBe(410);
      expect((await asAlice("http", "DELETE", chatPath)).status).toBe(404);
      expect(await listed("https")).toEqual([chat]);
      const res = await asAlice("https", "GET", eventsPath);
      expect(res.status).toBe(200);
      await sseEvents(res);
      expect((await asAlice("https", "DELETE", chatPath)).status).toBe(204);
    });

    it("a changed model base URL asks again", async () => {
      const alice = get().users.alice;
      expect((await agree(alice)).status).toBe(204);
      for (const change of [
        { modelBaseUrl: "https://other.example" },
        // The default's own host, with a path.
        { modelBaseUrl: "https://api.anthropic.com/two" },
        { modelOperator: "Someone Else" },
      ]) {
        reconfigure(change);
        expect([change, (await state(alice)).told]).toEqual([change, false]);
        const { model } = await setup([{ text: "plain" }]);
        await personalTurn();
        expect([change, offered(model)]).toEqual([
          change,
          offeredTools(false).sort(),
        ]);
      }
    });
  },
  {
    config: {
      publicUrl: "https://aios.example",
      assistant: personalConfig,
    },
    assistantRuntime: noRuntime,
  },
);

forEachServerEngine("assistant routes with the assistant off", (get) => {
  it.each([
    ["GET", "/api/assistant"],
    ["POST", "/api/assistant/notice"],
    ["POST", "/api/assistant/turns"],
    ["GET", "/api/assistant/chats"],
    ["GET", `/api/assistant/chats/${randomUUID()}/events`],
    ["DELETE", `/api/assistant/chats/${randomUUID()}`],
    ["DELETE", "/api/assistant/run"],
    ["DELETE", "/api/assistant/session"],
    ["POST", "/api/assistant/approvals/x"],
    ["POST", "/api/assistant/approvals/x/more"],
  ])("with the assistant off %s %s answers 404", async (method, path) => {
    const kit = get();
    const res = await kit.request(
      kit.users.alice,
      method,
      path,
      bodyFor(method),
    );
    expect(res.status).toBe(404);
  });
});

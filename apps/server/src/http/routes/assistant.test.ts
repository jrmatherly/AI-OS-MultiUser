import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  type AssistantConfig,
  createNote,
  listNotes,
  withUser,
} from "@aios/core";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { type AssistantPool, createPool } from "../../assistant/pool.js";
import { SandboxError, type SandboxRuntime } from "../../assistant/sandbox.js";
import { offeredTools } from "../../assistant/turn.js";
import { localSandbox, sseEvents, sseUntil } from "../../testing/assistant.js";
import {
  forEachServerEngine,
  type Kit,
  type TestUser,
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
  provider: "model",
  image: "sandbox:1",
  model: "claude-test",
  idleSeconds: 600,
  maxSandboxes: 4,
  turnSeconds: 60,
  personalNotes: false,
  approvalSeconds: 300,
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
    const rt = localSandbox(model);
    const pool = createPool(
      kit.deps,
      { ...testAssistantConfig, ...opts.cfg },
      opts.runtime ?? rt,
    );
    kit.deps.assistant = pool;
    onTestFinished(async () => {
      await pool.stopAll();
      await model.close();
    });
    return { model, runtime: rt, pool };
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
    const turns = (user: Pick<TestUser, "headers"> | null, body: unknown) =>
      get().request(user, "POST", "/api/assistant/turns", body);
    const answer = (
      user: Pick<TestUser, "headers">,
      id: string,
      body: unknown,
    ) => get().request(user, "POST", `/api/assistant/approvals/${id}`, body);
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

    it("a member's turn streams tool, text and done, and nothing after", async () => {
      await setup([
        { tool: "mcp__notes__read_note", input: { id: t1Note } },
        { text: "it says routeword" },
      ]);
      const res = await turns(alice, { prompt: "what does it say" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const events = await sseEvents(res);
      expect(events.map((e) => e.event)).toEqual(["tool", "text", "done"]);
      expect(events.map((e) => e.data)).toMatchObject([
        { type: "tool", name: "read_note", ok: true },
        { type: "text" },
        { type: "done", turns: 2 },
      ]);
    });

    it.each([
      [{}, "prompt"],
      [{ prompt: 5 }, "prompt"],
      [{ prompt: "  " }, "prompt"],
      [{ prompt: "a".repeat(32_769) }, "prompt"],
      [{ prompt: "é".repeat(16_385) }, "prompt"], // 32,770 bytes in 16,385 characters
      [{ prompt: "a", conversation: "not-a-uuid" }, "conversation"],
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
      const res = await turns(alice, { prompt: "é".repeat(16_384) });
      expect(res.status).toBe(200);
      expect((await sseEvents(res)).at(-1)?.event).toBe("done");
    });

    it("a second turn while one runs answers 409 ASSISTANT_BUSY", async () => {
      await setup([{ hang: true }]);
      const running = await turns(alice, { prompt: "a" });
      expect(running.status).toBe(200);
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
      await running.body?.cancel();
    });

    it("an unknown conversation answers 410 CONVERSATION_GONE", async () => {
      await setup([]);
      const res = await turns(alice, {
        prompt: "a",
        conversation: randomUUID(),
      });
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

    it("no free sandbox answers 503 ASSISTANT_FULL", async () => {
      await setup([{ hang: true }], { cfg: { maxSandboxes: 1 } });
      const kit = get();
      const running = await turns(alice, { prompt: "a" });
      const res = await turns(kit.users.bob, { prompt: "b" });
      expect([res.status, await res.json()]).toEqual([
        503,
        { error: { code: "ASSISTANT_FULL", message: "No sandbox is free" } },
      ]);
      await running.body?.cancel();
    });

    it("a sandbox that cannot start answers 503", async () => {
      await setup([], {
        runtime: {
          start: () => Promise.reject(new SandboxError("upstream text")),
        },
      });
      const res = await turns(alice, { prompt: "a" });
      const body = await res.text();
      expect([res.status, JSON.parse(body)]).toEqual([
        503,
        {
          error: {
            code: "ASSISTANT_SANDBOX",
            message: "The sandbox did not start",
          },
        },
      ]);
      expect(body).not.toContain("upstream text");
      expect(get().log.text()).not.toContain("upstream text");
    });

    it("a dropped connection ends the run", async () => {
      const { runtime, model } = await setup([
        { hang: true },
        { text: "after" },
      ]);
      const kit = get();
      const server = serve({ fetch: kit.app.fetch, port: 0 });
      onTestFinished(() => {
        server.close();
      });
      const { port } = server.address() as AddressInfo;
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/assistant/turns`, {
        method: "POST",
        signal: ac.signal,
        body: JSON.stringify({ prompt: "a" }),
        headers: {
          ...Object.fromEntries(alice.headers),
          origin: kit.deps.config.publicUrl,
          "content-type": "application/json",
        },
      });
      expect(res.status).toBe(200);
      // Once claude waits on the model, so a live process must be ended.
      await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
        timeout: 60_000,
      });
      ac.abort();
      await vi.waitFor(() => expect(runtime.live()).toBe(0), {
        timeout: 30_000,
      });
      const next = await turns(alice, { prompt: "b" });
      expect(next.status).toBe(200);
      expect((await sseEvents(next)).at(-1)?.event).toBe("done");
    });

    const ROUTES = [
      ["GET", "/api/assistant"],
      ["POST", "/api/assistant/turns"],
      ["DELETE", "/api/assistant/session"],
      ["POST", "/api/assistant/approvals/x"],
    ] as const;

    it("a signed-out request is refused as every member route is", async () => {
      const kit = get();
      const { runtime } = await setup([]);
      const me = (await kit.request(null, "GET", "/api/me")).status;
      expect(me).toBe(401);
      for (const [method, path] of ROUTES) {
        const res = await kit.request(null, method, path, bodyFor(method));
        expect([method, res.status]).toEqual([method, me]);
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
        expect([method, res.status]).toEqual([method, me]);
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
        const res = await turns(user, { prompt: "a" });
        expect((await sseEvents(res)).at(-1)?.event).toBe("done");
      }
      const res = await kit.request(alice, "DELETE", "/api/assistant/session");
      expect(res.status).toBe(204);
      expect(runtime.stopped).toEqual([alice.id]);
    });

    it("GET /api/assistant answers available", async () => {
      const res = await get().request(alice, "GET", "/api/assistant");
      expect([res.status, await res.json()]).toEqual([
        200,
        { available: true, personalNotes: false },
      ]);
    });

    it("a turn that asks for personal notes gets none when the deployment has them off", async () => {
      const { model } = await setup([{ text: "plain" }]);
      const res = await turns(alice, { prompt: "a", personal: true });
      expect((await sseEvents(res)).at(-1)?.event).toBe("done");
      expect(offered(model)).toEqual(offeredTools(false).sort());
    });

    it("a turn streams an approval, and an allowed answer lets the write through", async () => {
      await setup([createT1("allowed.md"), { text: "ok" }]);
      const res = await turns(alice, { prompt: "a" });
      const approval = await sseUntil(res, "approval");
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
      const res = await turns(alice, { prompt: "a" });
      const approval = await sseUntil(res, "approval");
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

    it("a dropped connection refuses a waiting approval", async () => {
      const kit = get();
      const { runtime } = await setup([
        createT1("dropped.md"),
        { text: "never" },
        { text: "next" },
      ]);
      const ac = new AbortController();
      const res = await kit.app.request(
        `${kit.deps.config.publicUrl}/api/assistant/turns`,
        {
          method: "POST",
          signal: ac.signal,
          headers: {
            cookie: alice.headers.get("cookie") ?? "",
            origin: kit.deps.config.publicUrl,
            "content-type": "application/json",
          },
          body: JSON.stringify({ prompt: "a" }),
        },
      );
      await sseUntil(res, "approval");
      ac.abort();
      await vi.waitFor(() => expect(runtime.live()).toBe(0), {
        timeout: 30_000,
      });
      const next = await vi.waitFor(
        async () => {
          const r = await turns(alice, { prompt: "b" });
          expect(r.status).toBe(200);
          return r;
        },
        { timeout: 30_000 },
      );
      expect((await sseEvents(next)).at(-1)?.event).toBe("done");
      expect(await t1Paths()).not.toContain("dropped.md");
    });

    it("a waiting turn sends a keep-alive line", async () => {
      await setup([createT1("kept.md"), { text: "ok" }]);
      // Only intervals: the turn's own timeouts and the claude process keep the real clock.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const res = await turns(alice, { prompt: "a" });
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

    it("the log holds the path and no prompt", async () => {
      await setup([{ text: "logged" }]);
      const res = await turns(alice, { prompt: "promptcanary" });
      await sseEvents(res);
      const log = get().log.text();
      expect(log).toContain("/api/assistant/turns");
      expect(log).not.toContain("promptcanary");
    });
  },
  { config: { assistant: testAssistantConfig }, assistantRuntime: noRuntime },
);

forEachServerEngine(
  "assistant routes with personal notes on",
  (get) => {
    let kitPool: AssistantPool | undefined;
    beforeAll(() => {
      kitPool = get().deps.assistant;
    });
    afterAll(() => kitPool?.stopAll());
    const setup = setupOn(get);
    const personalTurn = (proto: string) => {
      const kit = get();
      return kit.app.request(
        `${kit.deps.config.publicUrl}/api/assistant/turns`,
        {
          method: "POST",
          headers: {
            cookie: kit.users.alice.headers.get("cookie") ?? "",
            origin: kit.deps.config.publicUrl,
            "content-type": "application/json",
            "x-forwarded-proto": proto,
          },
          body: JSON.stringify({ prompt: "a", personal: true }),
        },
      );
    };

    it("GET /api/assistant says whether personal notes are on", async () => {
      const res = await get().request(
        get().users.alice,
        "GET",
        "/api/assistant",
      );
      expect([res.status, await res.json()]).toEqual([
        200,
        { available: true, personalNotes: true },
      ]);
    });

    it("a turn that asks for personal notes over HTTPS is offered them", async () => {
      const { model } = await setup([{ text: "plain" }]);
      const res = await personalTurn("https");
      expect((await sseEvents(res)).at(-1)?.event).toBe("done");
      expect(offered(model)).toEqual(offeredTools(true).sort());
    });

    it("a turn that asks for personal notes over plain HTTP to a public host gets none", async () => {
      const { model } = await setup([{ text: "plain" }]);
      const res = await personalTurn("http");
      expect((await sseEvents(res)).at(-1)?.event).toBe("done");
      expect(offered(model)).toEqual(offeredTools(false).sort());
    });
  },
  {
    config: {
      publicUrl: "https://aios.example",
      assistant: { ...testAssistantConfig, personalNotes: true },
    },
    assistantRuntime: noRuntime,
  },
);

forEachServerEngine("assistant routes with the assistant off", (get) => {
  it.each([
    ["GET", "/api/assistant"],
    ["POST", "/api/assistant/turns"],
    ["DELETE", "/api/assistant/session"],
    ["POST", "/api/assistant/approvals/x"],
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

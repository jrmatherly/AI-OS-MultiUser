import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import {
  type AssistantConfig,
  createNote,
  listNotes,
  withUser,
} from "@aios/core";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { collect, localSandbox } from "../testing/assistant.js";
import { forEachServerEngine, type TestUser } from "../testing/kit.js";
import {
  type FakeTurn,
  startFakeModel,
  UPSTREAM_CANARY,
} from "../testing/model.js";
import type { Sandbox } from "./sandbox.js";
import { toolNames } from "./tools.js";
import { allowNoteTools, OFFERED_TOOLS, runTurn } from "./turn.js";

// Every test runs the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

it("the tool gate allows the three shared read tools and denies every other name", async () => {
  const decide = async (name: string) =>
    (
      await allowNoteTools(
        name,
        {},
        {
          signal: new AbortController().signal,
          toolUseID: "t",
          requestId: "r",
        },
      )
    )?.behavior;
  const reads = ["list_notes", "read_note", "search_notes"].map(
    (n) => `mcp__notes__${n}`,
  );
  for (const name of reads) expect(await decide(name)).toBe("allow");
  for (const name of [
    ...toolNames(true).filter((n) => !reads.includes(n)),
    "Bash",
    "mcp__other__x",
    "mcp__notes__write_note",
  ])
    expect(await decide(name)).toBe("deny");
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const baseCfg: AssistantConfig = {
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

forEachServerEngine("one assistant turn", (get) => {
  // Alice is an editor in t1, bob a member in t2.
  let t1Note: string;
  let t2Note: string;

  beforeAll(async () => {
    const { deps, users, teams } = get();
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

  type Opts = {
    prompt?: string;
    conversation?: string;
    cfg?: Partial<AssistantConfig>;
    signal?: AbortSignal;
  };

  const start = async (turns: FakeTurn[]) => {
    const model = await startFakeModel(turns);
    const runtime = localSandbox(model);
    const sandbox = await runtime.start(get().users.alice.id);
    onTestFinished(async () => {
      await sandbox.stop();
      await model.close();
    });
    return { model, runtime, sandbox };
  };

  const run = (sandbox: Sandbox, opts: Opts = {}) =>
    collect(
      runTurn(
        get().deps,
        { ...baseCfg, ...opts.cfg },
        sandbox,
        get().users.alice.actor,
        {
          prompt: opts.prompt ?? "hello",
          conversation: opts.conversation,
          signal: opts.signal ?? new AbortController().signal,
        },
      ),
    );

  const turn = async (turns: FakeTurn[], opts: Opts = {}) => {
    const started = await start(turns);
    return { ...started, events: await run(started.sandbox, opts) };
  };

  const readT1 = (): FakeTurn => ({
    tool: "mcp__notes__read_note",
    input: { id: t1Note },
  });

  it("a turn that reads a note streams the tool call and the answer", async () => {
    const { events, model } = await turn([
      readT1(),
      { text: "The note says quokka." },
    ]);
    expect(events).toEqual([
      { type: "tool", name: "read_note", ok: true },
      { type: "text", text: "The note says quokka." },
      { type: "done", conversation: expect.stringMatching(UUID), turns: 2 },
    ]);
    expect(JSON.stringify(model.requests[1]?.body.messages)).toContain(
      "aliceteamword",
    );
  });

  it("a refused read is a tool event with ok false, and the other team's text never reaches the model", async () => {
    const { events, model } = await turn([
      { tool: "mcp__notes__read_note", input: { id: t2Note } },
      { text: "I could not read it." },
    ]);
    expect(events[0]).toEqual({ type: "tool", name: "read_note", ok: false });
    expect(JSON.stringify(model.requests)).not.toContain("bobteamword");
  });

  it("the model is offered the placeholder and the shared note tools", async () => {
    const { model } = await turn([{ text: "hi" }]);
    expect(OFFERED_TOOLS).toEqual([
      "DeferredToolPlaceholder",
      ...toolNames(false),
    ]);
    expect(model.requests[0]?.body.tools.map((t) => t.name).sort()).toEqual(
      [...OFFERED_TOOLS].sort(),
    );
  });

  it("a scripted create_note is denied and writes no note", async () => {
    const { deps, users, teams } = get();
    const { events } = await turn([
      {
        tool: "mcp__notes__create_note",
        input: {
          scope: "team",
          teamId: teams.t1,
          path: "denied.md",
          title: "t",
          body: "b",
        },
      },
      { text: "ok" },
    ]);
    expect(events.filter((e) => e.type === "tool")).toEqual([]);
    const notes = await withUser(deps.db, users.alice.id, (trx) =>
      listNotes(trx, users.alice.actor, { scope: "team", teamId: teams.t1 }),
    );
    expect(notes.map((n) => n.path)).not.toContain("denied.md");
  });

  it("a scripted call to a tool outside the three does nothing", async () => {
    const marker = join(mkdtempSync(join(tmpdir(), "turn-")), "marker");
    const { events } = await turn([
      { tool: "Bash", input: { command: `touch ${marker}` } },
      { text: "ok" },
    ]);
    expect(existsSync(marker)).toBe(false);
    expect(events.filter((e) => e.type === "tool")).toEqual([]);
  });

  it("the process is given three variables, no key and no server path", async () => {
    const { runtime } = await turn([{ text: "hi" }]);
    expect(runtime.spawns[0]?.env).toEqual({
      CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    expect(runtime.spawns[0]?.command[0]).toBe("claude");
    expect(runtime.spawns[0]?.command.join(" ")).not.toContain(process.cwd());
  });

  it("a turn answers on a server whose platform has no bundled claude", async () => {
    // The arm64 image carries only the x64 binary package. The sandbox still runs the real one.
    const { sandbox } = await start([{ text: "hi" }]);
    const arch = Object.getOwnPropertyDescriptor(process, "arch");
    if (arch === undefined) throw new Error("process.arch is missing");
    Object.defineProperty(process, "arch", { ...arch, value: "none" });
    onTestFinished(() => {
      Object.defineProperty(process, "arch", arch);
    });
    expect(await run(sandbox)).toEqual([
      { type: "text", text: "hi" },
      { type: "done", conversation: expect.stringMatching(UUID), turns: 1 },
    ]);
  });

  it("a base URL in the configuration reaches the process", async () => {
    const modelBaseUrl = "https://models.example.com";
    const { runtime } = await turn([{ text: "hi" }], { cfg: { modelBaseUrl } });
    expect(runtime.spawns[0]?.env.ANTHROPIC_BASE_URL).toBe(modelBaseUrl);
  });

  it("a second turn with the first's conversation carries the first's messages", async () => {
    const { model, sandbox } = await start([
      { text: "first answer" },
      { text: "second answer" },
    ]);
    const first = await run(sandbox, { prompt: "firstprompt" });
    const done = first.at(-1);
    if (done?.type !== "done") throw new Error("the first turn did not end");
    const second = await run(sandbox, {
      prompt: "secondprompt",
      conversation: done.conversation,
    });
    expect(second).toEqual([
      { type: "text", text: "second answer" },
      { type: "done", conversation: done.conversation, turns: 1 },
    ]);
    const carried = JSON.stringify(model.requests[1]?.body.messages);
    expect(carried).toContain("firstprompt");
    expect(carried).toContain("first answer");
  });

  it.each([401, 429, 500] as const)(
    "a failing model (%i) ends the turn with MODEL",
    async (status) => {
      const { events } = await turn([{ status }], { prompt: "promptcanary" });
      expect(events).toEqual([{ type: "error", code: "MODEL" }]);
      const log = get().log.text();
      expect(log).toContain("assistant turn failed: MODEL");
      expect(log).not.toMatch(/promptcanary|test-key/);
      expect(log).not.toContain(UPSTREAM_CANARY);
      expect(JSON.stringify(events)).not.toContain(UPSTREAM_CANARY);
    },
  );

  it("a turn past its deadline ends with TIMEOUT and the process", async () => {
    const { events, runtime } = await turn([{ hang: true }], {
      cfg: { turnSeconds: 2 },
    });
    expect(events).toEqual([{ type: "error", code: "TIMEOUT" }]);
    await vi.waitFor(() => expect(runtime.live()).toBe(0), { timeout: 30_000 });
  });

  it("an aborted signal ends the turn with STOPPED and the process", async () => {
    const { model, runtime, sandbox } = await start([{ hang: true }]);
    const stop = new AbortController();
    const events = run(sandbox, { signal: stop.signal });
    // Abort once claude is waiting on the model, so a live process must be killed.
    await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
      timeout: 60_000,
    });
    expect(runtime.live()).toBe(1);
    stop.abort();
    expect(await events).toEqual([{ type: "error", code: "STOPPED" }]);
    await vi.waitFor(() => expect(runtime.live()).toBe(0), { timeout: 30_000 });
  });

  it("a process that cannot start ends the turn with SANDBOX", async () => {
    const dead: Sandbox = {
      spawn: () => ({
        stdin: new PassThrough(),
        stdout: Readable.from([]),
        exit: Promise.resolve(1),
        kill: () => {},
      }),
      stop: async () => {},
    };
    expect(await run(dead)).toEqual([{ type: "error", code: "SANDBOX" }]);
    expect(get().log.text()).toContain("assistant turn failed: SANDBOX");
  });

  it("a turn that reaches the turn limit ends with MODEL", async () => {
    const { events, model } = await turn(Array.from({ length: 21 }, readT1));
    expect(events.at(-1)).toEqual({ type: "error", code: "MODEL" });
    expect(model.requests).toHaveLength(20);
  });
});

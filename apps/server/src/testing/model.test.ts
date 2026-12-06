import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, vi } from "vitest";
import { localSandbox, sseEvents, sseUntil } from "./assistant.js";
import { type FakeModel, startFakeModel, UPSTREAM_CANARY } from "./model.js";

// Most tests run the real `claude` binary.
vi.setConfig({ testTimeout: 120_000 });

const file = join(mkdtempSync(join(tmpdir(), "model-")), "a.txt");
writeFileSync(file, "contents of a\n");

const run = async (model: FakeModel, prompt: string) => {
  const sandbox = await localSandbox(model).start("u1");
  const p = sandbox.spawn(
    // Read asks permission outside the working folder, and -p cannot grant it.
    [
      "claude",
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--add-dir",
      dirname(file),
    ],
    { env: {} },
  );
  p.stdin.end();
  const out = await text(p.stdout);
  const code = await p.exit;
  await sandbox.stop();
  return { out, code };
};

const post = (model: FakeModel, body: unknown) =>
  fetch(`${model.url}/v1/messages`, {
    method: "POST",
    body: JSON.stringify(body),
  });

it("a scripted tool turn reaches claude, and the main calls are recorded", async () => {
  const model = await startFakeModel([
    { tool: "Read", input: { file_path: file } },
    { text: "done reading" },
  ]);
  const { out, code } = await run(model, "read it");
  await model.close();
  expect(code).toBe(0);
  expect(out).toContain("done reading");
  expect(model.requests).toHaveLength(2);
  expect(JSON.stringify(model.requests[1]?.body.messages)).toContain(
    "contents of a",
  );
});

it("a scripted 429 fails the run, and its body carries the canary", async () => {
  const model = await startFakeModel([{ status: 429 }]);
  expect((await run(model, "hi")).code).not.toBe(0);
  const again = await post(model, { tools: [{ name: "x" }], messages: [] });
  expect(await again.text()).toContain(UPSTREAM_CANARY);
  await model.close();
});

it("a call that offers no tools gets ok and uses up no turn", async () => {
  const model = await startFakeModel([{ text: "first turn" }]);
  for (const _ of [1, 2]) {
    const side = await sseEvents(
      await post(model, { tools: [], messages: [] }),
    );
    expect(JSON.stringify(side)).toContain('"ok"');
  }
  const main = await sseEvents(
    await post(model, { tools: [{ name: "x" }], messages: [] }),
  );
  await model.close();
  expect(main.map((e) => e.event)).toEqual([
    "message_start",
    "content_block_start",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ]);
  expect(JSON.stringify(main)).toContain("first turn");
  expect(model.requests).toHaveLength(1);
});

it("script replaces the turns and forgets the requests, and a delayed turn waits", async () => {
  const model = await startFakeModel([{ text: "old" }]);
  const call = () => post(model, { tools: [{ name: "x" }], messages: [] });
  await sseEvents(await call());
  model.script([{ text: "new", delayMs: 300 }]);
  expect(model.requests).toHaveLength(0);
  const begun = Date.now();
  const res = await call();
  const waited = Date.now() - begun;
  const events = await sseEvents(res);
  await model.close();
  expect(waited).toBeGreaterThanOrEqual(290);
  expect(JSON.stringify(events)).toContain('"new"');
  expect(model.requests).toHaveLength(1);
});

const usageOf = async (res: Response) => {
  const events = await sseEvents(res);
  const data = (name: string) =>
    events.find((e) => e.event === name)?.data as {
      message?: { usage: object };
      usage?: object;
    };
  return {
    start: data("message_start").message?.usage,
    delta: data("message_delta").usage,
  };
};

it("a scripted turn reports the usage it was given, a turn with none reports 1 and 1, and a side call reports none", async () => {
  const model = await startFakeModel([
    {
      text: "a",
      usage: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 },
    },
    { tool: "x", input: {}, usage: { input: 5, output: 6 } },
    { text: "b" },
  ]);
  const main = () => post(model, { tools: [{ name: "x" }], messages: [] });
  const side = await usageOf(await post(model, { tools: [], messages: [] }));
  const scripted = await usageOf(await main());
  const tool = await usageOf(await main());
  const none = await usageOf(await main());
  await model.close();
  expect(scripted).toEqual({
    start: {
      input_tokens: 10,
      cache_creation_input_tokens: 40,
      cache_read_input_tokens: 30,
      output_tokens: 1,
    },
    delta: { output_tokens: 20 },
  });
  expect(tool).toEqual({
    start: {
      input_tokens: 5,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 1,
    },
    delta: { output_tokens: 6 },
  });
  expect(none).toEqual({
    start: {
      input_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 1,
    },
    delta: { output_tokens: 1 },
  });
  expect(side).toEqual({
    start: {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 0,
    },
    delta: { output_tokens: 0 },
  });
});

it("a gap holds the rest of the answer back", async () => {
  const model = await startFakeModel([{ text: "late", gapMs: 400 }]);
  const begun = Date.now();
  const res = await post(model, { tools: [{ name: "x" }], messages: [] });
  const start = await sseUntil(res, "message_start");
  const first = Date.now() - begun;
  const rest = await start.rest();
  const last = Date.now() - begun;
  await model.close();
  expect(first).toBeLessThan(300);
  expect(last).toBeGreaterThanOrEqual(390);
  expect(rest.at(-1)?.event).toBe("message_stop");
  expect(JSON.stringify(rest)).toContain('"late"');
});

it("open counts a hung answer until its connection closes", async () => {
  const model = await startFakeModel([
    { text: "done" },
    { hang: true, usage: { input: 7, output: 2, cacheRead: 3 } },
  ]);
  const main = (signal?: AbortSignal) =>
    fetch(`${model.url}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ tools: [{ name: "x" }], messages: [] }),
      signal,
    });
  await sseEvents(await main());
  expect(model.open()).toBe(0);
  const abort = new AbortController();
  const start = await sseUntil(await main(abort.signal), "message_start");
  expect(start.data).toMatchObject({
    message: { usage: { input_tokens: 7, cache_read_input_tokens: 3 } },
  });
  expect(model.open()).toBe(1);
  abort.abort();
  await vi.waitFor(() => expect(model.open()).toBe(0));
  await model.close();
});

it("a path other than POST /v1/messages answers 404", async () => {
  const model = await startFakeModel([{ text: "unused" }]);
  const head = await fetch(`${model.url}/api/hello`, { method: "HEAD" });
  const models = await fetch(`${model.url}/v1/models`);
  await model.close();
  expect([head.status, models.status]).toEqual([404, 404]);
  expect(model.requests).toHaveLength(0);
});

it("stop kills a child that is still waiting on the model, and is safe twice", async () => {
  const model = await startFakeModel([{ hang: true }]);
  const runtime = localSandbox(model);
  const sandbox = await runtime.start("u1");
  const p = sandbox.spawn(["claude", "-p", "hi"], { env: {} });
  p.stdin.end();
  await vi.waitFor(() => expect(model.requests).toHaveLength(1), {
    timeout: 60_000,
  });
  expect(runtime.live()).toBe(1);
  await sandbox.stop();
  await sandbox.stop();
  expect(await p.exit).not.toBe(0);
  expect(runtime.live()).toBe(0);
  expect([runtime.started, runtime.stopped]).toEqual([["u1"], ["u1"]]);
  expect(runtime.spawns[0]?.command).toEqual(["claude", "-p", "hi"]);
  await model.close();
});

it("spawns in one sandbox share HOME and working folder, and stop removes them", async () => {
  const where = { tool: "Bash", input: { command: 'echo "$HOME|$(pwd)"' } };
  const model = await startFakeModel([
    where,
    { text: "1" },
    where,
    { text: "2" },
  ]);
  const sandbox = await localSandbox(model).start("u1");
  for (const _ of [1, 2]) {
    const p = sandbox.spawn(
      ["claude", "-p", "where", "--allowedTools", "Bash"],
      { env: {} },
    );
    p.stdin.end();
    expect(await p.exit).toBe(0);
  }
  await model.close();
  // The tool result is the last entry of the call after each tool turn.
  const [first, second] = [1, 3].map((i) => {
    const m = JSON.stringify(model.requests[i]?.body.messages.at(-1));
    return /"content":"([^"|]+)\|([^"]+)"/.exec(m)?.slice(1);
  });
  expect(first).toHaveLength(2);
  expect(second).toEqual(first);
  expect(first?.map((path) => existsSync(path))).toEqual([true, true]);
  await sandbox.stop();
  expect(first?.map((path) => existsSync(path))).toEqual([false, false]);
});

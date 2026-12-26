import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BETAS, createMeter, type Meter } from "../assistant/meter.js";
import {
  type Sandbox,
  SandboxError,
  type SandboxRuntime,
} from "../assistant/sandbox.js";
import type { ServerDeps } from "../deps.js";
import type { FakeModel } from "./model.js";

/** The `claude` the Agent SDK bundles for this platform: require.resolve of `@anthropic-ai/claude-agent-sdk-<platform>-<arch>/claude`. */
export function claudeBinary(): string {
  // The platform package is the SDK's optional dependency, so resolve it from the SDK.
  const require = createRequire(
    import.meta.resolve("@anthropic-ai/claude-agent-sdk"),
  );
  return require.resolve(
    `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/claude`,
  );
}

/** 32 characters or more. What the local sandbox gives claude as ANTHROPIC_API_KEY. */
export const TEST_METER_KEY = "test-meter-key-".padEnd(32, "0");
/** The organization's model key a test meter sends to the fake. */
export const TEST_MODEL_KEY = "test-model-key";

const BETA_DROP = "assistant: anthropic-beta values not forwarded";
/** The drop lines this file's test meters logged. The kit's `afterAll` fails the file when any is here. */
export const droppedBetas: string[] = [];

/** A meter listening on 127.0.0.1 in front of `model`, with TEST_METER_KEY and BETAS, and the address to put in a test's `meterUrl`. */
export async function testMeter(
  deps: Pick<ServerDeps, "db" | "log" | "now">,
  model: { url: string },
): Promise<Meter & { url: string }> {
  const log = (line: string) => {
    if (line.startsWith(BETA_DROP)) droppedBetas.push(line);
    deps.log(line);
  };
  const meter = createMeter(
    { db: deps.db, now: () => deps.now(), log },
    {
      upstream: model.url,
      modelKey: TEST_MODEL_KEY,
      meterKey: TEST_METER_KEY,
      betas: BETAS,
    },
  );
  const port = await meter.listen(0, "127.0.0.1");
  return { ...meter, url: `http://127.0.0.1:${port}` };
}

/** For a hand-built sandbox that runs no skill. */
export const inert: Pick<Sandbox, "ready" | "place" | "log"> = {
  ready: async () => {},
  place: async () => {
    throw new SandboxError("this sandbox places nothing");
  },
  async *log() {},
};

/** Runs `claude` as a child process with a temporary HOME and ANTHROPIC_API_KEY=TEST_METER_KEY. ANTHROPIC_BASE_URL is the turn's, or the fake's when the turn gives none. */
export function localSandbox(model: FakeModel): SandboxRuntime & {
  started: string[]; // user ids, in order
  stopped: string[];
  spawns: { command: string[]; env: Record<string, string> }[];
  /** One entry per `place`, with `dir` the path it resolved with. */
  placed: {
    userId: string;
    name: string;
    dir: string;
    files: Record<string, string>;
  }[];
  /** One entry per start, with the sandbox's HOME and working folder. */
  roots: { userId: string; home: string; work: string }[];
  live(): number; // child processes still running
} {
  const started: string[] = [];
  const stopped: string[] = [];
  const spawns: { command: string[]; env: Record<string, string> }[] = [];
  const placed: {
    userId: string;
    name: string;
    dir: string;
    files: Record<string, string>;
  }[] = [];
  const roots: { userId: string; home: string; work: string }[] = [];
  const children = new Set<ChildProcess>();
  const binary = claudeBinary();
  return {
    started,
    stopped,
    spawns,
    placed,
    roots,
    live: () => children.size,
    async start(userId) {
      started.push(userId);
      // One HOME and one working folder for the sandbox's life, so a later
      // spawn can resume a conversation an earlier one saved.
      const root = mkdtempSync(join(tmpdir(), "sbx-"));
      const home = join(root, "home");
      const work = join(root, "work");
      mkdirSync(home);
      mkdirSync(work);
      roots.push({ userId, home, work });
      const own = new Set<ChildProcess>();
      const exits = new Set<Promise<number>>();
      let stopping: Promise<void> | undefined;
      return {
        ready: async () => {},
        spawn(command, opts) {
          spawns.push({ command, env: opts.env });
          const child = spawn(binary, command.slice(1), {
            cwd: work,
            // Nothing from this process's env, so a real key or config never reaches the child.
            env: {
              ...opts.env,
              HOME: home,
              PATH: process.env.PATH ?? "",
              TMPDIR: tmpdir(),
              ANTHROPIC_BASE_URL: opts.env.ANTHROPIC_BASE_URL ?? model.url,
              ANTHROPIC_API_KEY: TEST_METER_KEY,
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            },
            signal: opts.signal,
            // claude's SIGTERM handler lets its loop call the model once more.
            killSignal: "SIGKILL",
          });
          children.add(child);
          own.add(child);
          child.on("error", () => {}); // a spawn failure or an abort; "close" still follows
          const exit = new Promise<number>((resolve) =>
            child.on("close", (code) => {
              children.delete(child);
              resolve(code ?? 1);
            }),
          );
          exits.add(exit);
          // spawn() without stdio options always opens both pipes.
          return {
            stdin: child.stdin as NonNullable<typeof child.stdin>,
            stdout: child.stdout as NonNullable<typeof child.stdout>,
            exit,
            kill: () => child.kill("SIGKILL"),
          };
        },
        async place(name, files) {
          const skills = join(root, "skills");
          rmSync(skills, { recursive: true, force: true });
          const dir = join(skills, name);
          mkdirSync(dir, { recursive: true });
          for (const [file, text] of Object.entries(files)) {
            mkdirSync(dirname(join(dir, file)), { recursive: true });
            writeFileSync(join(dir, file), text);
          }
          placed.push({ userId, name, dir, files });
          return dir;
        },
        async *log() {},
        stop() {
          stopping ??= (async () => {
            stopped.push(userId);
            for (const child of own) child.kill();
            await Promise.all(exits);
            rmSync(root, { recursive: true, force: true });
          })();
          return stopping;
        },
      };
    },
  };
}

export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const item of it) all.push(item);
  return all;
}

/** `id` is undefined for an event sent with no id. */
type SseEvent = { event: string; data: unknown; id?: string };

/** One event block, or undefined for a block with no data, such as a keep-alive comment. */
const parseEvent = (chunk: string): SseEvent | undefined => {
  if (!/^data:/m.test(chunk)) return undefined;
  const field = (name: string) =>
    chunk
      .split("\n")
      .filter((line) => line.startsWith(`${name}:`))
      .map((line) => line.slice(name.length + 1).trimStart())
      .join("\n");
  return {
    event: field("event") || "message",
    data: JSON.parse(field("data")),
    id: field("id") || undefined,
  };
};

/** Reads a text/event-stream response to its end. */
export async function sseEvents(res: Response): Promise<SseEvent[]> {
  return (await res.text())
    .split("\n\n")
    .flatMap((chunk) => parseEvent(chunk) ?? []);
}

/** Reads a text/event-stream response as it arrives, up to the first event of that name; `rest()` reads to the end. */
export async function sseUntil(
  res: Response,
  event: string,
): Promise<SseEvent & { rest(): Promise<SseEvent[]> }> {
  const reader = (res.body as ReadableStream<Uint8Array>)
    .pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = "";
  const next = async (): Promise<SseEvent | undefined> => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end >= 0) {
        const e = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (e) return e;
        continue;
      }
      const { done, value } = await reader.read();
      if (done) return parseEvent(buffer);
      buffer += value;
    }
  };
  for (;;) {
    const e = await next();
    if (e === undefined) throw new Error(`the stream ended before ${event}`);
    if (e.event === event) {
      return {
        ...e,
        async rest() {
          const all: SseEvent[] = [];
          for (let r = await next(); r !== undefined; r = await next())
            all.push(r);
          return all;
        },
      };
    }
  }
}

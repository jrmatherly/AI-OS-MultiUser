import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type Actor,
  type AssistantConfig,
  approveSkill,
  createNote,
  getNote,
  listNotes,
  submitSkill,
  withUser,
} from "@aios/core";
import type { EngineCtx } from "@aios/core/testing";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { startStandalone } from "../standalone.js";
import {
  claudeBinary,
  collect,
  TEST_METER_KEY,
  TEST_MODEL_KEY,
} from "../testing/assistant.js";
import {
  type Kit,
  makeKit,
  openMigrated,
  schemaConfig,
} from "../testing/kit.js";
import { memoryDisk } from "../testing/memory-disk.js";
import { type FakeModel, startFakeModel } from "../testing/model.js";
import { connects, freePort } from "../testing/ports.js";
import { AssistantCheckError, macRuntime } from "./mac.js";
import { type Sandbox, SandboxError } from "./sandbox.js";
import type { AssistantEvent } from "./turn.js";

vi.setConfig({ testTimeout: 120_000 });

type Command = [file: string, args: string[]];

/** Changes a command of `check`, as another macOS would. */
const other = vi.hoisted(() => ({
  macOS: undefined as ((file: string, args: string[]) => Command) | undefined,
}));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    execFile: (file: string, args: string[], ...rest: unknown[]) => {
      const [f, a] =
        file === "/usr/bin/sandbox-exec" && other.macOS
          ? other.macOS(file, args)
          : [file, args];
      return (real.execFile as (...all: unknown[]) => unknown)(f, a, ...rest);
    },
  };
});

const lines: string[] = [];
const log = (line: string) => {
  lines.push(line);
};
/** The lines logged since the call before. */
const logged = () => lines.splice(0);

const ended = async (file: string, args: string[], input?: string) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = execFile(file, args, { timeout: 20_000 }, (e, out) =>
      resolve({ code: e ? ((e.code as unknown as number) ?? null) : 0, out }),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });

/** An HTTP listener that counts what reaches it. */
async function listener() {
  const got = { port: 0, hits: 0 };
  const server = createServer((_req, res) => res.end("hit"));
  server.on("connection", () => {
    got.hits += 1;
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  got.port = (server.address() as AddressInfo).port;
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return got;
}

/** The processes `parent` started whose command holds `text`, by pid. */
const children = (text: string, parent = process.pid) =>
  execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => Number(m?.[2]) === parent && m?.[3]?.includes(text))
    .map((m) => Number(m?.[1]));

/** A server that runs /bin/sleep in a sandbox on the disk argv[2], until it is killed. Node reads the sources as they are. */
const SERVER = `
import { registerHooks } from "node:module";
registerHooks({ resolve: (name, ctx, next) => next(name.startsWith(".") && ctx.parentURL.endsWith(".ts") ? name.replace(/js$/, "ts") : name, ctx) });
const { macRuntime } = await import(process.argv[1]);
const runtime = macRuntime({ program: "/bin/sleep", dir: process.argv[2], meterKey: "k", log() {} });
const sandbox = await runtime.start("user-1");
sandbox.spawn(["claude", "60"], { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" } });
process.stdout.write("up");
`;

const CURL = ["-q", "-s", "-m", "10"];

it("off macOS the check is refused before it runs anything", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  if (platform === undefined) throw new Error("process.platform is missing");
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", platform);
  });
  const runtime = macRuntime({
    program: "/opt/claude",
    dir: tmpdir(),
    meterKey: TEST_METER_KEY,
    log,
  });
  const refused = runtime.check();
  await expect(refused).rejects.toBeInstanceOf(AssistantCheckError);
  await expect(refused).rejects.toHaveProperty("name", "AssistantCheckError");
  expect(logged()).toEqual(["assistant: sandbox check failed: platform"]);
});

describe.skipIf(process.platform !== "darwin")("on a Mac", () => {
  let disk: Awaited<ReturnType<typeof memoryDisk>>;
  beforeAll(async () => {
    disk = await memoryDisk();
  });
  afterAll(() => disk?.eject());

  const runtimeFor = (program: string, dir = disk.at) =>
    macRuntime({ program, dir, meterKey: TEST_METER_KEY, log });
  /** The one folder on the disk that was not there before, which is the sandbox's own. */
  const startFor = async (program: string, dir = disk.at) => {
    const before = new Set(readdirSync(dir));
    const sandbox = await runtimeFor(program, dir).start("user-1");
    onTestFinished(() => sandbox.stop().catch(() => {}));
    const made = readdirSync(dir).filter(
      (n) => !before.has(n) && !n.startsWith("."),
    );
    expect(made).toHaveLength(1);
    return { sandbox, root: join(dir, made[0] as string) };
  };
  const running = (sandbox: Sandbox, args: string[], port = 1) =>
    sandbox.spawn(["claude", ...args], {
      env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` },
    });
  const finish = async (proc: ReturnType<Sandbox["spawn"]>, input?: string) => {
    proc.stdin.end(input);
    let out = "";
    for await (const chunk of proc.stdout) out += chunk;
    return { code: await proc.exit, out };
  };
  /** Runs `program` in a new sandbox whose meter's port is `port`, as a turn runs claude. */
  const boxed = async (
    program: string,
    args: string[],
    { port, input }: { port?: number; input?: string } = {},
  ) => {
    const { sandbox } = await startFor(program);
    return finish(running(sandbox, args, port), input);
  };

  describe("the profile", () => {
    it("a program reads and writes its own folder", async () => {
      const cat = await startFor("/bin/cat");
      const own = join(cat.root, "work", "own");
      writeFileSync(own, "its own");
      expect(await finish(running(cat.sandbox, [own]))).toEqual({
        code: 0,
        out: "its own",
      });
      const touch = await startFor("/usr/bin/touch");
      const made = join(touch.root, "home", "made");
      expect((await finish(running(touch.sandbox, [made]))).code).toBe(0);
      expect(existsSync(made)).toBe(true);
    });

    it("it reaches the meter's port, and is refused another one", async () => {
      const meter = await listener();
      const wrong = await listener();
      const args = (port: number) => [...CURL, `http://127.0.0.1:${port}/`];
      const port = meter.port;
      expect(await boxed("/usr/bin/curl", args(port), { port })).toEqual({
        code: 0,
        out: "hit",
      });
      expect(await boxed("/usr/bin/curl", args(wrong.port), { port })).toEqual({
        code: 7,
        out: "",
      });
      expect(wrong.hits).toBe(0);
      expect(await ended("/usr/bin/curl", args(wrong.port))).toEqual({
        code: 0,
        out: "hit",
      });
    });

    it("it is refused UDP to the meter's port", async () => {
      const { port } = await listener();
      let got = 0;
      const udp = createSocket("udp4", () => {
        got += 1;
      });
      await new Promise<void>((r) => udp.bind(port, "127.0.0.1", r));
      onTestFinished(() => void udp.close());
      const args = ["-u", "-w", "1", "127.0.0.1", String(port)];
      await boxed("/usr/bin/nc", args, { port, input: "x" });
      expect(got).toBe(0);
      await ended("/usr/bin/nc", args, "x");
      await vi.waitFor(() => expect(got).toBe(1));
    });

    it("it is refused an address on the internet", async () => {
      // The same port as the meter's, so that the address alone is refused.
      const args = [...CURL, "-o", "/dev/null", "http://1.1.1.1:443/"];
      expect((await boxed("/usr/bin/curl", args, { port: 443 })).code).toBe(7);
      expect((await ended("/usr/bin/curl", args)).code).toBe(0);
    });

    it("it is refused a file in the home folder, and a write beside its own", async () => {
      // This checkout is in the home folder, here and on GitHub's runner.
      const file = import.meta.filename;
      expect(await boxed("/bin/cat", [file])).toEqual({ code: 1, out: "" });
      expect((await ended("/bin/cat", [file])).code).toBe(0);
      const beside = join(disk.at, `beside-${randomUUID()}`);
      expect((await boxed("/usr/bin/touch", [beside])).code).toBe(1);
      expect(existsSync(beside)).toBe(false);
      expect((await ended("/usr/bin/touch", [beside])).code).toBe(0);
      expect(existsSync(beside)).toBe(true);
    });

    it("it is refused another person's sandbox", async () => {
      const { root } = await startFor("/bin/cat");
      const file = join(root, "work", "theirs");
      writeFileSync(file, "theirs");
      expect(await boxed("/bin/cat", [file])).toEqual({ code: 1, out: "" });
      expect((await ended("/bin/cat", [file])).out).toBe("theirs");
    });

    it("it may not listen", async () => {
      const { port } = await listener();
      const free = await freePort();
      const args = ["-l", "127.0.0.1", String(free)];
      expect((await boxed("/usr/bin/nc", args, { port })).code).toBe(1);
      const control = spawn("/usr/bin/nc", args, { stdio: "ignore" });
      onTestFinished(() => void control.kill("SIGKILL"));
      await vi.waitFor(async () => expect(await connects(free)).toBe(true), {
        timeout: 10_000,
      });
    });

    it("it may start no other program, and no child process", async () => {
      const other = ["/usr/bin/true"];
      expect((await boxed("/usr/bin/env", other)).code).toBe(126);
      expect((await ended("/usr/bin/env", other)).code).toBe(0);
      const child = ["-c", "(echo child); echo shell"];
      expect((await boxed("/bin/bash", child)).out).not.toContain("child");
      expect((await ended("/bin/bash", child)).out).toBe("child\nshell\n");
      expect((await boxed("/bin/bash", ["-c", "echo shell"])).out).toBe(
        "shell\n",
      );
    });

    it("it cannot read the environment of the person's other programs", async () => {
      const dir = mkdtempSync(join(realpathSync(tmpdir()), "procargs-"));
      const reader = join(dir, "procargs");
      const source = join(
        import.meta.dirname,
        "../../../../docs/superpowers/research/phase-5/scripts/mac/seatbelt/procargs.c",
      );
      execFileSync("/usr/bin/cc", ["-o", reader, source]);
      // Node and not a program of Apple's, whose environment macOS hides by itself.
      const target = spawn(
        process.execPath,
        ["-e", "process.stdout.write('up'); setInterval(() => {}, 1000)"],
        { env: { CANARYPROBE: "1" }, stdio: ["ignore", "pipe", "ignore"] },
      );
      onTestFinished(() => void target.kill("SIGKILL"));
      await new Promise((r) => target.stdout.once("data", r));
      const args = [String(target.pid)];
      expect((await ended(reader, args)).out).toContain("canary=1");
      const { out } = await boxed(reader, args);
      expect(out).toContain("canary=0");
      // It ran to its end, and what claude asks of the system is open.
      expect(out).toContain("ncpu r=0");
    });
  });

  describe("the sandbox", () => {
    it("its folders are the person's alone, and its environment holds nothing of the server's", async () => {
      vi.stubEnv("AIOS_CANARY", "canary");
      onTestFinished(() => void vi.unstubAllEnvs());
      const { sandbox, root } = await startFor("/usr/bin/env");
      expect(statSync(root).mode & 0o777).toBe(0o700);
      const { out } = await finish(running(sandbox, [], 4321));
      const vars = Object.fromEntries(
        out
          .trim()
          .split("\n")
          .map((l) => l.split(/=(.*)/s).slice(0, 2)),
      );
      expect(vars).toEqual({
        ANTHROPIC_BASE_URL: "http://127.0.0.1:4321",
        ANTHROPIC_API_KEY: TEST_METER_KEY,
        HOME: join(root, "home"),
        TMPDIR: root,
        CLAUDE_CODE_TMPDIR: root,
        PATH: "/usr/bin:/bin",
      });
    });

    it("without the meter's port nothing is started", async () => {
      const { sandbox, root } = await startFor("/usr/bin/touch");
      const made = join(root, "work", "made");
      for (const env of [
        {},
        { ANTHROPIC_BASE_URL: "http://127.0.0.1" },
        { ANTHROPIC_BASE_URL: "canary" },
      ] as Record<string, string>[]) {
        logged();
        const proc = sandbox.spawn(["claude", made], { env });
        expect(await finish(proc, "x")).toEqual({ code: 1, out: "" });
        expect(logged()).toEqual(["assistant: claude not started: PORT"]);
      }
      expect(existsSync(made)).toBe(false);
    });

    it("a program that is not there is not started, and one that went since fails by code", async () => {
      logged();
      await expect(
        runtimeFor("/opt/no-such-claude").start("user-1"),
      ).rejects.toBeInstanceOf(SandboxError);
      expect(logged()).toEqual(["assistant: sandbox start failed: ENOENT"]);
      const program = join(mkdtempSync(join(tmpdir(), "prog-")), "claude");
      writeFileSync(program, "");
      const { sandbox } = await startFor(program);
      expect((await finish(running(sandbox, []))).code).toBe(71);
      expect(logged()).toEqual(["assistant: claude ended: 71"]);
    });

    it("a folder that went gives an exit and one line, and no error of the process", async () => {
      const { sandbox, root } = await startFor("/bin/cat");
      execFileSync("/bin/rm", ["-r", join(root, "work")]);
      logged();
      expect((await finish(running(sandbox, []), "x")).code).not.toBe(0);
      expect(logged()).toEqual(["assistant: claude not started: ENOENT"]);
    });

    it("writes to a program that has ended do not end the server", async () => {
      const { sandbox } = await startFor("/usr/bin/true");
      const thrown: unknown[] = [];
      const onThrown = (e: unknown) => thrown.push(e);
      process.prependListener("uncaughtException", onThrown);
      onTestFinished(() => void process.off("uncaughtException", onThrown));
      const proc = running(sandbox, []);
      // More than a pipe holds, so a part is still waiting when the reader goes.
      for (let i = 0; i < 8; i++) proc.stdin.write("x".repeat(256 * 1024));
      expect(await proc.exit).toBe(0);
      proc.stdin.write("x");
      await new Promise((r) => setTimeout(r, 200));
      expect(thrown).toEqual([]);
    });

    it("a program that something else kills is logged by its signal, and one we stop is not", async () => {
      const { sandbox } = await startFor("/bin/cat");
      const one = running(sandbox, []);
      await vi.waitFor(() => expect(children("/bin/cat")).toHaveLength(1));
      logged();
      process.kill(children("/bin/cat")[0] as number, "SIGABRT");
      expect(await one.exit).toBe(1);
      expect(logged()).toEqual(["assistant: claude ended: SIGABRT"]);
      const abort = new AbortController();
      const two = sandbox.spawn(["claude"], {
        env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" },
        signal: abort.signal,
      });
      abort.abort();
      await two.exit;
      const three = running(sandbox, []);
      three.kill();
      await three.exit;
      expect(logged()).toEqual([]);
    });

    it("a server that is killed takes its program with it", async () => {
      const own = await memoryDisk();
      onTestFinished(() => own.eject());
      const server = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          SERVER,
          join(import.meta.dirname, "mac.ts"),
          own.at,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      onTestFinished(() => void server.kill("SIGKILL"));
      await new Promise((resolve, reject) => {
        server.stdout.once("data", resolve);
        server.once("exit", () => reject(new Error("the server ended")));
      });
      const [pid] = children("/bin/sleep", server.pid);
      if (pid === undefined) throw new Error("the program did not start");
      const alive = () => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      };
      onTestFinished(() => void (alive() && process.kill(pid, "SIGKILL")));
      expect(alive()).toBe(true);
      server.kill("SIGKILL");
      await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 10_000 });
    });

    it("stop ends the program at once, removes the folder, and lets nothing start after", async () => {
      const { sandbox, root } = await startFor("/bin/cat");
      const proc = running(sandbox, []);
      await vi.waitFor(() => expect(children("/bin/cat")).toHaveLength(1));
      await sandbox.stop();
      expect(await proc.exit).toBe(1);
      expect(children("/bin/cat")).toEqual([]);
      await vi.waitFor(() => expect(children("/bin/sh")).toEqual([]));
      expect(existsSync(root)).toBe(false);
      await sandbox.stop();
      expect((await finish(running(sandbox, []))).code).toBe(1);
      expect(existsSync(root)).toBe(false);
    });

    it("place replaces the skills, and refuses a path that leaves the folder", async () => {
      const { sandbox } = await startFor("/bin/cat");
      const first = await sandbox.place("one", { "a/b.md": "text" });
      expect(readFileSync(join(first, "a/b.md"), "utf8")).toBe("text");
      const second = await sandbox.place("two", { "c.md": "other" });
      expect(readdirSync(dirname(second))).toEqual(["two"]);
      for (const [name, file] of [
        ["../up", "a"],
        ["one", "../a"],
        ["one", "/a"],
      ] as const) {
        await expect(sandbox.place(name, { [file]: "x" })).rejects.toThrow(
          SandboxError,
        );
      }
    });

    it("an aborted start leaves no folder", async () => {
      const before = readdirSync(disk.at);
      logged();
      await expect(
        runtimeFor("/bin/cat").start("user-1", AbortSignal.abort()),
      ).rejects.toBeInstanceOf(SandboxError);
      expect(readdirSync(disk.at)).toEqual(before);
      expect(logged()).toEqual([]);
    });

    it("an ejected disk and an empty one in its place are both refused, and nothing is written to the real disk", async () => {
      const gone = await memoryDisk();
      onTestFinished(() => gone.eject());
      const runtime = runtimeFor("/bin/cat", gone.at);
      const { sandbox, root } = await startFor("/bin/cat", gone.at);
      const never = new AbortController().signal;
      await sandbox.ready(never);
      await gone.eject();
      mkdirSync(gone.at, { recursive: true });
      await expect(sandbox.ready(never)).rejects.toBeInstanceOf(SandboxError);
      await sandbox.ready(AbortSignal.abort());
      await expect(sandbox.place("one", { a: "x" })).rejects.toThrow(
        SandboxError,
      );
      logged();
      await expect(runtime.start("user-1")).rejects.toBeInstanceOf(
        SandboxError,
      );
      await expect(runtime.check()).rejects.toBeInstanceOf(AssistantCheckError);
      expect(logged()).toEqual([
        "assistant: sandbox start failed: NOT_MOUNTED",
        "assistant: sandbox check failed: NOT_MOUNTED",
      ]);
      expect(readdirSync(gone.at)).toEqual([]);
      // Its folder made again on the real disk is no sandbox either.
      mkdirSync(root);
      await expect(sandbox.ready(never)).rejects.toBeInstanceOf(SandboxError);
      execFileSync("/bin/rmdir", [root]);
      await gone.mount();
      await expect(sandbox.ready(never)).rejects.toBeInstanceOf(SandboxError);
      await (await runtime.start("user-1")).stop();
    });
  });

  describe("the check", () => {
    const checked = async (macOS?: typeof other.macOS) => {
      other.macOS = macOS;
      onTestFinished(() => {
        other.macOS = undefined;
      });
      logged();
      const before = readdirSync(disk.at);
      const result = await runtimeFor("/bin/cat")
        .check()
        .then(
          () => "holds",
          (e: unknown) => (e as Error).name,
        );
      expect(readdirSync(disk.at)).toEqual(before);
      return [result, ...logged()];
    };
    const failed = (step: string) => [
      "AssistantCheckError",
      `assistant: sandbox check failed: ${step}`,
    ];
    const loosened = (rule: string) => (file: string, args: string[]) =>
      [file, args.with(1, `${args[1]}\n${rule}`)] as Command;

    it("it passes on this Mac, and leaves nothing behind", async () => {
      expect(await checked()).toEqual(["holds"]);
    });

    it("a macOS that enforces nothing, or files alone, or ports alone, is refused", async () => {
      // sandbox-exec's own arguments are the profile's two and the three values', which are two each.
      expect(
        await checked((_file, args) => [args[8] as string, args.slice(9)]),
      ).toEqual(failed("another file 0"));
      expect(await checked(loosened("(allow file-read*)"))).toEqual(
        failed("another file 0"),
      );
      expect(await checked(loosened("(allow network*)"))).toEqual(
        failed("another port 0"),
      );
    });

    it("a sandbox that lets nothing through, is missing or never ends is refused", async () => {
      expect(
        await checked((file, args) => [
          file,
          args.with(1, `${args[1]?.replace(/^\(allow network.*$/m, "")}`),
        ]),
      ).toEqual(failed("own port 7"));
      expect(await checked((_file, args) => ["/opt/none", args])).toEqual(
        failed("own file ENOENT"),
      );
      const from = Date.now();
      expect(await checked(() => ["/bin/sleep", ["60"]])).toEqual(
        failed("own file null"),
      );
      expect(Date.now() - from).toBeLessThan(10_000);
    });
  });

  // The pinned Claude Code itself, with a fake model.
  describe("real turns", () => {
    let ctx: EngineCtx | undefined;
    let kit: Kit;
    let model: FakeModel;
    const cfg: AssistantConfig = {
      sandbox: { kind: "mac", program: "/unused", dir: "/unused" },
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
    beforeAll(async () => {
      // PGlite alone: the Mac runner has no PostgreSQL, and nothing here depends on the engine.
      ctx = await openMigrated({
        ...schemaConfig,
        pgliteDir: `memory://${randomUUID()}`,
      });
      model = await startFakeModel([]);
      kit = await makeKit(ctx, {
        config: { assistant: cfg },
        assistantRuntime: runtimeFor(claudeBinary()),
        assistantUpstream: model.url,
      });
    });
    afterAll(async () => {
      await kit?.deps.assistant?.stopAll();
      await kit?.deps.meter?.close();
      await model?.close();
      await ctx?.db.close();
    });

    const pool = () => {
      const { assistant } = kit.deps;
      if (assistant === undefined) throw new Error("the kit has no assistant");
      return assistant;
    };
    const ask = async (
      prompt: string,
      conversation?: string,
      onEvent: (e: AssistantEvent) => void = () => {},
    ) => {
      const events: AssistantEvent[] = [];
      const signal = new AbortController().signal;
      for await (const e of await pool().turn(kit.users.alice.actor, {
        prompt,
        conversation,
        signal,
      })) {
        events.push(e);
        onEvent(e);
      }
      return events;
    };
    const sent = (i: number) =>
      JSON.stringify(model.requests[i]?.body.messages);

    it("it reads a note, and goes on with the conversation", async () => {
      const { alice } = kit.users;
      const target = { scope: "team", teamId: kit.teams.t1 } as const;
      const { id } = await withUser(kit.deps.db, alice.id, (trx) =>
        createNote(trx, alice.actor, target, {
          path: "read.md",
          title: "Read",
          body: "quokkaword",
        }),
      );
      model.script([
        { tool: "mcp__notes__read_note", input: { id } },
        { text: "The note says quokka." },
        { text: "second answer" },
      ]);
      const first = await ask("firstprompt");
      expect(first).toEqual([
        { type: "tool", name: "read_note", ok: true },
        { type: "text", text: "The note says quokka." },
        { type: "done", conversation: expect.any(String), turns: 2 },
      ]);
      expect(sent(1)).toContain("quokkaword");
      const done = first.at(-1);
      if (done?.type !== "done") throw new Error("the first turn did not end");
      expect((await ask("secondprompt", done.conversation)).at(-1)).toEqual({
        type: "done",
        conversation: done.conversation,
        turns: 1,
      });
      expect(sent(2)).toContain("firstprompt");
      expect(sent(2)).toContain("quokkaword");
    });

    it("it asks before a write to a team's note", async () => {
      const { alice } = kit.users;
      const teamId = kit.teams.t1;
      model.script(
        ["yes.md", "no.md"].flatMap((path) => [
          {
            tool: "mcp__notes__create_note",
            input: { scope: "team", teamId, path, title: path, body: "b" },
          },
          { text: "done" },
        ]),
      );
      for (const allow of [true, false]) {
        const events = await ask("write", undefined, (e) => {
          if (e.type === "approval") pool().answer(alice.id, e.id, allow);
        });
        expect(events.map((e) => e.type)).toEqual([
          "approval",
          "settled",
          "tool",
          "text",
          "done",
        ]);
      }
      const notes = await withUser(kit.deps.db, alice.id, (trx) =>
        listNotes(trx, alice.actor, { scope: "team", teamId }),
      );
      const paths = notes.map((n) => n.path);
      expect(paths).toContain("yes.md");
      expect(paths).not.toContain("no.md");
      const id = notes.find((n) => n.path === "yes.md")?.id as string;
      const note = await withUser(kit.deps.db, alice.id, (trx) =>
        getNote(trx, alice.actor, id),
      );
      expect(note.body).toBe("b");
    });

    it("it uses a skill that was placed in its folder", async () => {
      const { owner } = kit.users;
      const name = "probe-mac";
      await withUser(kit.deps.db, owner.id, async (trx) => {
        const { version } = await submitSkill(trx, owner.actor, {
          name,
          description: "Use it when asked.",
          body: "canaryskill",
          personal: false,
          audience: "everyone",
        });
        await approveSkill(trx, owner.actor, [], name, version);
      });
      model.script([
        { tool: "Skill", input: { skill: `aios:${name}` } },
        { text: "done" },
      ]);
      const events = await ask("use it");
      expect(events[0]).toEqual({ type: "skill", name, ok: true });
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(sent(1)).toContain("canaryskill");
    });

    it("a stop ends the turn and its Claude Code", async () => {
      const claude = realpathSync(claudeBinary());
      model.script([{ hang: true }]);
      const asked = ask("wait");
      await vi.waitFor(() => expect(model.open()).toBe(1), { timeout: 60_000 });
      expect(children(claude)).toHaveLength(1);
      pool().stopRun(kit.users.alice.id);
      expect(await asked).toEqual([{ type: "error", code: "STOPPED" }]);
      await vi.waitFor(() => expect(children(claude)).toEqual([]));
    });
  });

  it("standalone checks the sandbox, starts, and answers from it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mac-sa-"));
    const model = await startFakeModel([{ text: "from the sandbox" }]);
    onTestFinished(() => model.close());
    const port = await freePort();
    logged();
    const server = await startStandalone(
      {
        env: {
          PUBLIC_URL: "http://localhost",
          PGLITE_DIR: join(dir, "db"),
          BETTER_AUTH_SECRETS: `1:${randomBytes(32).toString("base64url")}`,
          PERSONAL_KEY_PEPPER: randomBytes(32).toString("base64"),
          ASSISTANT_MAC_PROGRAM: claudeBinary(),
          ASSISTANT_MAC_DIR: disk.at,
          ASSISTANT_MODEL: "claude-test",
          ASSISTANT_MODEL_KEY: TEST_MODEL_KEY,
          ASSISTANT_METER_KEY: TEST_METER_KEY,
          ASSISTANT_METER_URL: `http://127.0.0.1:${port}`,
          ASSISTANT_METER_PORT: String(port),
        },
        socketPath: join(dir, "s.sock"),
        launchToken: randomBytes(32).toString("base64url"),
        account: { email: "owner@example.com", password: "mac-password-12" },
        webRoot: dir,
        log,
      },
      { upstream: model.url },
    );
    try {
      const { auth, assistant } = server.deps;
      const { user } = (await (
        await auth.$context
      ).internalAdapter.findUserByEmail("owner@example.com")) ?? {
        user: undefined,
      };
      if (!user || !assistant) throw new Error("no account or no assistant");
      const actor: Actor = {
        userId: user.id,
        sessionId: randomUUID(),
        orgRole: "owner",
        teamIds: [],
      };
      const signal = new AbortController().signal;
      const events = await collect(
        await assistant.turn(actor, { prompt: "hi", signal }),
      );
      expect(events[0]).toEqual({ type: "text", text: "from the sandbox" });
      expect(model.requests[0]?.headers["x-api-key"]).toBe(TEST_MODEL_KEY);
    } finally {
      await server.close();
    }
    expect(readdirSync(disk.at).filter((n) => n.startsWith("s-"))).toEqual([]);
  });
});

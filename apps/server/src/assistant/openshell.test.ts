import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecStreamEvent, WatchEvent } from "@ai-openshell/sdk";
import { ProviderReadinessState as State } from "@ai-openshell/sdk/raw";
import type { AssistantConfig } from "@aios/core";
import { describe, expect, it, vi } from "vitest";
import { collect } from "../testing/assistant.js";
import {
  type OpenShellApi,
  openShellRuntime,
  sandboxName,
} from "./openshell.js";
import { SandboxError } from "./sandbox.js";

const cfg: AssistantConfig = {
  gatewayUrl: "http://127.0.0.1:1",
  provider: "model",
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

/** An exec session the test drives. Aborting the exec's signal ends it as the SDK does: output throws and `done` rejects. */
function fakeSession(signal?: AbortSignal) {
  const queue: ExecStreamEvent[] = [];
  let ended = false;
  let error: Error | undefined;
  let wake = () => {};
  let settle!: (code: number) => void;
  let fail!: (e: Error) => void;
  const done = new Promise<number>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  done.catch(() => {});
  const s = {
    writes: [] as string[],
    inputClosed: false,
    done,
    exitCode: undefined as number | undefined,
    output: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = queue.shift();
          if (next !== undefined) yield next;
          else if (error) throw error;
          else if (ended) return;
          else await new Promise<void>((r) => (wake = r));
        }
      },
    },
    write(d: Buffer) {
      if (s.inputClosed || signal?.aborted)
        throw new Error("exec input is closed");
      s.writes.push(d.toString());
    },
    closeInput() {
      s.inputClosed = true;
    },
    close() {
      s.inputClosed = true;
    },
    resize() {},
    cancel() {},
    emit(stream: "stdout" | "stderr", text: string) {
      queue.push({ stream, data: Buffer.from(text) });
      wake();
    },
    exit(code: number) {
      queue.push({ type: "exit", exitCode: code });
      ended = true;
      settle(code);
      wake();
    },
  };
  signal?.addEventListener("abort", () => {
    error = new Error("exec cancelled");
    fail(error);
    wake();
  });
  return s;
}
type FakeSession = ReturnType<typeof fakeSession>;

function fakeApi() {
  const calls: unknown[][] = [];
  const failing = new Map<string, Error>();
  const sessions: FakeSession[] = [];
  let execResult: (s: FakeSession) => Promise<FakeSession> = (s) =>
    Promise.resolve(s);
  const record =
    (method: string) =>
    async (...args: unknown[]) => {
      calls.push([method, ...args]);
      const e = failing.get(method);
      if (e) throw e;
    };
  const exec = { exitCode: 0, stderr: "" };
  // What the watch gives, then it ends, or throws `error` if set.
  const watch = {
    events: [] as WatchEvent[],
    error: undefined as Error | undefined,
  };
  // What the gateway answers, in order; the last one repeats.
  const providerStates = [State.READY];
  const sandbox = {
    delete: record("delete"),
    waitDeleted: record("waitDeleted"),
    create: record("create"),
    attachProvider: record("attachProvider"),
    waitReady: record("waitReady"),
    execInteractive: (
      name: string,
      command: string[],
      opts: { signal?: AbortSignal },
    ) => {
      calls.push(["execInteractive", name, command, opts]);
      const s = fakeSession(opts.signal);
      sessions.push(s);
      return execResult(s);
    },
    exec: async (name: string, command: string[], opts: unknown) => {
      calls.push(["exec", name, command, opts]);
      const e = failing.get("exec");
      if (e) throw e;
      return {
        exitCode: exec.exitCode,
        stdout: Buffer.from(""),
        stderr: Buffer.from(exec.stderr),
      };
    },
    async *watchLogs(name: string, opts: unknown) {
      calls.push(["watchLogs", name, opts]);
      yield* watch.events;
      if (watch.error) throw watch.error;
    },
  };
  const raw = {
    getSandboxProviderStatus: async (
      req: unknown,
      opts: { signal: AbortSignal },
    ) => {
      calls.push(["getSandboxProviderStatus", req]);
      // Every call is bounded: a gateway that never answers cannot hold the start.
      expect(opts.signal).toBeInstanceOf(AbortSignal);
      const e = failing.get("getSandboxProviderStatus");
      if (e) throw e;
      const state =
        providerStates.length > 1 ? providerStates.shift() : providerStates[0];
      return { status: { state } };
    },
  };
  return {
    api: { sandbox, raw } as unknown as OpenShellApi,
    calls,
    sessions,
    providerStates,
    exec,
    watch,
    fail(method: string, e: Error) {
      failing.set(method, e);
    },
    execWith(f: typeof execResult) {
      execResult = f;
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

describe("the OpenShell runtime", () => {
  it("start removes a leftover, creates, attaches the provider and waits for both, in that order", async () => {
    const fake = fakeApi();
    fake.providerStates.unshift(State.PENDING);
    await openShellRuntime(cfg, "https://a.example", fake.api).start("user-1");
    const name = sandboxName("https://a.example", "user-1");
    const status = [
      "getSandboxProviderStatus",
      {
        workspaceScope: { selection: { case: "workspace", value: "default" } },
        sandbox: name,
        provider: cfg.provider,
      },
    ];
    expect(fake.calls).toEqual([
      ["delete", name, { allowMissing: true }],
      ["waitDeleted", name, 60],
      ["create", { name, image: cfg.image }],
      ["attachProvider", name, cfg.provider],
      ["waitReady", name, 120],
      // Pending once, then ready: start returns only after the second.
      status,
      status,
    ]);
  });

  it("a provider that cannot be read is a failed start, and the sandbox is deleted", async () => {
    const fake = fakeApi();
    const lines: string[] = [];
    fake.fail("getSandboxProviderStatus", new Error("upstream text"));
    const err = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
      (l) => lines.push(l),
    )
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    const name = sandboxName("https://a.example", "user-1");
    expect(fake.calls.at(-1)).toEqual(["delete", name, { allowMissing: true }]);
    expect(lines).toEqual(["assistant: sandbox start failed at provider"]);
  });

  it("a revoked provider fails the start at once", async () => {
    const fake = fakeApi();
    fake.providerStates[0] = State.REVOKED;
    const err = await openShellRuntime(cfg, "https://a.example", fake.api)
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    const asked = fake.calls.filter((c) => c[0] === "getSandboxProviderStatus");
    expect(asked).toHaveLength(1);
  });

  it("a provider that fails and then recovers is waited for", async () => {
    const fake = fakeApi();
    fake.providerStates.unshift(State.FAILED);
    await openShellRuntime(cfg, "https://a.example", fake.api).start("user-1");
    const asked = fake.calls.filter((c) => c[0] === "getSandboxProviderStatus");
    expect(asked).toHaveLength(2);
  });

  it("a provider that stays pending fails the start after 60 seconds, and not before", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeApi();
      fake.providerStates[0] = State.PENDING;
      let err: unknown;
      const started = openShellRuntime(cfg, "https://a.example", fake.api)
        .start("user-1")
        .catch((e: unknown) => {
          err = e;
        });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(err).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      await started;
      expect(err).toBeInstanceOf(SandboxError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the name is aios- and 14 hex characters, fits OpenShell's 19, and holds no user id", () => {
    const name = sandboxName("https://a.example", "user-1");
    expect(name.length).toBeLessThanOrEqual(19);
    expect(name).toMatch(/^aios-[0-9a-f]{14}$/);
    expect(name).not.toContain("user-1");
  });

  it("two deployments give one user two names", () => {
    expect(sandboxName("https://a.example", "u")).not.toBe(
      sandboxName("https://b.example", "u"),
    );
  });

  it("two users in one deployment get two names", () => {
    expect(sandboxName("https://a.example", "u1")).not.toBe(
      sandboxName("https://a.example", "u2"),
    );
  });

  it("a sandbox that never becomes ready is deleted, and start rejects with SandboxError and no cause text", async () => {
    const fake = fakeApi();
    fake.fail("waitReady", new Error("upstream text"));
    const lines: string[] = [];
    const err = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
      (l) => lines.push(l),
    )
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(lines).toEqual(["assistant: sandbox start failed at ready"]);
    expect(String((err as Error).message)).not.toContain("upstream text");
    expect((err as Error).cause).toBeUndefined();
    const name = sandboxName("https://a.example", "user-1");
    expect(fake.calls.at(-1)).toEqual(["delete", name, { allowMissing: true }]);
  });

  it("a failed create also deletes, and a failed cleanup still rejects with SandboxError", async () => {
    const fake = fakeApi();
    fake.fail("create", new Error("create refused"));
    fake.fail("delete", new Error("delete refused"));
    const err = await openShellRuntime(cfg, "https://a.example", fake.api)
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(fake.calls.map((c) => c[0])).toEqual(["delete", "delete"]);
  });

  it("spawn passes the command, the env and no tty, and pipes both ways", async () => {
    const fake = fakeApi();
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    fake.calls.length = 0;
    const p = sandbox.spawn(["claude", "-p"], { env: { A: "1" } });
    await flush();
    const name = sandboxName("https://a.example", "user-1");
    expect(fake.calls).toEqual([
      [
        "execInteractive",
        name,
        ["claude", "-p"],
        {
          tty: false,
          workdir: "/sandbox",
          environment: { A: "1" },
          noLoginShell: true,
          signal: expect.any(AbortSignal),
        },
      ],
    ]);
    const s = fake.sessions[0];
    if (s === undefined) throw new Error("no session");

    p.stdin.write("hello\n");
    await flush();
    expect(s.writes).toEqual(["hello\n"]);

    const out: string[] = [];
    p.stdout.on("data", (d: Buffer) => out.push(d.toString()));
    s.emit("stdout", "answer");
    s.emit("stderr", "noise");
    s.exit(0);
    expect(await p.exit).toBe(0);
    await flush();
    expect(out.join("")).toBe("answer");

    p.stdin.end();
    await flush();
    expect(s.inputClosed).toBe(true);
  });

  it("the process's exit code comes through", async () => {
    const fake = fakeApi();
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    const p = sandbox.spawn(["false"], { env: {} });
    await flush();
    fake.sessions[0]?.exit(3);
    expect(await p.exit).toBe(3);
  });

  it("spawn returns before execInteractive resolves", async () => {
    const fake = fakeApi();
    let release = () => {};
    fake.execWith(
      (s) => new Promise((resolve) => (release = () => resolve(s))),
    );
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    const p = sandbox.spawn(["claude"], { env: {} });
    p.stdin.write("early");
    await flush();
    const s = fake.sessions[0];
    if (s === undefined) throw new Error("no session");
    expect(s.writes).toEqual([]);
    release();
    await flush();
    expect(s.writes).toEqual(["early"]);
    s.exit(0);
    expect(await p.exit).toBe(0);
  });

  it("kill cancels the exec, and exit resolves", async () => {
    const fake = fakeApi();
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    const p = sandbox.spawn(["claude"], { env: {} });
    await flush();
    p.kill();
    expect(await p.exit).not.toBe(0);
    const opts = fake.calls.at(-1)?.[3] as { signal: AbortSignal };
    expect(opts.signal.aborted).toBe(true);
    // A write after the end must not throw out of the stream.
    p.stdin.write("late");
    await flush();
  });

  it("the caller's signal also cancels the exec", async () => {
    const fake = fakeApi();
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    const ac = new AbortController();
    const p = sandbox.spawn(["claude"], { env: {}, signal: ac.signal });
    await flush();
    ac.abort();
    expect(await p.exit).not.toBe(0);
  });

  it("an exec that fails to start resolves exit with a non-zero code", async () => {
    const fake = fakeApi();
    fake.execWith(() => Promise.reject(new Error("no such sandbox")));
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    const p = sandbox.spawn(["claude"], { env: {} });
    const ended = once(p.stdout, "end");
    p.stdout.resume();
    expect(await p.exit).not.toBe(0);
    await ended;
  });

  it("stop twice deletes once and does not throw", async () => {
    const fake = fakeApi();
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
    ).start("user-1");
    fake.calls.length = 0;
    await sandbox.stop();
    await sandbox.stop();
    const name = sandboxName("https://a.example", "user-1");
    expect(fake.calls).toEqual([["delete", name, { allowMissing: true }]]);
  });

  const started = async () => {
    const fake = fakeApi();
    const lines: string[] = [];
    const sandbox = await openShellRuntime(
      cfg,
      "https://a.example",
      fake.api,
      (l) => lines.push(l),
    ).start("user-1");
    fake.calls.length = 0;
    return { fake, sandbox, lines };
  };
  const execs = (fake: ReturnType<typeof fakeApi>) =>
    fake.calls.filter((c) => c[0] === "exec");

  it("place sends the files to one exec's standard input, and resolves with the folder", async () => {
    const { fake, sandbox } = await started();
    const files = { "skills/a/SKILL.md": "text", "x.json": "{}" };
    expect(await sandbox.place("abc123", files)).toBe(
      "/sandbox/.aios/skills/abc123",
    );
    expect(execs(fake)).toHaveLength(1);
    const [, name, command, opts] = execs(fake)[0] as [
      string,
      string,
      string[],
      { stdin: Buffer },
    ];
    expect(name).toBe(sandboxName("https://a.example", "user-1"));
    expect(command.slice(0, 2)).toEqual(["node", "-e"]);
    expect(command.at(-1)).toBe("/sandbox/.aios/skills/abc123");
    expect(JSON.parse(opts.stdin.toString())).toEqual(files);
    expect(opts).toMatchObject({
      workdir: "/sandbox",
      noLoginShell: true,
      timeoutSecs: 30,
    });
  });

  it("place's script removes the skills folder whole and writes the files under the new one", async () => {
    const { fake, sandbox } = await started();
    await sandbox.place("d2", { "a/b.md": "x", "c.md": "y" });
    const [, , command, opts] = execs(fake)[0] as [
      string,
      string,
      string[],
      { stdin: Buffer },
    ];
    // The same script, run here with a temporary folder in place of /sandbox/.aios/skills.
    const skills = join(mkdtempSync(join(tmpdir(), "place-")), "skills");
    try {
      mkdirSync(join(skills, "d1"), { recursive: true });
      execFileSync("node", [...command.slice(1, -1), join(skills, "d2")], {
        input: opts.stdin,
      });
      expect(readdirSync(skills)).toEqual(["d2"]);
      expect(readFileSync(join(skills, "d2/a/b.md"), "utf8")).toBe("x");
      expect(readFileSync(join(skills, "d2/c.md"), "utf8")).toBe("y");
    } finally {
      rmSync(join(skills, ".."), { recursive: true, force: true });
    }
  });

  it("place refuses a path that leaves the folder, and a name with a slash", async () => {
    const { fake, sandbox } = await started();
    for (const [name, files] of [
      ["abc", { "../x.md": "x" }],
      ["abc", { "a/../../x.md": "x" }],
      ["abc", { "/etc/x.md": "x" }],
      ["a/b", { "x.md": "x" }],
      ["..", { "x.md": "x" }],
      ["ABC", { "x.md": "x" }],
    ] as const) {
      await expect(sandbox.place(name, files)).rejects.toBeInstanceOf(
        SandboxError,
      );
    }
    expect(execs(fake)).toEqual([]);
  });

  it("a place whose exec fails rejects with SandboxError, its message holds none of the gateway's text, and the log says which way it failed", async () => {
    const { fake, sandbox, lines } = await started();
    fake.exec.exitCode = 1;
    fake.exec.stderr = "gateway text at /sandbox/.aios";
    const exited = await sandbox.place("abc", {}).catch((e: unknown) => e);
    expect(exited).toBeInstanceOf(SandboxError);
    fake.fail("exec", new Error("gateway text"));
    const threw = await sandbox.place("abc", {}).catch((e: unknown) => e);
    expect(threw).toBeInstanceOf(SandboxError);
    for (const e of [exited, threw]) {
      expect((e as Error).message).not.toContain("gateway text");
      expect((e as Error).message).not.toContain("/sandbox");
      expect((e as Error).cause).toBeUndefined();
    }
    expect(lines).toEqual([
      "assistant: skills place exited 1",
      "assistant: skills place exec failed: Error",
    ]);
  });

  const logLine = (source: string, target: string, message: string) =>
    ({
      kind: "log",
      cursor: "c",
      line: {
        sandboxId: "s",
        timestampMs: 0,
        level: "INFO",
        source,
        target,
        message,
        fields: {},
      },
    }) satisfies WatchEvent;

  it("log yields the supervisor's network lines and nothing else", async () => {
    const { fake, sandbox } = await started();
    const net = "NET:OPEN [INFO] ALLOWED claude(7) -> api.anthropic.com:443";
    fake.watch.events = [
      logLine("sandbox", "ocsf", net),
      logLine("sandbox", "other", net),
      logLine("gateway", "ocsf", net),
      {
        kind: "event",
        cursor: "c",
        event: {
          timestampMs: 0,
          source: "sandbox",
          type: "Normal",
          reason: "Started",
          message: net,
          metadata: {},
        },
      },
      { kind: "warning", message: "dropped 3 lines" },
    ];
    const ac = new AbortController();
    expect(await collect(sandbox.log(ac.signal))).toEqual([
      { line: net },
      { lost: true },
      { lost: true }, // the watch ended while nothing had aborted it
    ]);
    expect(fake.calls).toEqual([
      [
        "watchLogs",
        sandboxName("https://a.example", "user-1"),
        {
          followLogs: true,
          logSources: ["sandbox"],
          logTailLines: 2000,
          signal: ac.signal,
        },
      ],
    ]);
  });

  it("log yields lost and throws the watch's error when the watch throws, and only ends when signal was aborted", async () => {
    const { fake, sandbox } = await started();
    fake.watch.events = [logLine("sandbox", "ocsf", "NET:OPEN a")];
    fake.watch.error = new Error("stream reset");
    const items: unknown[] = [];
    await expect(
      (async () => {
        for await (const i of sandbox.log(new AbortController().signal))
          items.push(i);
      })(),
    ).rejects.toBe(fake.watch.error);
    expect(items).toEqual([{ line: "NET:OPEN a" }, { lost: true }]);
    const ac = new AbortController();
    ac.abort();
    expect(await collect(sandbox.log(ac.signal))).toEqual([
      { line: "NET:OPEN a" },
    ]);
  });

  it("log yields lost when the watch ends without a throw before signal aborts, and not when it was aborted", async () => {
    const { fake, sandbox } = await started();
    fake.watch.events = [logLine("sandbox", "ocsf", "NET:OPEN a")];
    expect(await collect(sandbox.log(new AbortController().signal))).toEqual([
      { line: "NET:OPEN a" },
      { lost: true },
    ]);
    const ac = new AbortController();
    ac.abort();
    expect(await collect(sandbox.log(ac.signal))).toEqual([
      { line: "NET:OPEN a" },
    ]);
  });
});

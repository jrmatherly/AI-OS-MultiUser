import { once } from "node:events";
import type { ExecStreamEvent } from "@ai-openshell/sdk";
import { ProviderReadinessState as State } from "@ai-openshell/sdk/raw";
import type { AssistantConfig } from "@aios/core";
import { describe, expect, it, vi } from "vitest";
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
});

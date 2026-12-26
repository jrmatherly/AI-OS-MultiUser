import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import { inspect } from "node:util";
import {
  type ExecStreamEvent,
  OpenShellClient,
  SdkError,
} from "@ai-openshell/sdk";
import { ProviderReadinessState as State } from "@ai-openshell/sdk/raw";
import type { AssistantConfig } from "@aios/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProviders } from "../testing/providers.js";
import {
  type OpenShellApi,
  type OpenShellOptions,
  openShellRuntime,
  sandboxName,
} from "./openshell.js";
import { deploymentId } from "./provider.js";
import { SandboxError } from "./sandbox.js";

const cfg: AssistantConfig = {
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

/** What the log's reader reads of an event of the raw watch. */
type WatchEvent = {
  cursor: string;
  payload: { case: string; value: object };
};

function fakeApi() {
  const calls: unknown[][] = [];
  const failing = new Map<string, { e: Error; times: number }>();
  const failNow = (method: string) => {
    const f = failing.get(method);
    if (f && f.times-- > 0) throw f.e;
  };
  const sessions: FakeSession[] = [];
  let execResult: (s: FakeSession) => Promise<FakeSession> = (s) =>
    Promise.resolve(s);
  const record =
    (method: string) =>
    async (...args: unknown[]) => {
      calls.push([method, ...args]);
      failNow(method);
    };
  const exec = { exitCode: 0, stderr: "" };
  // What each watch gives, then how it ends. An `open` one, or with none left, stays open until its signal aborts.
  const watches: { events?: WatchEvent[]; error?: Error; open?: true }[] = [];
  // What the gateway answers, in order; the last one repeats.
  const providerStates = [State.READY];
  const sandbox = {
    waitDeleted: record("waitDeleted"),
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
      failNow("exec");
      return {
        exitCode: exec.exitCode,
        stdout: Buffer.from(""),
        stderr: Buffer.from(exec.stderr),
      };
    },
    get: record("get"),
  };
  const providers = fakeProviders((method, ...args) => {
    calls.push([method, ...args]);
    failNow(method);
  });
  /** The sandboxes on the gateway, by name, with their labels. */
  const held = new Map<string, Record<string, string>>();
  /** The most sandboxes the gateway gives in one answer. */
  const paging = { most: 1000 };
  const raw = {
    ...providers.raw,
    listSandboxes: async (
      req: { labelSelector: string; pageToken?: string },
      opts: unknown,
    ) => {
      calls.push(["listSandboxes", req, opts]);
      failNow("listSandboxes");
      const [key = "", value] = req.labelSelector.split("=");
      const names = [...held].flatMap(([name, labels]) =>
        labels[key] === value ? [name] : [],
      );
      const from = Number(req.pageToken ?? 0);
      const end = from + paging.most;
      return {
        sandboxes: names
          .slice(from, end)
          .map((name) => ({ metadata: { name } })),
        nextPageToken: end < names.length ? String(end) : "",
      };
    },
    deleteSandbox: async (req: { name: string }, opts: unknown) => {
      calls.push(["deleteSandbox", req, opts]);
      failNow("deleteSandbox");
      held.delete(req.name);
    },
    createSandbox: async (
      req: { name: string; labels: Record<string, string> },
      opts: unknown,
    ) => {
      calls.push(["createSandbox", req, opts]);
      failNow("createSandbox");
      held.set(req.name, req.labels);
    },
    attachSandboxProvider: record("attachSandboxProvider"),
    getSandboxProviderStatus: async (
      req: unknown,
      opts: { signal: AbortSignal },
    ) => {
      calls.push(["getSandboxProviderStatus", req]);
      // Every call is bounded: a gateway that never answers cannot hold the start.
      expect(opts.signal).toBeInstanceOf(AbortSignal);
      failNow("getSandboxProviderStatus");
      const state =
        providerStates.length > 1 ? providerStates.shift() : providerStates[0];
      return { status: { state } };
    },
    async *watchSandbox(req: unknown, opts: { signal: AbortSignal }) {
      calls.push(["watchSandbox", req, opts]);
      const next = watches.shift();
      yield* next?.events ?? [];
      if (next?.error) throw next.error;
      if (next === undefined || next.open) await cutOff(opts.signal);
    },
  };
  return {
    api: { sandbox, raw } as unknown as OpenShellApi,
    calls,
    held,
    paging,
    sessions,
    providerStates,
    exec,
    watches,
    fail(method: string, e: Error, times = Number.POSITIVE_INFINITY) {
      failing.set(method, { e, times });
    },
    execWith(f: typeof execResult) {
      execResult = f;
    },
  };
}

const runtimeOn = (api: OpenShellApi, o: Partial<OpenShellOptions> = {}) =>
  openShellRuntime(cfg, {
    deployment: "https://a.example",
    meterKey: "meter-key",
    connect: async () => api,
    ...o,
  });

const workspace = {
  workspaceScope: { selection: { case: "workspace", value: "default" } },
};
/** The delete of user-1's sandbox, as the fake records it. */
const deletion = [
  "deleteSandbox",
  {
    ...workspace,
    name: sandboxName("https://a.example", "user-1"),
    allowMissing: true,
  },
  { timeoutMs: 30_000 },
];

/** The deployment's profile and provider. */
const PROVIDER = `aios-${deploymentId("https://a.example")}`;
const ID = deploymentId("https://a.example");
/** The sweep's one call when there is nothing to delete. */
const listing = [
  "listSandboxes",
  { ...workspace, labelSelector: `aios-deployment=${ID}`, pageSize: 1000 },
  { timeoutMs: 30_000 },
];
const FIRST_REGISTRATION = ["importProviderProfiles", "createProvider"];
const isRegistration = (method: unknown) =>
  /Provider(Profiles?)?$/.test(String(method)) &&
  method !== "attachSandboxProvider";
/** The registration's calls among `calls`, by name. */
const registrations = (calls: unknown[][]) =>
  calls.map((c) => c[0]).filter(isRegistration);

/** What a raw call throws: `code` alone when the gateway answered with it. */
const grpcError = (code: number) =>
  Object.assign(new Error("gateway text"), { code });

/** What a sandbox call throws: the SDK's error around the raw one. */
const sdkError = (connectCode: number, cause?: Error) =>
  new SdkError(connectCode === 5 ? "not_found" : "rpc", "gateway text", {
    connectCode,
    cause: Object.assign(grpcError(connectCode), cause && { cause }),
  });

/** Rejects as an open watch does when its signal aborts. */
const cutOff = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const abort = () => reject(grpcError(1));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort);
  });

const flush = () => new Promise((r) => setImmediate(r));

/** Listens until the test ends, then cuts what is still connected. */
async function listen(server: Server): Promise<number> {
  const open = new Set<Socket>();
  server.on("connection", (s: Socket) => {
    open.add(s);
    s.on("error", () => {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    for (const s of open) s.destroy();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

/** A self-signed certificate for localhost and its key, under `dir`. */
function certificate(dir: string, name: string) {
  const files = {
    cert: join(dir, `${name}.crt`),
    key: join(dir, `${name}.key`),
  };
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-addext",
      "subjectAltName=DNS:localhost",
      "-keyout",
      files.key,
      "-out",
      files.cert,
    ],
    { stdio: "ignore" },
  );
  return files;
}

describe("the OpenShell runtime", () => {
  it("a gateway that accepts and never answers ends start, stop and place", async () => {
    const port = await listen(createServer());
    const silent = () =>
      OpenShellClient.connect({ gateway: `http://127.0.0.1:${port}` });
    const lines: string[] = [];
    const o = {
      log: (l: string) => lines.push(l),
      deadlines: {
        call: 200,
        register: 200,
        create: 200,
        place: 200,
        stop: 600,
        answer: 200,
        ready: 600,
      },
    };
    const ends = async (p: Promise<unknown>) => {
      const t0 = performance.now();
      await expect(p).rejects.toBeInstanceOf(SandboxError);
      expect(performance.now() - t0).toBeLessThan(2_000);
    };

    const { api } = fakeApi();
    const dead = await silent();
    await ends(runtimeOn(dead, o).prepare());
    await ends(runtimeOn(dead, o).start("user-1"));
    // The gateway goes silent after the sweep, then after the registration, then after the first delete too.
    const { deleteSandbox, listSandboxes } = api.raw;
    const swept = { ...dead.raw, listSandboxes };
    await ends(runtimeOn({ ...api, raw: swept }, o).start("user-1"));
    const registered = { ...swept, ...fakeProviders(() => {}).raw };
    await ends(runtimeOn({ ...api, raw: registered }, o).start("user-1"));
    const from = (raw: Partial<OpenShellApi["raw"]>) =>
      runtimeOn({ ...api, raw: { ...registered, deleteSandbox, ...raw } }, o);
    await ends(from({}).start("user-1"));
    await ends(from({ createSandbox: api.raw.createSandbox }).start("user-1"));

    const connections = [
      {
        ...api,
        sandbox: { ...api.sandbox, exec: dead.sandbox.exec.bind(dead.sandbox) },
      },
    ];
    const sandbox = await runtimeOn(api, {
      ...o,
      connect: async () => connections.shift() ?? silent(),
    }).start("user-1");
    await ends(sandbox.place("abc", {}));
    await ends(sandbox.ready(new AbortController().signal));
    await ends(sandbox.stop());
    expect(lines).toEqual([
      "assistant: the gateway is not ready: reach (gRPC 4); the next question tries again",
      "assistant: sandbox start failed at sweep: reach (gRPC 4)",
      "assistant: sandbox of a failed start not deleted",
      "assistant: sandbox start failed at register: reach (gRPC 4)",
      "assistant: sandbox of a failed start not deleted",
      "assistant: sandbox start failed at delete",
      "assistant: sandbox of a failed start not deleted",
      "assistant: sandbox start failed at create",
      "assistant: sandbox start failed at attach",
      "assistant: skills place exec failed: SdkError",
      "assistant: sandbox not ready: reach",
      "assistant: sandbox stop failed at delete",
    ]);
  });

  it("each start connects again with the files as they are now", async () => {
    const dir = mkdtempSync(join(tmpdir(), "openshell-tls-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const gateway = certificate(dir, "gateway");
    const clients = [certificate(dir, "one"), certificate(dir, "two")];
    let seen: string[] = [];
    const port = await listen(
      createTlsServer(
        {
          cert: readFileSync(gateway.cert),
          key: readFileSync(gateway.key),
          ALPNProtocols: ["h2"],
          requestCert: true,
          rejectUnauthorized: false,
        },
        (s: TLSSocket) => {
          s.on("error", () => {});
          seen.push(String(s.getPeerCertificate().subject?.CN));
          s.destroy();
        },
      ),
    );
    const tls = {
      ca: gateway.cert,
      cert: join(dir, "tls.crt"),
      key: join(dir, "tls.key"),
    };
    const use = (c = clients.shift()) => {
      if (c === undefined) throw new Error("no certificate left");
      copyFileSync(c.cert, tls.cert);
      copyFileSync(c.key, tls.key);
    };
    use();
    const runtime = openShellRuntime(
      { ...cfg, gatewayUrl: `https://localhost:${port}`, tls },
      { deployment: "https://a.example", meterKey: "meter-key" },
    );
    await expect(runtime.start("user-1")).rejects.toBeInstanceOf(SandboxError);
    expect(new Set(seen)).toEqual(new Set(["one"]));
    seen = [];
    use();
    await expect(runtime.start("user-1")).rejects.toBeInstanceOf(SandboxError);
    // Not one connection of the second start is made with the old files.
    expect(new Set(seen)).toEqual(new Set(["two"]));
  });

  it("a missing certificate file still stops the server", () => {
    const missing = join(tmpdir(), "openshell-no-such-file");
    expect(() =>
      openShellRuntime(
        { ...cfg, tls: { ca: missing, cert: missing, key: missing } },
        { deployment: "https://a.example", meterKey: "meter-key" },
      ),
    ).toThrow("ENOENT");
  });

  /** A started sandbox under fake timers, and the times its stop connected at, in seconds from the stop. */
  const stopping = async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const fake = fakeApi();
    const lines: string[] = [];
    const at: number[] = [];
    let from = 0;
    const sandbox = await runtimeOn(fake.api, {
      log: (l) => lines.push(l),
      connect: async () => {
        at.push((Date.now() - from) / 1000);
        return fake.api;
      },
    }).start("user-1");
    fake.calls.length = 0;
    at.length = 0;
    from = Date.now();
    return { fake, sandbox, lines, at };
  };

  it("a stop keeps trying until the gateway is back, each time on a new connection", async () => {
    const { fake, sandbox, lines, at } = await stopping();
    fake.fail("deleteSandbox", grpcError(14), 50);
    let stopped = false;
    const done = sandbox.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(49_000);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(at).toEqual(Array.from({ length: 51 }, (_, i) => i));
    expect(fake.calls).toEqual(at.map(() => deletion));
    expect(lines).toEqual([]);
  });

  it("a stop that the gateway refuses keeps its connection, and one with no answer does not", async () => {
    const { fake, sandbox, at } = await stopping();
    const refused = grpcError(9);
    // The client's own failures have a cause.
    const cut = Object.assign(grpcError(10), { cause: new Error("reset") });
    const outcomes = [refused, refused, cut, refused, grpcError(4), refused];
    fake.api.raw.deleteSandbox = async () => {
      const e = outcomes.shift();
      if (e) throw e;
      return {} as never;
    };
    const done = sandbox.stop();
    await vi.advanceTimersByTimeAsync(6_000);
    await done;
    // The first try, then after the third and the fifth.
    expect(at).toEqual([0, 3, 5]);
  });

  it("a stop gives up after 90 seconds, with SandboxError and none of the gateway's text", async () => {
    const { fake, sandbox, lines } = await stopping();
    fake.fail("deleteSandbox", new Error("gateway text"));
    let err: unknown;
    const done = sandbox.stop().catch((e: unknown) => {
      err = e;
    });
    await vi.advanceTimersByTimeAsync(88_000);
    expect(err).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(err).toBeInstanceOf(SandboxError);
    expect((err as Error).message).not.toContain("gateway text");
    expect((err as Error).cause).toBeUndefined();
    expect(lines).toEqual(["assistant: sandbox stop failed at delete"]);
  });

  it("a stop's 90 seconds hold the calls that never answer", async () => {
    const { fake, sandbox } = await stopping();
    const limits: number[] = [];
    // As the SDK does against a silent gateway: the call ends at its own limit.
    fake.api.raw.deleteSandbox = (_, o) =>
      new Promise((_resolve, reject) => {
        const limit = o?.timeoutMs ?? Number.NaN;
        limits.push(limit);
        setTimeout(() => reject(new Error("timed out")), limit);
      });
    let err: unknown;
    const done = sandbox.stop().catch((e: unknown) => {
      err = e;
    });
    await vi.advanceTimersByTimeAsync(89_999);
    expect(err).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(err).toBeInstanceOf(SandboxError);
    expect(limits).toEqual([30_000, 30_000, 28_000]);
  });

  it("a pause that ends after the 90 seconds sends no call without a limit", async () => {
    const { fake, sandbox, lines } = await stopping();
    fake.fail("deleteSandbox", new Error("refused"));
    const stopped = expect(sandbox.stop()).rejects.toBeInstanceOf(SandboxError);
    await vi.advanceTimersByTimeAsync(500);
    // The machine was suspended during the pause.
    vi.setSystemTime(Date.now() + 120_000);
    await vi.advanceTimersByTimeAsync(500);
    await stopped;
    // The SDK reads a limit of zero or less as none.
    for (const [, , o] of fake.calls)
      expect((o as { timeoutMs: number }).timeoutMs).toBeGreaterThan(0);
    expect(lines).toEqual(["assistant: sandbox stop failed at delete"]);
  });

  /** The first connection made is `first`'s, the next `second`'s, and there is no third. */
  const twoConnections = () => {
    const first = fakeApi();
    const second = fakeApi();
    const connections = [first.api, second.api];
    const connect = async () => {
      const next = connections.shift();
      if (next === undefined) throw new Error("no connection left");
      return next;
    };
    return { first, second, runtime: runtimeOn(first.api, { connect }) };
  };

  it("a failed start removes its sandbox on a new connection", async () => {
    const { first, second, runtime } = twoConnections();
    first.fail("waitReady", new Error("silent"));
    await expect(runtime.start("user-1")).rejects.toBeInstanceOf(SandboxError);
    expect(second.calls).toEqual([deletion]);
  });

  it("a stop connects again", async () => {
    const { first, second, runtime } = twoConnections();
    const sandbox = await runtime.start("user-1");
    first.calls.length = 0;
    // The connection it started on is silent: a call on it never settles.
    first.api.raw.deleteSandbox = () => new Promise(() => {});
    await sandbox.stop();
    expect(first.calls).toEqual([]);
    expect(second.calls).toEqual([deletion]);
  });

  it("start removes a leftover, creates, attaches the provider and waits for both, in that order", async () => {
    const fake = fakeApi();
    fake.providerStates.unshift(State.PENDING);
    await runtimeOn(fake.api).start("user-1");
    const name = sandboxName("https://a.example", "user-1");
    const status = [
      "getSandboxProviderStatus",
      {
        ...workspace,
        sandbox: name,
        provider: PROVIDER,
      },
    ];
    expect(fake.calls[0]).toEqual(listing);
    expect(registrations(fake.calls)).toEqual(FIRST_REGISTRATION);
    expect(fake.calls.slice(1 + FIRST_REGISTRATION.length)).toEqual([
      deletion,
      ["waitDeleted", name, 60, {}],
      [
        "createSandbox",
        {
          ...workspace,
          name,
          labels: { "aios-deployment": ID },
          spec: expect.anything(),
        },
        { timeoutMs: 60_000 },
      ],
      [
        "attachSandboxProvider",
        { ...workspace, sandbox: name, provider: PROVIDER },
        { timeoutMs: 30_000 },
      ],
      ["waitReady", name, expect.any(Number), {}],
      // Pending once, then ready: start returns only after the second.
      status,
      status,
    ]);
  });

  it("a sandbox asks for its share", async () => {
    const fake = fakeApi();
    await runtimeOn(fake.api).start("user-1");
    const create = fake.calls.find(([method]) => method === "createSandbox");
    expect(create?.[1]).toHaveProperty("spec", {
      template: {
        image: cfg.image,
        resources: { requests: { cpu: "100m", memory: "192Mi" } },
      },
    });
  });

  it("a start waits ten minutes for a first pull", async () => {
    const fake = fakeApi();
    await runtimeOn(fake.api).start("user-1");
    expect(fake.calls).toContainEqual([
      "waitReady",
      sandboxName("https://a.example", "user-1"),
      600,
      {},
    ]);
  });

  describe("registration", () => {
    const setup = () => {
      const fake = fakeApi();
      const lines: string[] = [];
      const runtime = runtimeOn(fake.api, { log: (l) => lines.push(l) });
      /** The registration calls `f` made. */
      const during = async (f: () => Promise<unknown>) => {
        fake.calls.length = 0;
        await f();
        return registrations(fake.calls);
      };
      const failedStart = () =>
        expect(runtime.start("user-1")).rejects.toBeInstanceOf(SandboxError);
      return { fake, lines, runtime, during, failedStart };
    };

    it("prepare registers once, and a start does not register again", async () => {
      const { runtime, during } = setup();
      expect(await during(() => runtime.prepare())).toEqual(FIRST_REGISTRATION);
      expect(
        await during(async () => {
          await runtime.prepare();
          await runtime.start("user-1");
        }),
      ).toEqual([]);
    });

    it("a start while prepare is under way waits for the same registration", async () => {
      const { runtime, during } = setup();
      expect(
        await during(() =>
          Promise.all([
            runtime.prepare(),
            runtime.start("user-1"),
            runtime.start("user-2"),
          ]),
        ),
      ).toEqual(FIRST_REGISTRATION);
    });

    it("a start after a failed prepare registers first", async () => {
      const { fake, runtime, during } = setup();
      fake.fail("importProviderProfiles", new Error("away"), 1);
      await expect(runtime.prepare()).rejects.toBeInstanceOf(SandboxError);
      await during(() => runtime.start("user-1"));
      expect(fake.calls.map((c) => c[0]).slice(0, 3)).toEqual([
        ...FIRST_REGISTRATION,
        "deleteSandbox",
      ]);
    });

    it("a failed registration logs its step and code, at the server's start and at a question", async () => {
      const { fake, lines, runtime, failedStart } = setup();
      const refused = Object.assign(new Error("bad key: meter-key"), {
        code: 7,
      });
      fake.fail("createProvider", refused, 2);
      await expect(runtime.prepare()).rejects.toBeInstanceOf(SandboxError);
      await failedStart();
      expect(lines).toEqual([
        "assistant: the gateway is not ready: provider (gRPC 7); the next question tries again",
        "assistant: sandbox start failed at register: provider (gRPC 7)",
      ]);
    });

    it("a prepare that cannot connect logs a failure to reach the gateway", async () => {
      const lines: string[] = [];
      const runtime = runtimeOn(fakeApi().api, {
        connect: () => Promise.reject(new Error("no file at /tls/meter-key")),
        log: (l) => lines.push(l),
      });
      await expect(runtime.prepare()).rejects.toBeInstanceOf(SandboxError);
      expect(lines).toEqual([
        "assistant: the gateway is not ready: reach; the next question tries again",
      ]);
    });

    it.each([
      ["attach", "attachSandboxProvider"],
      ["provider", "getSandboxProviderStatus"],
    ])(
      "a start that fails at %s makes the next one register again",
      async (step, method) => {
        const { fake, lines, runtime, during, failedStart } = setup();
        await runtime.prepare();
        fake.fail(method, new Error("no such provider"), 1);
        expect(await during(failedStart)).toEqual([]);
        expect(lines).toEqual([`assistant: sandbox start failed at ${step}`]);
        expect(await during(() => runtime.start("user-1"))).toEqual([
          "importProviderProfiles",
          "getProviderProfile",
          "updateProviderProfiles",
          "createProvider",
          "updateProvider",
        ]);
        expect(await during(() => runtime.start("user-1"))).toEqual([]);
      },
    );

    it("two starts that fail on one registration make one new one", async () => {
      const { fake, runtime, during, failedStart } = setup();
      await runtime.prepare();
      let fail = () => {};
      const held = new Promise<never>((_, reject) => {
        fail = () => reject(new Error("no such provider"));
      });
      const attach = fake.api.raw.attachSandboxProvider;
      fake.api.raw.attachSandboxProvider = () => held;
      const late = failedStart();
      await flush();
      fake.api.raw.attachSandboxProvider = attach;
      fake.fail("attachSandboxProvider", new Error("no such provider"), 1);
      await failedStart();
      await runtime.start("user-2"); // registers again
      fail();
      await late;
      // The late failure was the old registration's, so the new one stands.
      expect(await during(() => runtime.start("user-1"))).toEqual([]);
    });

    it("a start that fails at ready does not", async () => {
      const { fake, runtime, during, failedStart } = setup();
      await runtime.prepare();
      fake.fail("waitReady", new Error("slow pull"), 1);
      await failedStart();
      expect(await during(() => runtime.start("user-1"))).toEqual([]);
    });

    it("the key is in no log line and no error", async () => {
      const first = [
        "listSandboxes",
        "importProviderProfiles",
        "createProvider",
      ];
      const again = [
        "getProviderProfile",
        "updateProviderProfiles",
        "updateProvider",
      ];
      const inStart = [
        "deleteSandbox",
        "waitDeleted",
        "createSandbox",
        "attachSandboxProvider",
        "waitReady",
        "getSandboxProviderStatus",
      ];
      for (const method of [...first, ...again, ...inStart]) {
        const fake = fakeApi();
        const lines: string[] = [];
        const o = { log: (l: string) => lines.push(l) };
        // The gateway knows the deployment, so the second runtime updates.
        if (again.includes(method)) await runtimeOn(fake.api, o).prepare();
        fake.fail(method, new Error("bad key: meter-key"));
        const runtime = runtimeOn(fake.api, o);
        const errors = [
          await runtime.prepare().catch((e: unknown) => e),
          await runtime.start("user-1").catch((e: unknown) => e),
        ].filter((e) => e !== undefined);
        expect(errors.length, method).toBe(inStart.includes(method) ? 1 : 2);
        for (const e of errors) {
          expect(e, method).toBeInstanceOf(SandboxError);
          expect(inspect(e, { depth: null })).not.toContain("meter-key");
        }
        expect(lines.length, method).toBeGreaterThan(0);
        expect(lines.join("\n")).not.toContain("meter-key");
      }
    });
  });

  describe("the sweep of what a crashed server left", () => {
    const ours = { "aios-deployment": ID };
    const theirs = {
      "aios-deployment": deploymentId("https://b.example"),
    };
    const setup = (left: string[]) => {
      const fake = fakeApi();
      for (const name of left) fake.held.set(name, ours);
      const lines: string[] = [];
      const runtime = runtimeOn(fake.api, { log: (l) => lines.push(l) });
      const times = (method: string) =>
        fake.calls.filter((c) => c[0] === method).length;
      return { fake, lines, runtime, times };
    };
    const own = (user: string) => sandboxName("https://a.example", user);

    it("leftovers with this deployment's label go, and another's stay", async () => {
      const { fake, lines, runtime } = setup(["left-1", "left-2"]);
      fake.held.set("other", theirs);
      fake.held.set("unlabelled", {});
      await runtime.prepare();
      expect([...fake.held.keys()]).toEqual(["other", "unlabelled"]);
      expect(fake.calls[0]).toEqual(listing);
      expect(fake.calls.filter((c) => c[0] === "deleteSandbox")).toEqual(
        ["left-1", "left-2"].map((name) => [
          "deleteSandbox",
          { ...workspace, name, allowMissing: true },
          { timeoutMs: 30_000 },
        ]),
      );
      expect(lines).toEqual([]);
    });

    it("leftovers the gateway refuses to delete open no connection of their own", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const fake = fakeApi();
      for (const name of ["left-1", "left-2"]) fake.held.set(name, ours);
      fake.fail("deleteSandbox", grpcError(9));
      let connections = 0;
      const prepared = runtimeOn(fake.api, {
        connect: async () => {
          connections += 1;
          return fake.api;
        },
      }).prepare();
      await vi.advanceTimersByTimeAsync(90_000);
      await prepared;
      expect(connections).toBe(1);
    });

    it("a second page is read", async () => {
      const { fake, runtime } = setup(["left-1", "left-2", "left-3"]);
      fake.paging.most = 2;
      await runtime.prepare();
      expect([...fake.held.keys()]).toEqual([]);
      expect(fake.calls.slice(0, 2)).toEqual([
        listing,
        [
          "listSandboxes",
          { ...(listing[1] as object), pageToken: "2" },
          listing[2],
        ],
      ]);
    });

    it("the sweep runs once, before the first sandbox, and never after", async () => {
      const { fake, runtime, times } = setup(["left-1"]);
      const { deleteSandbox } = fake.api.raw;
      // The leftover's delete is slow, so a start that did not wait would create first.
      fake.api.raw.deleteSandbox = async (req, o) => {
        if (req.name === "left-1") await flush();
        return deleteSandbox(req, o);
      };
      await Promise.all([runtime.start("user-1"), runtime.start("user-2")]);
      const order = fake.calls.map((c) => c[0]);
      const leftover = fake.calls.findIndex(
        (c) => (c[1] as { name?: string }).name === "left-1",
      );
      expect(leftover).toBeGreaterThan(0);
      expect(order.indexOf("createSandbox")).toBeGreaterThan(leftover);
      // It registers again after this failure, and does not sweep again.
      fake.fail("attachSandboxProvider", new Error("no such provider"), 1);
      await expect(runtime.start("user-3")).rejects.toBeInstanceOf(
        SandboxError,
      );
      await runtime.start("user-3");
      expect(times("listSandboxes")).toBe(1);
      expect([...fake.held.keys()]).toEqual(
        ["user-1", "user-2", "user-3"].map(own),
      );
    });

    it("a sweep that failed fails the start, and the next start sweeps", async () => {
      const { fake, lines, runtime, times } = setup(["left-1"]);
      const refused = Object.assign(new Error("bad key: meter-key"), {
        code: 7,
      });
      fake.fail("listSandboxes", refused, 2);
      await expect(runtime.prepare()).rejects.toBeInstanceOf(SandboxError);
      await expect(runtime.start("user-1")).rejects.toBeInstanceOf(
        SandboxError,
      );
      expect(lines).toEqual([
        "assistant: the gateway is not ready: list (gRPC 7); the next question tries again",
        "assistant: sandbox start failed at sweep: list (gRPC 7)",
      ]);
      expect(times("createSandbox")).toBe(0);
      await runtime.start("user-1");
      expect([...fake.held.keys()]).toEqual([own("user-1")]);
      expect(times("listSandboxes")).toBe(3);
    });

    it("leftovers that cannot be deleted are tried together for 90 seconds, then logged, and stop nobody", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { fake, lines, runtime, times } = setup([
        "stuck-1",
        "stuck-2",
        "left-1",
      ]);
      const { deleteSandbox } = fake.api.raw;
      let tries = 0;
      fake.api.raw.deleteSandbox = async (req, o) => {
        if (!req.name?.startsWith("stuck")) return deleteSandbox(req, o);
        expect(o?.timeoutMs).toBeGreaterThan(0);
        tries += 1;
        throw new Error("bad key: meter-key");
      };
      let started = false;
      const start = runtime.start("user-1").then(() => {
        started = true;
      });
      await vi.advanceTimersByTimeAsync(88_000);
      expect(started).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await start;
      expect(tries).toBe(180);
      expect(lines).toEqual([
        "assistant: sandbox of an earlier server not deleted",
        "assistant: sandbox of an earlier server not deleted",
      ]);
      expect([...fake.held.keys()]).toEqual([
        "stuck-1",
        "stuck-2",
        own("user-1"),
      ]);
      // Not swept again: a sandbox of this process has started.
      await runtime.start("user-2");
      expect(times("listSandboxes")).toBe(1);
      expect(tries).toBe(180);
    });
  });

  it("a provider that cannot be read is a failed start, and the sandbox is deleted", async () => {
    const fake = fakeApi();
    const lines: string[] = [];
    fake.fail("getSandboxProviderStatus", new Error("upstream text"));
    const err = await runtimeOn(fake.api, { log: (l) => lines.push(l) })
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(fake.calls.at(-1)).toEqual(deletion);
    expect(lines).toEqual(["assistant: sandbox start failed at provider"]);
  });

  it("a revoked provider fails the start at once", async () => {
    const fake = fakeApi();
    fake.providerStates[0] = State.REVOKED;
    const err = await runtimeOn(fake.api)
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    const asked = fake.calls.filter((c) => c[0] === "getSandboxProviderStatus");
    expect(asked).toHaveLength(1);
  });

  it("a provider that fails and then recovers is waited for", async () => {
    const fake = fakeApi();
    fake.providerStates.unshift(State.FAILED);
    await runtimeOn(fake.api).start("user-1");
    const asked = fake.calls.filter((c) => c[0] === "getSandboxProviderStatus");
    expect(asked).toHaveLength(2);
  });

  it("a provider that stays pending fails the start after 60 seconds, and not before", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeApi();
      fake.providerStates[0] = State.PENDING;
      let err: unknown;
      const started = runtimeOn(fake.api)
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
    const err = await runtimeOn(fake.api, { log: (l) => lines.push(l) })
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(lines).toEqual(["assistant: sandbox start failed at ready"]);
    expect(String((err as Error).message)).not.toContain("upstream text");
    expect((err as Error).cause).toBeUndefined();
    expect(fake.calls.at(-1)).toEqual(deletion);
  });

  describe("a stopped start", () => {
    /** A start that `stop` aborts, with what it logged. */
    const setup = () => {
      const fake = fakeApi();
      const lines: string[] = [];
      const stop = new AbortController();
      const runtime = runtimeOn(fake.api, { log: (l) => lines.push(l) });
      return { fake, lines, stop, runtime };
    };

    it("a wait for the image ends at once, and the sandbox is deleted", async () => {
      const { fake, lines, stop, runtime } = setup();
      fake.api.sandbox.waitReady = (_name, _seconds, o) =>
        new Promise((_resolve, reject) => {
          o?.signal?.addEventListener("abort", () => reject(sdkError(1)));
          setImmediate(() => stop.abort());
        });
      await expect(runtime.start("user-1", stop.signal)).rejects.toBeInstanceOf(
        SandboxError,
      );
      expect(fake.calls.at(-1)).toEqual(deletion);
      expect(fake.held.size).toBe(0);
      expect(lines).toEqual([]);
    });

    it.each([
      ["deleteSandbox", "waitDeleted"],
      ["waitDeleted", "createSandbox"],
      ["createSandbox", "attachSandboxProvider"],
      ["attachSandboxProvider", "waitReady"],
      ["waitReady", "getSandboxProviderStatus"],
      ["getSandboxProviderStatus", "getSandboxProviderStatus"],
    ])("a stop during %s goes no further", async (during, after) => {
      const { fake, lines, stop, runtime } = setup();
      fake.providerStates.unshift(State.PENDING);
      const { push } = fake.calls;
      fake.calls.push = (...c) => {
        if (c[0]?.[0] === during) stop.abort();
        return push.apply(fake.calls, c);
      };
      await expect(runtime.start("user-1", stop.signal)).rejects.toBeInstanceOf(
        SandboxError,
      );
      const made = fake.calls.map((c) => c[0]);
      // The wait for an old sandbox is given the signal, and the fake does not read it.
      const allowed = during === after || after === "waitDeleted" ? 1 : 0;
      expect(made.filter((c) => c === after)).toHaveLength(allowed);
      expect(fake.calls.at(-1)).toEqual(deletion);
      expect(fake.held.size).toBe(0);
      expect(lines).toEqual([]);
      // Registering again would write over the provider under other people's turns.
      fake.calls.length = 0;
      await runtime.start("user-1");
      expect(registrations(fake.calls)).toEqual([]);
    });

    it("the wait for an old sandbox to go gets the signal", async () => {
      const { fake, stop, runtime } = setup();
      await runtime.start("user-1", stop.signal);
      const wait = fake.calls.find(([method]) => method === "waitDeleted");
      expect(wait?.at(-1)).toEqual({ signal: stop.signal });
    });

    /** A start stopped while it waits for the image. From then on no delete is answered, until `back`. */
    const away = async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { fake, lines, stop, runtime } = setup();
      fake.api.sandbox.waitReady = async () => {
        fake.fail("deleteSandbox", grpcError(14));
        stop.abort();
        throw sdkError(1);
      };
      const state = { fake, lines, ended: false };
      runtime.start("user-1", stop.signal).catch(() => {
        state.ended = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      return state;
    };

    it("its sandbox is deleted once the gateway is back", async () => {
      const s = await away();
      await vi.advanceTimersByTimeAsync(50_000);
      expect(s.ended).toBe(false);
      s.fake.fail("deleteSandbox", grpcError(14), 0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(s.ended).toBe(true);
      expect(s.fake.held.size).toBe(0);
      expect(s.lines).toEqual([]);
    });

    it("a sandbox it cannot delete in 90 seconds is logged, and not as a failed start", async () => {
      const s = await away();
      await vi.advanceTimersByTimeAsync(88_000);
      expect(s.ended).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(s.ended).toBe(true);
      expect(s.lines).toEqual([
        "assistant: sandbox of a stopped start not deleted",
      ]);
    });

    it("a slow create takes its time from the 90 seconds, as a shutdown has 125", async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const { fake, stop, runtime } = setup();
      fake.api.raw.createSandbox = () =>
        new Promise((_resolve, reject) => {
          stop.abort();
          fake.fail("deleteSandbox", grpcError(14));
          setTimeout(() => reject(grpcError(4)), 60_000);
        });
      let ended = false;
      runtime.start("user-1", stop.signal).catch(() => {
        ended = true;
      });
      await vi.advanceTimersByTimeAsync(90_000);
      expect(ended).toBe(true);
    });

    it.each([
      ["sweep", "listSandboxes"],
      ["registration", "importProviderProfiles"],
    ] as const)(
      "a stop during a %s two starts share does not end it for the other",
      async (_, method) => {
        const { fake, lines, stop, runtime } = setup();
        const call = fake.api.raw[method] as (...a: unknown[]) => unknown;
        let release = () => {};
        const gap = new Promise<void>((r) => (release = r));
        Object.assign(fake.api.raw, {
          [method]: async (...a: unknown[]) => {
            await gap;
            return call(...a);
          },
        });
        const first = runtime.start("user-1", stop.signal);
        const second = runtime.start("user-2");
        await flush();
        stop.abort();
        release();
        await expect(first).rejects.toBeInstanceOf(SandboxError);
        await second;
        const made = (m: string) => fake.calls.filter((c) => c[0] === m);
        expect(made(method)).toHaveLength(1);
        expect(made("createSandbox")).toHaveLength(1);
        expect([...fake.held.keys()]).toEqual([
          sandboxName("https://a.example", "user-2"),
        ]);
        expect(lines).toEqual([]);
      },
    );
  });

  it("a failed create also deletes, and a failed cleanup still rejects with SandboxError", async () => {
    const fake = fakeApi();
    fake.fail("createSandbox", new Error("create refused"));
    fake.fail("deleteSandbox", new Error("gateway text"));
    const lines: string[] = [];
    const err = await runtimeOn(fake.api, { log: (l) => lines.push(l) })
      .start("user-1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxError);
    expect(fake.calls.map((c) => c[0])).toEqual([
      "listSandboxes",
      ...FIRST_REGISTRATION,
      "deleteSandbox",
      "deleteSandbox",
    ]);
    expect(lines).toEqual([
      "assistant: sandbox start failed at delete",
      "assistant: sandbox of a failed start not deleted",
    ]);
  });

  it("spawn passes the command, the env and no tty, and pipes both ways", async () => {
    const fake = fakeApi();
    const sandbox = await runtimeOn(fake.api).start("user-1");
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
    const sandbox = await runtimeOn(fake.api).start("user-1");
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
    const sandbox = await runtimeOn(fake.api).start("user-1");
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
    const sandbox = await runtimeOn(fake.api).start("user-1");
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
    const sandbox = await runtimeOn(fake.api).start("user-1");
    const ac = new AbortController();
    const p = sandbox.spawn(["claude"], { env: {}, signal: ac.signal });
    await flush();
    ac.abort();
    expect(await p.exit).not.toBe(0);
  });

  it("an exec that fails to start resolves exit with a non-zero code", async () => {
    const fake = fakeApi();
    fake.execWith(() => Promise.reject(new Error("no such sandbox")));
    const sandbox = await runtimeOn(fake.api).start("user-1");
    const p = sandbox.spawn(["claude"], { env: {} });
    const ended = once(p.stdout, "end");
    p.stdout.resume();
    expect(await p.exit).not.toBe(0);
    await ended;
  });

  it("stop twice deletes once and does not throw", async () => {
    const fake = fakeApi();
    const sandbox = await runtimeOn(fake.api).start("user-1");
    fake.calls.length = 0;
    await sandbox.stop();
    await sandbox.stop();
    expect(fake.calls).toEqual([deletion]);
  });

  const started = async () => {
    const fake = fakeApi();
    const lines: string[] = [];
    const sandbox = await runtimeOn(fake.api, {
      log: (l) => lines.push(l),
    }).start("user-1");
    fake.calls.length = 0;
    return { fake, sandbox, lines };
  };
  const execs = (fake: ReturnType<typeof fakeApi>) =>
    fake.calls.filter((c) => c[0] === "exec");

  it("place sends the files to one exec's standard input, and resolves with the folder", async () => {
    const { fake, sandbox } = await started();
    const files = { "skills/a/SKILL.md": "text", "x.json": "{}" };
    const timeout = vi.spyOn(AbortSignal, "timeout");
    onTestFinished(() => timeout.mockRestore());
    expect(await sandbox.place("abc123", files)).toBe(
      "/sandbox/.aios/skills/abc123",
    );
    expect(timeout.mock.calls).toEqual([[35_000]]);
    expect(execs(fake)).toHaveLength(1);
    const [, name, command, opts] = execs(fake)[0] as [
      string,
      string,
      string[],
      { stdin: Buffer; signal: AbortSignal },
    ];
    expect(opts.signal).toBe(timeout.mock.results[0]?.value);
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

  describe("ready", () => {
    const NAME = sandboxName("https://a.example", "user-1");
    const NONE = new AbortController().signal;
    const TRUE = [
      "exec",
      NAME,
      ["true"],
      { noLoginShell: true, signal: expect.any(AbortSignal) },
    ];
    const waitFor = (seconds: number) => [
      "waitReady",
      NAME,
      seconds,
      { signal: expect.any(AbortSignal) },
    ];
    /** An exec on a silent gateway: it ends when its signal aborts, as the SDK's does. */
    const silent = ((_name, _command, o) =>
      new Promise((_resolve, reject) =>
        o?.signal?.addEventListener("abort", () => reject(sdkError(1))),
      )) as OpenShellApi["sandbox"]["exec"];

    /** The same for a wait, whose error has no code and no cause. */
    const silentWait = ((_name, _seconds, o) =>
      new Promise((_resolve, reject) =>
        o?.signal?.addEventListener("abort", () =>
          reject(new SdkError("connect", "aborted")),
        ),
      )) as OpenShellApi["sandbox"]["waitReady"];

    /** A started sandbox on `kept`. Every connection after it is `fresh`, unless `connectFails` holds an error. */
    const setup = async () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      // Fake timers leave this one alone.
      const limits = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) => {
          const c = new AbortController();
          setTimeout(() => c.abort(), ms);
          return c.signal;
        });
      onTestFinished(() => limits.mockRestore());
      const kept = fakeApi();
      const fresh = fakeApi();
      const lines: string[] = [];
      const connectFails: Error[] = [];
      let connections = 0;
      const sandbox = await runtimeOn(kept.api, {
        log: (l) => lines.push(l),
        connect: async () => {
          if (connections++ === 0) return kept.api;
          const e = connectFails.shift();
          if (e) throw e;
          return fresh.api;
        },
      }).start("user-1");
      kept.calls.length = 0;
      limits.mockClear();
      const state = {
        kept,
        fresh,
        lines,
        connectFails,
        limits,
        sandbox,
        connected: () => connections - 1,
        end: undefined as unknown,
        /** Calls `ready` and leaves how it ended in `end`. */
        wait(signal = NONE) {
          state.end = undefined;
          return sandbox.ready(signal).then(
            () => {
              state.end = "ready";
            },
            (e: unknown) => {
              state.end = e;
            },
          );
        },
      };
      return state;
    };

    it("a healthy sandbox is ready with one exec on the connection it has", async () => {
      const s = await setup();
      await s.wait();
      expect(s.end).toBe("ready");
      expect(s.kept.calls).toEqual([TRUE]);
      expect(s.connected()).toBe(0);
      expect(s.limits.mock.calls).toEqual([[5_000]]);
    });

    it.each([
      ["9, not ready", sdkError(9)],
      ["14, away", sdkError(14)],
      ["4, no supervisor yet", sdkError(4)],
      // What the SDK gives for a gateway that dies during the call.
      ["10, cut off", sdkError(10, new Error("ECONNRESET"))],
      ["1, closed", sdkError(1)],
    ])("ready goes on when the gateway comes back: %s", async (_, error) => {
      const s = await setup();
      s.kept.fail("exec", error);
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(999);
      expect(s.connected()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(s.end).toBe("ready");
      expect(s.kept.calls).toEqual([TRUE]);
      expect(s.fresh.calls).toEqual([waitFor(89), TRUE]);
      expect(s.lines).toEqual([]);
    });

    it("ready goes on when the gateway comes back: 14 from the connect", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      s.connectFails.push(sdkError(14), sdkError(14));
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(3_000);
      await done;
      expect(s.end).toBe("ready");
      expect(s.fresh.calls).toEqual([waitFor(87), TRUE]);
    });

    it("a call cut off by a real gateway's end is one it goes on from", async () => {
      const port = await listen(
        createServer((c) => c.once("data", () => c.resetAndDestroy())),
      );
      const { sandbox: dying } = await OpenShellClient.connect({
        gateway: `http://127.0.0.1:${port}`,
      });
      const { api } = fakeApi();
      const connections = [
        { ...api, sandbox: { ...api.sandbox, exec: dying.exec.bind(dying) } },
      ];
      const sandbox = await runtimeOn(api, {
        connect: async () => connections.shift() ?? api,
      }).start("user-1");
      await sandbox.ready(NONE);
    });

    it("ready does not trust a sandbox that is only marked Ready", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      s.fresh.fail("exec", sdkError(14), 2);
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(2_999);
      expect(s.end).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(s.end).toBe("ready");
      // A new connection for each later round.
      expect(s.connected()).toBe(3);
      expect(s.fresh.calls).toEqual(
        [89, 88, 87].flatMap((left) => [waitFor(left), TRUE]),
      );
    });

    it("ready ends at once for a sandbox that is gone: not_found", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(5));
      await s.wait();
      expect(s.end).toBeInstanceOf(SandboxError);
      expect((s.end as Error).message).not.toContain("gateway text");
      expect((s.end as Error).cause).toBeUndefined();
      expect(s.connected()).toBe(0);
      expect(s.lines).toEqual([
        "assistant: sandbox not ready: refused (gRPC 5)",
      ]);
    });

    it.each([
      "entered error phase",
      "stopped before becoming ready",
      "is suspended; resume it before waiting for ready",
    ])("ready ends at once for a sandbox that is gone: %s", async (message) => {
      const s = await setup();
      s.kept.fail("exec", sdkError(9));
      s.fresh.fail(
        "waitReady",
        new SdkError("connect", `sandbox '${NAME}' ${message}`),
      );
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(1_000);
      await done;
      expect(s.end).toBeInstanceOf(SandboxError);
      expect(s.fresh.calls).toEqual([waitFor(89)]);
      expect(s.lines).toEqual(["assistant: sandbox not ready: refused"]);
    });

    it("ready gives up after 90 seconds: a gateway that stays away", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      s.fresh.fail("exec", sdkError(14));
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(88_000);
      expect(s.end).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      await done;
      expect(s.end).toBeInstanceOf(SandboxError);
      expect(s.lines).toEqual([
        "assistant: sandbox not ready: reach (gRPC 14)",
      ]);
    });

    it("ready gives up after 90 seconds: an exec that never answers", async () => {
      const s = await setup();
      s.kept.api.sandbox.exec = silent;
      s.fresh.api.sandbox.exec = silent;
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(89_999);
      expect(s.end).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(s.end).toBeInstanceOf(SandboxError);
      // A connection that went silent does not take all the time that is left.
      expect(s.limits.mock.calls.flat()).toEqual([
        5_000, 30_000, 30_000, 22_000,
      ]);
    });

    it("a new connection that goes silent is given up for another", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      const { waitReady } = s.fresh.api.sandbox;
      s.fresh.api.sandbox.waitReady = silentWait;
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(31_000);
      s.fresh.api.sandbox.waitReady = waitReady;
      await vi.advanceTimersByTimeAsync(1_000);
      await done;
      expect(s.end).toBe("ready");
      expect(s.connected()).toBe(2);
    });

    it("a gateway that stays silent is logged as not reached", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      s.fresh.api.sandbox.waitReady = silentWait;
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(90_000);
      await done;
      expect(s.end).toBeInstanceOf(SandboxError);
      expect(s.lines).toEqual(["assistant: sandbox not ready: reach"]);
    });

    it("a pause that ends after the 90 seconds makes no call without a limit", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      s.fresh.fail("exec", sdkError(14));
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(500);
      // The machine was suspended during the pause.
      vi.setSystemTime(Date.now() + 120_000);
      await vi.advanceTimersByTimeAsync(500);
      await done;
      expect(s.end).toBeInstanceOf(SandboxError);
      expect(s.fresh.calls).toEqual([waitFor(0.001), TRUE]);
      expect(s.limits.mock.calls.flat()).toEqual([5_000, 1]);
    });

    it("ready resolves when the person stops", async () => {
      const s = await setup();
      const stopped = () => {
        const c = new AbortController();
        c.abort();
        return c.signal;
      };
      await s.wait(stopped());
      expect(s.end).toBe("ready");
      expect(s.kept.calls).toEqual([]);

      // During a call, even one that outlives its signal.
      const { exec } = s.kept.api.sandbox;
      s.kept.api.sandbox.exec = () => new Promise(() => {});
      const during = new AbortController();
      const first = s.wait(during.signal);
      await vi.advanceTimersByTimeAsync(100);
      expect(s.end).toBeUndefined();
      during.abort();
      await first;
      expect(s.end).toBe("ready");

      // In a pause, and then nothing more is asked of the gateway.
      s.kept.api.sandbox.exec = exec;
      s.kept.fail("exec", sdkError(14));
      const between = new AbortController();
      const second = s.wait(between.signal);
      await vi.advanceTimersByTimeAsync(100);
      expect(s.end).toBeUndefined();
      between.abort();
      await second;
      expect(s.end).toBe("ready");
      await vi.advanceTimersByTimeAsync(90_000);
      expect(s.connected()).toBe(0);
      expect(s.lines).toEqual([]);
    });

    it("after ready, the next command uses the new connection", async () => {
      const s = await setup();
      s.kept.fail("exec", sdkError(14));
      const done = s.wait();
      await vi.advanceTimersByTimeAsync(1_000);
      await done;
      s.kept.calls.length = 0;
      s.fresh.calls.length = 0;
      await s.sandbox.place("abc", {});
      s.sandbox.spawn(["claude"], { env: {} });
      // And the next turn's check costs one exec there.
      await s.wait();
      expect(s.kept.calls).toEqual([]);
      expect(s.fresh.calls.map((c) => c[0])).toEqual([
        "exec",
        "execInteractive",
        "exec",
      ]);
      expect(s.connected()).toBe(1);
    });
  });

  describe("log", () => {
    const NAME = sandboxName("https://a.example", "user-1");
    const NET = "NET:OPEN [INFO] ALLOWED claude(7) -> api.anthropic.com:443";
    const logLine = (
      message: string,
      cursor: string,
      source = "sandbox",
      target = "ocsf",
    ) => ({
      cursor,
      payload: { case: "log", value: { source, target, message } },
    });
    const GET = ["get", NAME, { signal: expect.any(AbortSignal) }];
    const watchFrom = (resumeAfterCursor = "") => [
      "watchSandbox",
      {
        ...workspace,
        sandbox: NAME,
        followLogs: true,
        logSources: ["sandbox"],
        logTailLines: 2000,
        resumeAfterCursor,
      },
      { signal: expect.any(AbortSignal) },
    ];

    /** A started sandbox whose log is read into `items`, under fake timers. Every connection is `fake`. */
    const reading = async (
      ...watches: ReturnType<typeof fakeApi>["watches"]
    ) => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const fake = fakeApi();
      const lines: string[] = [];
      let connections = 0;
      let first: OpenShellApi["sandbox"] | undefined;
      const sandbox = await runtimeOn(fake.api, {
        log: (l) => lines.push(l),
        connect: async () => {
          connections += 1;
          // Another object each time, as `log` tells connections apart.
          const sandbox = { ...fake.api.sandbox };
          first ??= sandbox;
          return { ...fake.api, sandbox };
        },
      }).start("user-1");
      fake.calls.length = 0;
      fake.watches.push(...watches);
      const stop = new AbortController();
      const state = {
        fake,
        lines,
        sandbox,
        stop,
        /** The connection the sandbox started on. */
        first: first as unknown as OpenShellApi["sandbox"],
        items: [] as unknown[],
        ended: false,
        connected: () => connections - 1,
      };
      void (async () => {
        for await (const item of sandbox.log(stop.signal))
          state.items.push(item);
        state.ended = true;
      })();
      onTestFinished(() => stop.abort());
      await vi.advanceTimersByTimeAsync(0);
      return state;
    };

    it("log yields the supervisor's network lines and nothing else", async () => {
      const s = await reading({
        events: [
          logLine(NET, "1"),
          logLine(NET, "2", "sandbox", "other"),
          logLine(NET, "3", "gateway"),
          { cursor: "4", payload: { case: "event", value: { message: NET } } },
          { cursor: "", payload: { case: "sandbox", value: {} } },
          {
            cursor: "",
            payload: { case: "warning", value: { message: "dropped 3 lines" } },
          },
        ],
      });
      expect(s.items).toEqual([{ line: NET }, { lost: true }]);
      expect(s.fake.calls).toEqual([GET, watchFrom()]);
    });

    it.each([
      ["ended without an error", undefined, "ended", 0],
      ["refused", grpcError(7), "refused (gRPC 7)", 0],
      ["away", grpcError(14), "reach (gRPC 14)", 1],
      [
        "cut off",
        Object.assign(grpcError(10), { cause: new Error("reset") }),
        "reach (gRPC 10)",
        1,
      ],
    ])(
      "a watch cut on the same gateway goes on after its last line: %s",
      async (_, error, why, connected) => {
        const s = await reading(
          {
            events: [logLine("NET:a", "1"), logLine("x", "2", "gateway")],
            error,
          },
          { events: [logLine("NET:b", "3")], error },
        );
        await vi.advanceTimersByTimeAsync(4_999);
        expect(s.fake.calls).toEqual([GET, watchFrom()]);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.fake.calls).toEqual([GET, watchFrom(), GET, watchFrom("2")]);
        expect(s.connected()).toBe(connected);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(s.fake.calls.at(-1)).toEqual(watchFrom("3"));
        expect(s.items).toEqual([{ line: "NET:a" }, { line: "NET:b" }]);
        // Two outages: a line came between them.
        const line = `assistant: network log cut: ${why}; trying again every 5 seconds`;
        expect(s.lines).toEqual([line, line]);
      },
    );

    it.each([
      ["OUT_OF_RANGE", 11],
      ["INVALID_ARGUMENT, as from another version", 3],
    ])(
      "a watch on a restarted gateway starts over and says lines were lost: %s",
      async (_, code) => {
        const s = await reading(
          { events: [logLine("NET:a", "old")] },
          { error: grpcError(code) },
          { events: [logLine("NET:b", "new")] },
        );
        await vi.advanceTimersByTimeAsync(5_000);
        expect(s.items).toEqual([{ line: "NET:a" }, { lost: true }]);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(s.items).toEqual([
          { line: "NET:a" },
          { lost: true },
          { line: "NET:b" },
        ]);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(s.fake.calls.filter((c) => c[0] === "watchSandbox")).toEqual([
          watchFrom(),
          watchFrom("old"),
          watchFrom(),
          watchFrom("new"),
        ]);
        expect(s.connected()).toBe(0);
      },
    );

    it("a watch goes on after the greatest cursor, and starts from none once that is refused", async () => {
      const s = await reading(
        {
          events: [
            logLine("NET:a", "5"),
            logLine("NET:b", "3"),
            logLine("NET:c", ""),
          ],
        },
        { error: grpcError(11) },
        { events: [logLine("NET:d", "1")] },
      );
      await vi.advanceTimersByTimeAsync(15_000);
      expect(s.fake.calls.filter((c) => c[0] === "watchSandbox")).toEqual([
        watchFrom(),
        watchFrom("5"),
        watchFrom(),
        watchFrom("1"),
      ]);
    });

    it("a watch cut before its first line says lines may be lost", async () => {
      const s = await reading({ error: grpcError(14) });
      expect(s.items).toEqual([{ lost: true }]);
    });

    it("a snapshot is not a line: a watch cut after one is the same outage", async () => {
      const events = [{ cursor: "", payload: { case: "sandbox", value: {} } }];
      const s = await reading(
        { events, error: grpcError(14) },
        { events, error: grpcError(14) },
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(s.lines).toHaveLength(1);
    });

    it("a long outage is one log line, and a new connection only after no answer", async () => {
      const s = await reading({ events: [logLine("NET:a", "1")] });
      s.fake.fail("get", sdkError(14), 60);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(s.connected()).toBe(0);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(s.connected()).toBe(60);
      expect(s.items).toEqual([{ line: "NET:a" }]);
      expect(s.lines).toEqual([
        "assistant: network log cut: ended; trying again every 5 seconds",
      ]);
      expect(s.fake.calls.at(-1)).toEqual(watchFrom("1"));
      // The next command has the connection that answered, and no other is made.
      await s.sandbox.ready(new AbortController().signal);
      expect(s.connected()).toBe(60);
    });

    it("a watch on a connection that ready replaced goes on after its last line on the new one", async () => {
      const s = await reading(
        { events: [logLine("NET:a", "1")], open: true },
        { events: [logLine("NET:b", "2")], open: true },
      );
      s.fake.fail("exec", sdkError(14), 1);
      const ready = s.sandbox.ready(s.stop.signal);
      await vi.advanceTimersByTimeAsync(1_000);
      await ready;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(s.fake.calls.at(-1)).toEqual(watchFrom("1"));
      expect(s.items).toEqual([{ line: "NET:a" }, { line: "NET:b" }]);
      // Not another of the log's own.
      expect(s.connected()).toBe(1);
      expect(s.lines).toEqual([
        "assistant: network log cut: reach (gRPC 1); trying again every 5 seconds",
      ]);
    });

    it("a gateway that stays silent is given up for a new connection after 30 seconds", async () => {
      const limits = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) => {
          const c = new AbortController();
          setTimeout(() => c.abort(), ms);
          return c.signal;
        });
      onTestFinished(() => limits.mockRestore());
      const s = await reading({ events: [logLine("NET:a", "1")] });
      // Both connections share this one.
      let silent = true;
      const s2 = s.fake.api.sandbox;
      s2.get = ((_: string, o: { signal: AbortSignal }) =>
        silent
          ? new Promise((_resolve, reject) =>
              o.signal.addEventListener("abort", () => reject(sdkError(1))),
            )
          : Promise.resolve({})) as typeof s2.get;
      s.fake.fail("get", sdkError(14), 1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(s.connected()).toBe(1);
      await vi.advanceTimersByTimeAsync(30_000);
      silent = false;
      expect(s.connected()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(s.connected()).toBe(2);
      expect(s.fake.calls.at(-1)).toEqual(watchFrom("1"));
    });

    it("a watch on a sandbox that is gone ends", async () => {
      const gone = await reading({
        events: [logLine("NET:a", "1")],
        error: grpcError(5),
      });
      expect(gone.items).toEqual([{ line: "NET:a" }, { lost: true }]);
      expect(gone.ended).toBe(true);
      expect(gone.lines).toEqual([]);

      const later = await reading({ events: [logLine("NET:a", "1")] });
      later.fake.fail("get", sdkError(5));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(later.items).toEqual([{ line: "NET:a" }, { lost: true }]);
      expect(later.ended).toBe(true);
      expect(later.fake.calls).toEqual([GET, watchFrom(), GET]);
    });

    it("an aborted watch does not open again", async () => {
      const open = await reading();
      open.stop.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(open.ended).toBe(true);
      expect(open.items).toEqual([]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(open.fake.calls).toEqual([GET, watchFrom()]);
      expect(open.lines).toEqual([]);
    });

    it("an abort while no watch is open ends the log at once, and says lines may be lost", async () => {
      const paused = await reading({ events: [logLine("NET:a", "1")] });
      await vi.advanceTimersByTimeAsync(1_000);
      paused.stop.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(paused.ended).toBe(true);
      expect(paused.items).toEqual([{ line: "NET:a" }, { lost: true }]);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(paused.fake.calls).toEqual([GET, watchFrom()]);

      const asking = await reading({ events: [logLine("NET:a", "1")] });
      asking.first.get = (_, o) =>
        new Promise((_resolve, reject) =>
          o?.signal?.addEventListener("abort", () => reject(sdkError(1))),
        );
      await vi.advanceTimersByTimeAsync(6_000);
      asking.stop.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(asking.ended).toBe(true);
      expect(asking.items).toEqual([{ line: "NET:a" }, { lost: true }]);
    });
  });
});

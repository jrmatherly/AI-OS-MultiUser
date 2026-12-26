import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { OpenShellClient } from "@ai-openshell/sdk";
import { ProviderReadinessState } from "@ai-openshell/sdk/raw";
import type { AssistantConfig } from "@aios/core";
import {
  deploymentId,
  grpcCode,
  type ProviderApi,
  registerProvider,
  StepError,
  unanswered,
  WORKSPACE,
} from "./provider.js";
import { type Sandbox, SandboxError, type SandboxRuntime } from "./sandbox.js";

export type OpenShellApi = {
  sandbox: Pick<
    OpenShellClient["sandbox"],
    "waitReady" | "execInteractive" | "exec" | "get" | "waitDeleted"
  >;
  raw: Pick<
    OpenShellClient["raw"],
    | "createSandbox"
    | "listSandboxes"
    | "deleteSandbox"
    | "attachSandboxProvider"
    | "getSandboxProviderStatus"
    | "watchSandbox"
  > &
    ProviderApi;
};

export type OpenShellOptions = {
  deployment: string; // the server's public URL
  meterKey: string;
  connect?: () => Promise<OpenShellApi>; // tests only
  binaries?: string[]; // the real-sandbox suite adds curl
  log?: (line: string) => void;
  /** Tests shorten these. */
  deadlines?: Partial<typeof DEADLINES>;
};

/**
 * Milliseconds: one short call, each of a registration's five, a create, a
 * placing of the skills, whose own limit in the sandbox is 30 seconds, all the
 * tries to delete one sandbox, the first check that a sandbox still answers, and
 * all the checks before a turn. A gateway's restart takes about 50 seconds, and a
 * server that shuts down has 125.
 */
const DEADLINES = {
  call: 30_000,
  register: 10_000,
  create: 60_000,
  place: 35_000,
  stop: 90_000,
  answer: 5_000,
  ready: 90_000,
};
/** Between two tries of a stop or of a check. */
const PAUSE_MS = 1_000;
/** Between two tries to read a sandbox's log. */
const LOG_PAUSE_MS = 5_000;
/** Ends early when `signal` aborts. */
const pause = (ms = PAUSE_MS, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
  });

/** gRPC's FailedPrecondition: the gateway is back, and the sandbox is not yet. */
const NOT_READY = 9;
/** gRPC's NotFound: the sandbox is gone. */
const NOT_FOUND = 5;
/** gRPC's InvalidArgument and OutOfRange: the gateway does not know the cursor. It restarted, or dropped that line. */
const CURSOR_REFUSED: unknown[] = [3, 11];

const PROVIDER_READY_MS = 60_000;
const PROVIDER_POLL_MS = 250;

/**
 * A sandbox is Ready before its provider is: until the supervisor installs the
 * credential and the network rule, the process has no key and reaches no host.
 */
async function waitProviderReady(
  api: OpenShellApi,
  name: string,
  provider: string,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + PROVIDER_READY_MS;
  for (;;) {
    signal?.throwIfAborted();
    const { status } = await api.raw.getSandboxProviderStatus(
      {
        ...WORKSPACE,
        sandbox: name,
        provider,
      },
      { signal: AbortSignal.timeout(Math.max(0, deadline - Date.now())) },
    );
    const state = status?.state;
    if (state === ProviderReadinessState.READY) return;
    // FAILED is not final: OpenShell works the state out again at each query, so it is polled like PENDING.
    if (state === ProviderReadinessState.REVOKED || Date.now() >= deadline) {
      throw new Error("provider not ready");
    }
    await new Promise((r) => setTimeout(r, PROVIDER_POLL_MS));
  }
}

/** The label that tells this deployment's sandboxes from another's. Its value is the deploymentId. */
const LABEL = "aios-deployment";

// OpenShell refuses a sandbox name over 19 characters, so `aios-` leaves 14.
const NAME_HASH_CHARS = 14;

/** One gateway can serve several deployments, so the name holds the deployment too. */
export function sandboxName(deployment: string, userId: string): string {
  const hash = createHash("sha256").update(`${deployment}\n${userId}`);
  return `aios-${hash.digest("hex").slice(0, NAME_HASH_CHARS)}`;
}

/**
 * Throws when a certificate file cannot be read. `log` gets the step a failed
 * prepare, start or stop ended at, and how a placing of the skills failed.
 */
export function openShellRuntime(
  cfg: AssistantConfig,
  o: OpenShellOptions,
): SandboxRuntime & {
  /** Makes the gateway ready for this deployment: deletes the sandboxes an earlier server left, and registers the provider. Logs a failure and rejects with SandboxError. A start does it again when it failed. */
  prepare(): Promise<void>;
} {
  const { deployment, log = () => {} } = o;
  const id = deploymentId(deployment);
  const provider = `aios-${id}`;
  const ms = { ...DEADLINES, ...o.deadlines };
  const readTls = () =>
    cfg.tls && {
      caCert: readFileSync(cfg.tls.ca),
      clientCert: readFileSync(cfg.tls.cert),
      clientKey: readFileSync(cfg.tls.key),
    };
  readTls(); // a wrong path stops the server, not the first question
  /**
   * A new connection, with the certificate files as they are now. Calls on a
   * connection that went silent keep timing out. The SDK has no close: an
   * unused one ends after 15 minutes, but one whose TLS handshake never
   * finished may stay open for as long as the other side holds it.
   */
  const connect: () => Promise<OpenShellApi> =
    o.connect ??
    (async () =>
      OpenShellClient.connect({ gateway: cfg.gatewayUrl, ...readTls() }));
  const deleteSandbox = (
    api: OpenShellApi,
    name: string,
    timeoutMs = ms.call,
  ) =>
    api.raw.deleteSandbox(
      { ...WORKSPACE, name, allowMissing: true },
      { timeoutMs },
    );
  /**
   * Tries until the sandbox is deleted or `deadline` is over: the pool asks once
   * and forgets the person. The SDK cannot close a connection, so one the
   * gateway answers on is kept: `api`, when given, then each new one.
   */
  const remove = async (
    name: string,
    api?: OpenShellApi,
    deadline = Date.now() + ms.stop,
  ) => {
    let conn = api;
    for (;;) {
      try {
        // At least 1: a pause can end late, and the SDK reads a limit of 0 or less as none.
        const left = Math.max(1, deadline - Date.now());
        conn ??= await connect();
        await deleteSandbox(conn, name, Math.min(ms.call, left));
        return;
      } catch (e) {
        if (Date.now() + PAUSE_MS >= deadline) throw e;
        if (unanswered(e)) conn = undefined;
        await pause();
      }
    }
  };

  /**
   * Deletes every sandbox with this deployment's label. All at once, so a long
   * list takes no longer than its slowest delete, which `remove` ends. One that
   * will not go is logged and left: it must not keep everyone from the assistant.
   */
  const sweep = async (api: OpenShellApi) => {
    const names: string[] = [];
    let pageToken: string | undefined;
    do {
      const page = await api.raw
        .listSandboxes(
          {
            ...WORKSPACE,
            labelSelector: `${LABEL}=${id}`,
            pageSize: 1000,
            pageToken,
          },
          { timeoutMs: ms.call },
        )
        .catch((e) => {
          throw new StepError("list", e);
        });
      names.push(...page.sandboxes.flatMap((s) => s.metadata?.name ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    await Promise.all(
      names.map((name) =>
        remove(name, api).catch(() =>
          log("assistant: sandbox of an earlier server not deleted"),
        ),
      ),
    );
  };
  let swept: Promise<void> | undefined;
  /**
   * The one sweep of this process. Every start waits for it before it creates
   * anything, and once it is through it is never made again, so it cannot meet
   * a sandbox of this process.
   */
  const sweepOnce = (api: OpenShellApi) => {
    swept ??= sweep(api).catch((e) => {
      swept = undefined;
      throw e;
    });
    return swept;
  };

  let registered: Promise<void> | undefined;
  /** The registration all starts share. It goes when it fails, so the next start makes a new one. */
  const register = (api: OpenShellApi) => {
    registered ??= registerProvider(
      api.raw,
      {
        id: provider,
        meterUrl: cfg.meterUrl,
        meterKey: o.meterKey,
        binaries: o.binaries,
      },
      ms.register,
    ).catch((e) => {
      registered = undefined;
      throw e;
    });
    return registered;
  };

  return {
    async prepare() {
      try {
        const api = await connect();
        await sweepOnce(api);
        await register(api);
      } catch (e) {
        // Anything else is a connect that failed.
        const message = e instanceof StepError ? e.message : "reach";
        log(
          `assistant: the gateway is not ready: ${message}; the next question tries again`,
        );
        throw new SandboxError("The gateway is not ready");
      }
    },
    async start(userId, signal) {
      const name = sandboxName(deployment, userId);
      let api: OpenShellApi;
      let registration: Promise<void> | undefined;
      let step = "connect";
      let stoppedAt = 0;
      signal?.addEventListener("abort", () => (stoppedAt = Date.now()), {
        once: true,
      });
      const next = (to: string) => {
        signal?.throwIfAborted();
        step = to;
      };
      try {
        api = await connect();
        next("sweep");
        await sweepOnce(api);
        next("register");
        registration = register(api);
        await registration;
        next("delete");
        await deleteSandbox(api, name);
        await api.sandbox.waitDeleted(name, 60, { signal });
        next("create");
        await api.raw.createSandbox(
          {
            ...WORKSPACE,
            name,
            labels: { [LABEL]: id },
            spec: {
              template: {
                image: cfg.image,
                resources: { requests: { cpu: "100m", memory: "192Mi" } },
              },
            },
          },
          { timeoutMs: ms.create },
        );
        next("attach");
        await api.raw.attachSandboxProvider(
          { ...WORKSPACE, sandbox: name, provider },
          { timeoutMs: ms.call },
        );
        next("ready");
        // A node's first sandbox waits for the image's pull.
        await api.sandbox.waitReady(name, 600, { signal });
        next("provider");
        await waitProviderReady(api, name, provider, signal);
      } catch (e) {
        const stopped = signal?.aborted === true;
        // Nothing else logs why: the person sees only that the assistant could not start.
        const detail = e instanceof StepError ? `: ${e.message}` : "";
        if (!stopped)
          log(`assistant: sandbox start failed at ${step}${detail}`);
        // The gateway may have lost the provider. Not at any other step: registering
        // again writes over it under other people's turns. Not when another start already has.
        if (
          !stopped &&
          (step === "attach" || step === "provider") &&
          registered === registration
        )
          registered = undefined;
        // A failed start gets one try, as the person waits for the answer, and their next start deletes it too. A stopped
        // one may be of a person who was removed. Its time runs from the stop, for a shutdown, but one call always fits.
        await (stopped
          ? remove(
              name,
              undefined,
              Math.max(stoppedAt + ms.stop, Date.now() + ms.call),
            )
          : connect().then((fresh) => deleteSandbox(fresh, name))
        ).catch(() =>
          log(
            `assistant: sandbox of a ${stopped ? "stopped" : "failed"} start not deleted`,
          ),
        );
        // The gateway's text may name its hosts or policy, and this reaches the member.
        throw new SandboxError("The sandbox did not start");
      }
      return openShellSandbox(api, name, {
        log,
        ms,
        connect,
        remove: () => remove(name),
      });
    },
  };
}

const SKILLS_ROOT = "/sandbox/.aios/skills";

/** Run as `node -e PLACE <folder>`: removes the folder's parent whole, then writes the files on stdin (JSON) under the folder. */
const PLACE = `const fs = require("node:fs"), path = require("node:path");
const dir = process.argv[1];
const files = JSON.parse(fs.readFileSync(0, "utf8"));
fs.rmSync(path.dirname(dir), { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
for (const [file, text] of Object.entries(files)) {
  const to = path.join(dir, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, text);
}`;

const placeable = (name: string, files: Record<string, string>) =>
  /^[a-z0-9]+$/.test(name) &&
  Object.keys(files).every(
    (f) => !f.startsWith("/") && !f.split("/").includes(".."),
  );

function openShellSandbox(
  first: OpenShellApi,
  name: string,
  {
    log,
    ms,
    connect,
    remove,
  }: {
    log: (line: string) => void;
    ms: typeof DEADLINES;
    connect: () => Promise<OpenShellApi>;
    remove: () => Promise<void>;
  },
): Sandbox {
  /** The connection the next command uses. */
  let api = first;
  /** Aborts when `api` is replaced. */
  let replaced = new AbortController();
  const use = (fresh: OpenShellApi) => {
    api = fresh;
    replaced.abort();
    replaced = new AbortController();
  };
  let stopped: Promise<void> | undefined;
  /** Runs `true` in the sandbox until it answers, `ms.ready` is over or `signal` aborts. */
  const check = async (signal: AbortSignal) => {
    const deadline = Date.now() + ms.ready;
    for (let round = 1; !signal.aborted; round++) {
      // At least 1, as in `remove`.
      const left = Math.max(1, deadline - Date.now());
      // A connection that went silent must not take all the time that is left.
      const limit = AbortSignal.timeout(
        round === 1 ? ms.answer : Math.min(ms.call, left),
      );
      const o = { signal: AbortSignal.any([signal, limit]) };
      try {
        if (round > 1) {
          use(await connect());
          await api.sandbox.waitReady(name, left / 1000, o);
        }
        // Not `waitReady` alone: a restarted gateway calls a sandbox Ready that it cannot reach yet.
        await api.sandbox.exec(name, ["true"], { noLoginShell: true, ...o });
        return;
      } catch (e) {
        if (signal.aborted) return;
        const again =
          limit.aborted || unanswered(e) || grpcCode(e) === NOT_READY;
        if (!again || Date.now() + PAUSE_MS >= deadline) {
          const why = limit.aborted
            ? "reach"
            : new StepError("refused", e).message;
          log(`assistant: sandbox not ready: ${why}`);
          throw new SandboxError("The sandbox is not ready");
        }
      }
      await pause();
    }
  };
  return {
    async ready(signal) {
      if (signal.aborted) return;
      const aborted = new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      await Promise.race([check(signal), aborted]);
    },
    spawn(command, { env, signal }) {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const killer = new AbortController();
      const exit = api.sandbox
        .execInteractive(name, command, {
          tty: false,
          workdir: "/sandbox",
          environment: env,
          noLoginShell: true,
          signal: signal
            ? AbortSignal.any([signal, killer.signal])
            : killer.signal,
        })
        .then(async (s) => {
          // Writes made before the exec started wait in `stdin` until now.
          stdin.on("data", (d: Buffer) => {
            try {
              s.write(d);
            } catch {} // the exec has ended; its exit code says how
          });
          stdin.on("end", () => s.closeInput());
          for await (const ev of s.output) {
            if ("stream" in ev && ev.stream === "stdout") stdout.write(ev.data);
          }
          return await s.done;
        })
        .catch(() => 1)
        .finally(() => stdout.end());
      return { stdin, stdout, exit, kill: () => killer.abort() };
    },
    async place(folder, files) {
      if (!placeable(folder, files))
        throw new SandboxError("The skills could not be placed");
      const dir = `${SKILLS_ROOT}/${folder}`;
      const res = await api.sandbox
        .exec(name, ["node", "-e", PLACE, dir], {
          stdin: Buffer.from(JSON.stringify(files)),
          workdir: "/sandbox",
          noLoginShell: true,
          timeoutSecs: 30,
          // The gateway keeps the limit above. A silent one needs one of ours.
          signal: AbortSignal.timeout(ms.place),
        })
        .catch((e: unknown) => {
          log(
            `assistant: skills place exec failed: ${e instanceof Error ? e.name : typeof e}`,
          );
        });
      if (res !== undefined && res.exitCode !== 0)
        log(`assistant: skills place exited ${res.exitCode}`);
      // The gateway's text and the script's may name paths, and this can reach the member.
      if (res?.exitCode !== 0)
        throw new SandboxError("The skills could not be placed");
      return dir;
    },
    async *log(signal) {
      let cursor = "";
      /** The connection the gateway last gave no answer on. */
      let dead: OpenShellApi | undefined;
      /** From a watch's end to the next line. */
      let cut = false;
      for (;;) {
        let open = false;
        let error: unknown;
        // `ready` may replace `api` meanwhile.
        let conn = api;
        try {
          if (conn === dead) {
            conn = await connect();
            use(conn);
          }
          const watched = AbortSignal.any([signal, replaced.signal]);
          const limit = AbortSignal.timeout(ms.call);
          // The watch has no limit of its own, so a silent connection must show here.
          await conn.sandbox.get(name, {
            signal: AbortSignal.any([watched, limit]),
          });
          open = true;
          // Not the SDK's `watchLogs`: it tries again by itself after a gRPC 14, and tells nobody.
          for await (const ev of conn.raw.watchSandbox(
            {
              ...WORKSPACE,
              sandbox: name,
              followLogs: true,
              logSources: ["sandbox"],
              logTailLines: 2000,
              resumeAfterCursor: cursor,
            },
            { signal: watched },
          )) {
            // The greater, as OpenShell's contract for a cursor says. An empty one is never greater.
            if (ev.cursor > cursor) cursor = ev.cursor;
            const { payload } = ev;
            if (payload.case !== "log" && payload.case !== "warning") continue;
            cut = false;
            if (payload.case === "warning") yield { lost: true as const };
            // OpenShell sets source and target, not the line's text, so a process cannot pass for the supervisor by printing.
            else if (
              payload.value.source === "sandbox" &&
              payload.value.target === "ocsf"
            )
              yield { line: payload.value.message };
          }
        } catch (e) {
          error = e;
        }
        if (!signal.aborted) {
          if (grpcCode(error) === NOT_FOUND) {
            yield { lost: true as const };
            return;
          }
          if (unanswered(error)) dead = conn;
          if (CURSOR_REFUSED.includes(grpcCode(error))) cursor = "";
          // Without a cursor nothing shows whether the gateway is the same one.
          if (cursor === "") yield { lost: true as const };
          if (!cut) {
            const step = error === undefined ? "ended" : "refused";
            const why = new StepError(step, error).message;
            log(
              `assistant: network log cut: ${why}; trying again every 5 seconds`,
            );
          }
          cut = true;
          open = false;
          await pause(LOG_PAUSE_MS, signal);
        }
        if (signal.aborted) {
          // Stopped with no watch open: what came since the last line is not read.
          if (!open) yield { lost: true as const };
          return;
        }
      }
    },
    stop() {
      stopped ??= remove().catch(() => {
        log("assistant: sandbox stop failed at delete");
        throw new SandboxError("The sandbox did not stop");
      });
      return stopped;
    },
  };
}

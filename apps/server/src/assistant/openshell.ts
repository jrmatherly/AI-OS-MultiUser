import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { OpenShellClient } from "@ai-openshell/sdk";
import { ProviderReadinessState } from "@ai-openshell/sdk/raw";
import type { AssistantConfig } from "@aios/core";
import { type Sandbox, SandboxError, type SandboxRuntime } from "./sandbox.js";

export type OpenShellApi = {
  sandbox: Pick<
    OpenShellClient["sandbox"],
    | "create"
    | "waitReady"
    | "attachProvider"
    | "execInteractive"
    | "exec"
    | "watchLogs"
    | "delete"
    | "waitDeleted"
  >;
  raw: Pick<OpenShellClient["raw"], "getSandboxProviderStatus">;
};
type SandboxApi = OpenShellApi["sandbox"];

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
): Promise<void> {
  const deadline = Date.now() + PROVIDER_READY_MS;
  for (;;) {
    const { status } = await api.raw.getSandboxProviderStatus(
      {
        workspaceScope: { selection: { case: "workspace", value: "default" } },
        sandbox: name,
        provider,
      },
      // No call has a deadline of its own, so a gateway that never answers would hold the start.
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

// OpenShell refuses a sandbox name over 19 characters, so `aios-` leaves 14.
const NAME_HASH_CHARS = 14;

/** One gateway can serve several deployments, so the name holds the deployment too. */
export function sandboxName(deployment: string, userId: string): string {
  const hash = createHash("sha256").update(`${deployment}\n${userId}`);
  return `aios-${hash.digest("hex").slice(0, NAME_HASH_CHARS)}`;
}

/**
 * `deployment` is the server's public URL. `client` is for tests; without it the
 * runtime connects from `cfg`. `log` gets the step a failed start stopped at,
 * and how a placing of the skills failed.
 */
export function openShellRuntime(
  cfg: AssistantConfig,
  deployment: string,
  client?: OpenShellApi,
  log: (line: string) => void = () => {},
): SandboxRuntime {
  const tls = cfg.tls && {
    caCert: readFileSync(cfg.tls.ca),
    clientCert: readFileSync(cfg.tls.cert),
    clientKey: readFileSync(cfg.tls.key),
  };
  let api: Promise<OpenShellApi> | undefined =
    client && Promise.resolve(client);
  const connect = () =>
    (api ??= OpenShellClient.connect({ gateway: cfg.gatewayUrl, ...tls }));

  return {
    async start(userId) {
      const name = sandboxName(deployment, userId);
      let sb: SandboxApi | undefined;
      let step = "connect";
      try {
        const api = await connect();
        sb = api.sandbox;
        step = "delete";
        await sb.delete(name, { allowMissing: true });
        await sb.waitDeleted(name, 60);
        step = "create";
        await sb.create({ name, image: cfg.image });
        step = "attach";
        await sb.attachProvider(name, cfg.provider);
        step = "ready";
        await sb.waitReady(name, 120);
        step = "provider";
        await waitProviderReady(api, name, cfg.provider);
      } catch {
        // The step only: the answer is a 503, which nothing else logs.
        log(`assistant: sandbox start failed at ${step}`);
        await sb?.delete(name, { allowMissing: true }).catch(() => {});
        // The gateway's text may name its hosts or policy, and this reaches the member.
        throw new SandboxError("The sandbox did not start");
      }
      return openShellSandbox(sb, name, log);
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
  sb: SandboxApi,
  name: string,
  log: (line: string) => void,
): Sandbox {
  let stopped: Promise<void> | undefined;
  return {
    spawn(command, { env, signal }) {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const killer = new AbortController();
      const exit = sb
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
      const res = await sb
        .exec(name, ["node", "-e", PLACE, dir], {
          stdin: Buffer.from(JSON.stringify(files)),
          workdir: "/sandbox",
          noLoginShell: true,
          timeoutSecs: 30,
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
      let error: unknown;
      try {
        for await (const ev of sb.watchLogs(name, {
          followLogs: true,
          logSources: ["sandbox"],
          logTailLines: 2000,
          signal,
        })) {
          // OpenShell sets source and target, not the line's text, so a process cannot pass for the supervisor by printing.
          if (ev.kind === "warning") yield { lost: true as const };
          else if (
            ev.kind === "log" &&
            ev.line.source === "sandbox" &&
            ev.line.target === "ocsf"
          )
            yield { line: ev.line.message };
        }
      } catch (e) {
        error = e;
      }
      // A live sandbox's watch ends only when aborted: a throw or an early end (a gateway restart) drops lines.
      if (signal.aborted) return;
      yield { lost: true as const };
      if (error !== undefined) throw error;
    },
    stop() {
      stopped ??= sb.delete(name, { allowMissing: true }).then(() => {});
      return stopped;
    },
  };
}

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
    const { status } = await api.raw.getSandboxProviderStatus({
      workspaceScope: { selection: { case: "workspace", value: "default" } },
      sandbox: name,
      provider,
    });
    if (status?.state === ProviderReadinessState.READY) return;
    if (Date.now() >= deadline) throw new Error("provider not ready");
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

/** `deployment` is the server's public URL. `client` is for tests; without it the runtime connects from `cfg`. */
export function openShellRuntime(
  cfg: AssistantConfig,
  deployment: string,
  client?: OpenShellApi,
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
      try {
        const api = await connect();
        sb = api.sandbox;
        await sb.delete(name, { allowMissing: true });
        await sb.waitDeleted(name, 60);
        await sb.create({ name, image: cfg.image });
        await sb.attachProvider(name, cfg.provider);
        await sb.waitReady(name, 120);
        await waitProviderReady(api, name, cfg.provider);
      } catch {
        await sb?.delete(name, { allowMissing: true }).catch(() => {});
        // The gateway's text may name its hosts or policy, and this reaches the member.
        throw new SandboxError("The sandbox did not start");
      }
      return openShellSandbox(sb, name);
    },
  };
}

function openShellSandbox(sb: SandboxApi, name: string): Sandbox {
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
    stop() {
      stopped ??= sb.delete(name, { allowMissing: true }).then(() => {});
      return stopped;
    },
  };
}

import { createHash } from "node:crypto";
import { type OpenShellClient, SdkError } from "@ai-openshell/sdk";
import {
  NetworkAccessPreset,
  NetworkEnforcementMode,
  ProviderProfileCategory,
} from "@ai-openshell/sdk/raw";

/** The raw calls a registration makes. */
export type ProviderApi = Pick<
  OpenShellClient["raw"],
  | "importProviderProfiles"
  | "getProviderProfile"
  | "updateProviderProfiles"
  | "createProvider"
  | "updateProvider"
>;
type ImportRequest = Parameters<ProviderApi["importProviderProfiles"]>[0];
type ProviderProfileInit = NonNullable<
  NonNullable<ImportRequest["profiles"]>[number]["profile"]
>;

export const WORKSPACE = {
  workspaceScope: { selection: { case: "workspace", value: "default" } },
} as const;

/** The image's real `claude`: OpenShell refuses the /usr/local/bin link. */
export const CLAUDE_PATH =
  "/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe";

/** gRPC's AlreadyExists, as the raw client's error carries it. */
const ALREADY_EXISTS = 6;

/** Canceled, DeadlineExceeded and Unavailable: what the client gives for a refused certificate, a silent gateway and one that is away. */
const NOT_REACHED = [1, 4, 14];

/** The client's error in `e`. A sandbox call of the SDK wraps it, or has none when the SDK itself objects. */
const rawError = (e: unknown) =>
  ((e instanceof SdkError ? e.cause : e) ?? {}) as {
    code?: unknown;
    cause?: unknown;
  };

/** The gRPC code of `e`, from a raw call or a sandbox call of the SDK. */
export const grpcCode = (e: unknown) => rawError(e).code;

/**
 * No answer came to a call that threw `e`, or the gateway could not reach the sandbox: codes 4 and 14 say either. Its
 * connection may be dead.
 */
export function unanswered(e: unknown): boolean {
  const { code, cause } = rawError(e);
  // The client's own failures have a cause. An answer of the gateway has none.
  return cause !== undefined || NOT_REACHED.includes(code as number);
}

/**
 * A failed call to the gateway. Its message is `step`, or `reach` when
 * `unanswered`, and the gRPC code. It holds nothing the gateway wrote, which
 * may quote a key, so a log may have it.
 */
export class StepError extends Error {
  constructor(step: string, e: unknown) {
    const code = grpcCode(e);
    const word = unanswered(e) ? "reach" : step;
    super(typeof code === "number" ? `${word} (gRPC ${code})` : word);
  }
}

/** 14 hex characters of the SHA-256 of the deployment's public URL. Names its profile, provider and label. */
export function deploymentId(publicUrl: string): string {
  return createHash("sha256").update(publicUrl).digest("hex").slice(0, 14);
}

/**
 * The sandbox holds a placeholder for the meter's access key. OpenShell's proxy
 * puts the key in the x-api-key header of requests from `binaries` to the
 * meter, and of no other. `binaries` is for the real-sandbox suite, which adds curl.
 */
export function meterProfile(
  id: string,
  meterUrl: string,
  binaries: string[] = [CLAUDE_PATH],
): ProviderProfileInit {
  const { hostname, port, protocol } = new URL(meterUrl);
  return {
    id,
    displayName: "AI OS model meter",
    description:
      "The AI OS server's model meter, for the assistant's claude process",
    category: ProviderProfileCategory.INFERENCE,
    inferenceCapable: true,
    credentials: [
      {
        name: "api_key",
        description: "The meter's access key",
        envVars: ["ANTHROPIC_API_KEY"],
        required: true,
        authStyle: "header",
        headerName: "x-api-key",
      },
    ],
    discovery: { credentials: ["api_key"] },
    endpoints: [
      {
        host: hostname,
        // A URL leaves out its scheme's own port.
        port: Number(port) || (protocol === "https:" ? 443 : 80),
        protocol: "rest",
        access: NetworkAccessPreset.READ_WRITE,
        enforcement: NetworkEnforcementMode.ENFORCE,
      },
    ],
    binaries: binaries.map((path) => ({ path })),
  };
}

/**
 * Makes the profile and the provider `p.id`, or writes over the ones there. It
 * always writes: the gateway never shows the key it holds, so a changed one
 * cannot be seen. Rejects with a StepError, for the log and no member.
 * `timeoutMs` bounds each call and must be over 0, which means no limit.
 */
export async function registerProvider(
  raw: ProviderApi,
  p: { id: string; meterUrl: string; meterKey: string; binaries?: string[] },
  timeoutMs: number,
): Promise<void> {
  const o = { timeoutMs };
  const item = {
    source: "aios",
    profile: meterProfile(p.id, p.meterUrl, p.binaries),
  };
  const provider = {
    metadata: { name: p.id },
    type: p.id,
    profileWorkspace: "default",
    credentials: { ANTHROPIC_API_KEY: p.meterKey },
  };
  let step = "profile";
  try {
    // Not linted first: lint calls a profile that is already there an error.
    const { imported } = await raw.importProviderProfiles(
      { ...WORKSPACE, profiles: [item] },
      o,
    );
    if (!imported) {
      // It is there already, or it is invalid, and then this throws NotFound.
      const { profile } = await raw.getProviderProfile(
        { ...WORKSPACE, id: p.id },
        o,
      );
      const { updated } = await raw.updateProviderProfiles(
        {
          ...WORKSPACE,
          id: p.id,
          profile: item,
          expectedResourceVersion: profile?.resourceVersion,
        },
        o,
      );
      if (!updated) throw new Error("profile not updated");
    }
    step = "provider";
    try {
      await raw.createProvider({ ...WORKSPACE, provider }, o);
    } catch (e) {
      if ((e as { code?: unknown }).code !== ALREADY_EXISTS) throw e;
      await raw.updateProvider({ ...WORKSPACE, provider }, o);
    }
  } catch (e) {
    throw new StepError(step, e);
  }
}

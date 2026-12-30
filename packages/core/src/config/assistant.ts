import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  ConfigError,
  isLocalhost,
  isSecureUrl,
  parse,
  readEnv,
} from "./env.js";

export type OpenShellSandbox = {
  kind: "openshell";
  /** The OpenShell gateway. https, or http when the host is a loopback address. */
  gatewayUrl: string;
  /** Paths to the PEM files the server presents to the gateway. */
  tls?: { ca: string; cert: string; key: string };
  /** The sandbox image, with a tag or digest. `latest` is refused. */
  image: string;
};

/** macOS's own sandbox, in standalone alone. Both are absolute paths. */
export type MacSandbox = {
  kind: "mac";
  /** Claude Code for the Mac. */
  program: string;
  /** Where the disk in memory is mounted. */
  dir: string;
};

export type AssistantConfig = {
  sandbox: OpenShellSandbox | MacSandbox;
  model: string;
  /** The meter's upstream. Absent means https://api.anthropic.com. */
  modelBaseUrl?: string;
  /** Path to a PEM file of certificate authorities the meter trusts for the model, besides Node's own. */
  modelCa?: string;
  /** Who runs the model, as a person is told before the assistant reads their personal notes. Set whenever personalNotes is. */
  modelOperator?: string;
  idleSeconds: number;
  maxSandboxes: number;
  /** How many scheduled runs may go at once, beside maxSandboxes. Absent: there are none. */
  backgroundRuns?: number;
  turnSeconds: number;
  personalNotes: boolean;
  approvalSeconds: number;
  /** The meter's address as a sandbox reaches it. Every turn's ANTHROPIC_BASE_URL. */
  meterUrl: string;
  /** The address the meter binds. */
  meterHost: string;
  /** The port the meter listens on. */
  meterPort: number;
  /** Paths to the PEM files the meter serves TLS with. Absent means plain HTTP. */
  meterTls?: { cert: string; key: string };
};

function isPinnedImage(image: string): boolean {
  // After the last `/`, so a registry port is not read as a tag. A digest's
  // `sha256:` reads as a tag here, which accepts it.
  const [, tag] = image.slice(image.lastIndexOf("/") + 1).split(":");
  return tag !== undefined && tag !== "" && tag !== "latest";
}

/** An https address, with a path or none. The meter puts its two paths after it. */
function isModelBase(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, username, password, search, hash } = new URL(url);
  return protocol === "https:" && !username && !password && !search && !hash;
}

/**
 * An origin, https anywhere and http on this machine. `host.openshell.internal`
 * is this machine only when the gateway, and so its sandboxes, run here too.
 */
function isMeterUrl(url: string, gatewayUrl: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname, pathname, search, hash } = new URL(url);
  if (pathname !== "/" || search || hash) return false;
  if (protocol === "https:") return true;
  return (
    protocol === "http:" &&
    (isLocalhost(url) ||
      (hostname === "host.openshell.internal" && isLocalhost(gatewayUrl)))
  );
}

const seconds = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z.object({
  ASSISTANT_MODEL: z.string().min(1),
  ASSISTANT_MODEL_BASE_URL: z.string().refine(isModelBase).optional(),
  ASSISTANT_MODEL_CA: z.string().optional(),
  ASSISTANT_MODEL_OPERATOR: z
    .string()
    .regex(/^\P{Cc}{1,200}$/u)
    .refine((s) => s.trim() !== "")
    .optional(),
  ASSISTANT_IDLE_SECONDS: seconds(60, 86_400, 600),
  ASSISTANT_MAX_SANDBOXES: seconds(1, 64, 4),
  ASSISTANT_BACKGROUND_RUNS: seconds(0, 16, 0),
  ASSISTANT_TURN_SECONDS: seconds(30, 3_600, 300),
  ASSISTANT_PERSONAL_NOTES: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  ASSISTANT_APPROVAL_SECONDS: seconds(30, 3_600, 300),
  ASSISTANT_METER_URL: z.string(),
  ASSISTANT_METER_HOST: z.string().default("127.0.0.1"),
  ASSISTANT_METER_PORT: seconds(1, 65_535, 8788),
  ASSISTANT_METER_TLS_CERT: z.string().optional(),
  ASSISTANT_METER_TLS_KEY: z.string().optional(),
});

const openShellSchema = schema.extend({
  ASSISTANT_OPENSHELL_URL: z.string().refine(isSecureUrl),
  ASSISTANT_OPENSHELL_CA: z.string().optional(),
  ASSISTANT_OPENSHELL_CERT: z.string().optional(),
  ASSISTANT_OPENSHELL_KEY: z.string().optional(),
  ASSISTANT_IMAGE: z.string().refine(isPinnedImage),
});

const absolute = z.string().refine((path) => isAbsolute(path));
const macSchema = schema.extend({
  ASSISTANT_MAC_PROGRAM: absolute,
  ASSISTANT_MAC_DIR: absolute,
});

// A plain variable is not trimmed, and a newline in a key would break the header it is sent in.
const key = z
  .string()
  .regex(/^\P{Cc}*$/u)
  .refine((s) => s === s.trim());

const keysSchema = z.object({
  ASSISTANT_MODEL_KEY: key,
  ASSISTANT_METER_KEY: key.min(32),
});

/** Which sandbox the environment names, or undefined with the assistant off. */
function kindOf(
  env: NodeJS.ProcessEnv,
): AssistantConfig["sandbox"]["kind"] | undefined {
  const openShell = readEnv("ASSISTANT_OPENSHELL_URL", env) !== undefined;
  const mac =
    readEnv("ASSISTANT_MAC_PROGRAM", env) !== undefined ||
    readEnv("ASSISTANT_MAC_DIR", env) !== undefined;
  if (openShell && mac) {
    throw new ConfigError(
      "Set ASSISTANT_OPENSHELL_URL, or ASSISTANT_MAC_PROGRAM and ASSISTANT_MAC_DIR, not both",
    );
  }
  if (openShell) return "openshell";
  return mac ? "mac" : undefined;
}

function openShellSettings(env: NodeJS.ProcessEnv) {
  const v = parse(openShellSchema, env);
  const ca = v.ASSISTANT_OPENSHELL_CA;
  const cert = v.ASSISTANT_OPENSHELL_CERT;
  const key = v.ASSISTANT_OPENSHELL_KEY;
  const tls =
    ca !== undefined && cert !== undefined && key !== undefined
      ? { ca, cert, key }
      : undefined;
  if (tls === undefined && (ca ?? cert ?? key) !== undefined) {
    throw new ConfigError(
      "Set all of ASSISTANT_OPENSHELL_CA, ASSISTANT_OPENSHELL_CERT and ASSISTANT_OPENSHELL_KEY, or none",
    );
  }
  if (!isMeterUrl(v.ASSISTANT_METER_URL, v.ASSISTANT_OPENSHELL_URL)) {
    throw new ConfigError("Missing or invalid: ASSISTANT_METER_URL");
  }
  const sandbox: OpenShellSandbox = {
    kind: "openshell",
    gatewayUrl: v.ASSISTANT_OPENSHELL_URL,
    tls,
    image: v.ASSISTANT_IMAGE,
  };
  return { v, sandbox };
}

function macSettings(env: NodeJS.ProcessEnv) {
  const v = parse(macSchema, env);
  // The profile lets the program reach this machine's own port alone, and the meter serves it in plain HTTP.
  if (
    v.ASSISTANT_METER_URL !== `http://127.0.0.1:${v.ASSISTANT_METER_PORT}` ||
    v.ASSISTANT_METER_HOST !== "127.0.0.1"
  ) {
    throw new ConfigError(
      "With ASSISTANT_MAC_PROGRAM, ASSISTANT_METER_URL must be http://127.0.0.1:<ASSISTANT_METER_PORT>, and ASSISTANT_METER_HOST 127.0.0.1",
    );
  }
  if ((v.ASSISTANT_METER_TLS_CERT ?? v.ASSISTANT_METER_TLS_KEY) !== undefined) {
    throw new ConfigError(
      "ASSISTANT_METER_TLS_CERT and ASSISTANT_METER_TLS_KEY may not stand beside ASSISTANT_MAC_PROGRAM",
    );
  }
  const sandbox: MacSandbox = {
    kind: "mac",
    program: v.ASSISTANT_MAC_PROGRAM,
    dir: v.ASSISTANT_MAC_DIR,
  };
  return { v, sandbox };
}

/** Undefined when neither sandbox is named, and then no other ASSISTANT_* variable is read. */
export function parseAssistant(
  env: NodeJS.ProcessEnv = process.env,
): AssistantConfig | undefined {
  const kind = kindOf(env);
  if (kind === undefined) return undefined;
  const { v, sandbox } =
    kind === "mac" ? macSettings(env) : openShellSettings(env);
  // Foundry's portal and AWS's table show an address that goes on to /v1/messages.
  if (
    v.ASSISTANT_MODEL_BASE_URL !== undefined &&
    /\/v1(?:\/messages(?:\/count_tokens)?)?\/*$/.test(
      new URL(v.ASSISTANT_MODEL_BASE_URL).pathname,
    )
  ) {
    throw new ConfigError("ASSISTANT_MODEL_BASE_URL must stop before /v1");
  }
  const meterCert = v.ASSISTANT_METER_TLS_CERT;
  const meterKey = v.ASSISTANT_METER_TLS_KEY;
  if ((meterCert === undefined) !== (meterKey === undefined)) {
    throw new ConfigError(
      "Set both ASSISTANT_METER_TLS_CERT and ASSISTANT_METER_TLS_KEY, or neither",
    );
  }
  // A person is told who runs the model before it reads their personal notes.
  if (v.ASSISTANT_PERSONAL_NOTES && v.ASSISTANT_MODEL_OPERATOR === undefined) {
    throw new ConfigError(
      "ASSISTANT_MODEL_OPERATOR must be set when ASSISTANT_PERSONAL_NOTES is on",
    );
  }
  return {
    sandbox,
    model: v.ASSISTANT_MODEL,
    modelBaseUrl: v.ASSISTANT_MODEL_BASE_URL,
    modelCa: v.ASSISTANT_MODEL_CA,
    modelOperator: v.ASSISTANT_MODEL_OPERATOR,
    idleSeconds: v.ASSISTANT_IDLE_SECONDS,
    maxSandboxes: v.ASSISTANT_MAX_SANDBOXES,
    backgroundRuns: v.ASSISTANT_BACKGROUND_RUNS || undefined,
    turnSeconds: v.ASSISTANT_TURN_SECONDS,
    personalNotes: v.ASSISTANT_PERSONAL_NOTES,
    approvalSeconds: v.ASSISTANT_APPROVAL_SECONDS,
    meterUrl: v.ASSISTANT_METER_URL,
    meterHost: v.ASSISTANT_METER_HOST,
    meterPort: v.ASSISTANT_METER_PORT,
    meterTls:
      meterCert !== undefined && meterKey !== undefined
        ? { cert: meterCert, key: meterKey }
        : undefined,
  };
}

/**
 * The model credential and the key a sandbox's requests carry in x-api-key,
 * set exactly when the assistant is. Read by `loadConfig` only, as the pepper is.
 */
export function parseAssistantKeys(
  env: NodeJS.ProcessEnv = process.env,
): { model: string; meter: string } | undefined {
  if (kindOf(env) === undefined) return undefined;
  const v = parse(keysSchema, env);
  return { model: v.ASSISTANT_MODEL_KEY, meter: v.ASSISTANT_METER_KEY };
}

import { isIP } from "node:net";
import { z } from "zod";
import {
  type AssistantConfig,
  parseAssistant,
  parseAssistantKeys,
} from "./assistant.js";
import {
  type OAuthClientConfig,
  parseClientHosts,
  parseClients,
} from "./clients.js";
import { ConfigError, isSecureUrl, parse } from "./env.js";
import {
  type OidcProvider,
  parseProviders,
  parseSamlProviders,
  type SamlProvider,
} from "./providers.js";

export type Config = {
  publicUrl: string;
  engine: "postgres" | "pglite";
  databaseUrl?: string;
  authDatabaseUrl?: string;
  migrateDatabaseUrl?: string;
  pgliteDir?: string;
  authSecrets: string;
  passwordLogin: boolean;
  oidcProviders: OidcProvider[];
  samlProviders: SamlProvider[];
  smtp?: { url: string; from: string };
  bootstrap?: { email: string; password: string };
  personalKeyPepper: Buffer;
  personalIdleSeconds: number;
  clientIpHeader: string;
  /** Proxies whose `X-Forwarded-For` entries are skipped, as addresses or CIDR ranges. */
  clientIpTrustedProxies: string[];
  /** Hosts whose client metadata documents may identify a connector client. */
  oauthClientHosts: string[];
  /** Public clients registered from configuration, seeded at start-up. */
  oauthClients: OAuthClientConfig[];
  /** The desktop app may sign in through the approval page. */
  desktopSignIn: boolean;
  /** People may sign in with a passkey. */
  passkeys: boolean;
  /** People may make a vault and write to it. Off, they still read, export and delete. */
  vault: boolean;
  /** The directory's tokens and the provider its people sign in through. */
  scim?: { tokens: string[]; providerId: string };
  /** How a person gets back into their personal space. `modeSet` is false when RECOVERY_MODE was absent. */
  recovery: {
    mode: "codes" | "escrow";
    modeSet: boolean;
    threshold: number;
    custodians: { userId: string; fingerprint: string }[];
  };
  /** PostgreSQL pools give up on a connection after this long, so a stalled connect fails /readyz instead of hanging it. */
  connectTimeoutMs?: number;
  /** Absent when the environment names no sandbox for it. */
  assistant?: AssistantConfig;
  /** Set exactly when `assistant` is. `model` is the organization's credential. `meter` is what a sandbox's requests carry in x-api-key. */
  assistantKeys?: { model: string; meter: string };
};

/** Everything a migration reads. The pepper and the assistant's keys are not in it. */
export type MigrationConfig = Omit<
  Config,
  "personalKeyPepper" | "assistantKeys"
>;

const migrationSchema = z.object({
  PUBLIC_URL: z.string().refine(isSecureUrl),
  DATABASE_URL: z.string().optional(),
  AUTH_DATABASE_URL: z.string().optional(),
  MIGRATE_DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().optional(),
  BETTER_AUTH_SECRETS: z.string(),
  AUTH_PASSWORD_LOGIN: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  AUTH_OIDC_PROVIDERS: z.string().optional(),
  AUTH_SAML_PROVIDERS: z.string().optional(),
  AUTH_DESKTOP_SIGN_IN: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  SMTP_URL: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  BOOTSTRAP_ADMIN_EMAIL: z.string().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  PERSONAL_IDLE_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  CLIENT_IP_HEADER: z.string().default("x-real-ip"),
  // Checked here because Better Auth drops an entry it cannot parse with only
  // a warning, which would turn a typo into trusting nothing.
  CLIENT_IP_TRUSTED_PROXIES: z
    .string()
    .default("")
    .transform((v) => v.split(/[\s,]+/).filter(Boolean))
    .refine((list) => list.every(isAddressOrRange)),
  AUTH_OAUTH_CLIENT_HOSTS: z.string().optional(),
  AUTH_OAUTH_CLIENTS: z.string().optional(),
  AUTH_SCIM_TOKENS: z
    .string()
    .transform((v) => v.split(/[\s,]+/).filter(Boolean))
    .refine(
      (list) =>
        list.length >= 1 &&
        list.length <= 5 &&
        new Set(list).size === list.length &&
        list.every((t) => t.length >= 32),
    )
    .optional(),
  AUTH_SCIM_PROVIDER: z.string().optional(),
  AUTH_PASSKEYS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  VAULT: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  RECOVERY_MODE: z.enum(["codes", "escrow"]).optional(),
  RECOVERY_THRESHOLD: z.coerce.number().int().min(2).max(10).default(2),
  RECOVERY_CUSTODIANS: z
    .string()
    .default("")
    .transform((v) => v.split(/[\s,]+/).filter(Boolean))
    .refine((list) => list.every((e) => CUSTODIAN.test(e)))
    .transform((list) =>
      list.map((e) => {
        const [userId = "", fingerprint = ""] = e.split(":");
        return { userId, fingerprint };
      }),
    ),
});

const schema = migrationSchema.extend({
  PERSONAL_KEY_PEPPER: z
    .base64()
    .transform((v) => Buffer.from(v, "base64"))
    .refine((b) => b.length === 32),
});

/** An IPv4 or IPv6 address, alone or with a `/<prefix>` above 0 and within the width Better Auth gives it. */
function isAddressOrRange(entry: string): boolean {
  const [address = "", prefix, ...rest] = entry.split("/");
  const family = isIP(address);
  // Better Auth refuses an address with a zone, such as fe80::1%eth0.
  if (family === 0 || rest.length > 0 || address.includes("%")) return false;
  if (prefix === undefined) return true;
  const width = family === 4 || readsAsIPv4(address) ? 32 : 128;
  // A /0 range trusts every hop, so the client's own first entry would be believed.
  return /^\d+$/.test(prefix) && Number(prefix) > 0 && Number(prefix) <= width;
}

// Better Auth reads these IPv6 forms as their 4 IPv4 bytes (extractIPv4FromMapped
// in @better-auth/core's utils/ip): an IPv4-mapped address, and any seven-part
// address whose sixth part is ffff and whose last is dotted IPv4.
function readsAsIPv4(address: string): boolean {
  const parts = address.toLowerCase().split(":");
  if (parts.length === 7 && parts[5] === "ffff" && isIP(parts[6] ?? "") === 4) {
    return true;
  }
  // The URL parser writes any IPv6 address in its one compressed form.
  return /^\[::ffff:[\da-f]{1,4}:[\da-f]{1,4}\]$/.test(
    new URL(`http://[${address}]`).hostname,
  );
}

// `<userId>:<fingerprint>`, the fingerprint 26 characters of the browser's alphabet.
const CUSTODIAN = /^[^:]+:[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_CUSTODIANS = 10;

function recoveryOf(v: z.output<typeof migrationSchema>): Config["recovery"] {
  const recovery = {
    mode: v.RECOVERY_MODE ?? "codes",
    modeSet: v.RECOVERY_MODE !== undefined,
    threshold: v.RECOVERY_THRESHOLD,
    custodians: v.RECOVERY_CUSTODIANS,
  };
  if (recovery.mode !== "escrow") return recovery;
  const ids = recovery.custodians.map((c) => c.userId);
  if (
    ids.length < recovery.threshold ||
    ids.length > MAX_CUSTODIANS ||
    new Set(ids).size !== ids.length
  ) {
    throw new ConfigError("Missing or invalid: RECOVERY_CUSTODIANS");
  }
  return recovery;
}

// A resolver waits 5 s before it asks again, so at 5 s one lost DNS answer fails a person's request.
// The compose healthcheck gives up at 10 s.
const CONNECT_TIMEOUT_MS = 8_000;

/** Both or neither of a pair, so a half-configured feature fails at start. */
function pair<A, B, T>(
  nameA: string,
  nameB: string,
  a: A | undefined,
  b: B | undefined,
  make: (a: A, b: B) => T,
): T | undefined {
  if (a === undefined && b === undefined) return undefined;
  if (a === undefined || b === undefined) {
    throw new ConfigError(`Set both ${nameA} and ${nameB}, or neither`);
  }
  return make(a, b);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const v = parse(schema, env);
  return {
    ...toConfig(v),
    personalKeyPepper: v.PERSONAL_KEY_PEPPER,
    assistant: parseAssistant(env),
    assistantKeys: parseAssistantKeys(env),
  };
}

/** `loadConfig` without the pepper and the assistant's keys: none of them nor their files is read. */
export function loadMigrationConfig(
  env: NodeJS.ProcessEnv = process.env,
): MigrationConfig {
  return toConfig(parse(migrationSchema, env));
}

function toConfig(v: z.output<typeof migrationSchema>): MigrationConfig {
  if (v.DATABASE_URL === undefined && v.PGLITE_DIR === undefined) {
    throw new ConfigError("Set DATABASE_URL or PGLITE_DIR");
  }
  const oidcProviders = parseProviders(v.AUTH_OIDC_PROVIDERS);
  const samlProviders = parseSamlProviders(v.AUTH_SAML_PROVIDERS);
  // The plugin finds a provider by id alone, so one would hide the other.
  const shared = oidcProviders.find((o) =>
    samlProviders.some((s) => s.id === o.id),
  );
  if (shared !== undefined) {
    throw new ConfigError(
      `Provider id "${shared.id}" is in both AUTH_OIDC_PROVIDERS and AUTH_SAML_PROVIDERS`,
    );
  }
  if (
    !v.AUTH_PASSWORD_LOGIN &&
    oidcProviders.length === 0 &&
    samlProviders.length === 0
  ) {
    throw new ConfigError(
      "There is no sign-in method: AUTH_PASSWORD_LOGIN is false, and AUTH_OIDC_PROVIDERS and AUTH_SAML_PROVIDERS are empty",
    );
  }
  const scim = pair(
    "AUTH_SCIM_TOKENS",
    "AUTH_SCIM_PROVIDER",
    v.AUTH_SCIM_TOKENS,
    v.AUTH_SCIM_PROVIDER,
    (tokens, providerId) => ({ tokens, providerId }),
  );
  // Its people join with no invitation, so only a trusted provider may vouch for them.
  if (
    scim !== undefined &&
    ![...oidcProviders, ...samlProviders].some(
      (p) => p.id === scim.providerId && p.trusted,
    )
  ) {
    throw new ConfigError("Missing or invalid: AUTH_SCIM_PROVIDER");
  }
  return {
    publicUrl: v.PUBLIC_URL,
    engine: v.DATABASE_URL === undefined ? "pglite" : "postgres",
    databaseUrl: v.DATABASE_URL,
    authDatabaseUrl: v.AUTH_DATABASE_URL,
    migrateDatabaseUrl: v.MIGRATE_DATABASE_URL,
    pgliteDir: v.PGLITE_DIR,
    authSecrets: v.BETTER_AUTH_SECRETS,
    passwordLogin: v.AUTH_PASSWORD_LOGIN,
    oidcProviders,
    samlProviders,
    smtp: pair(
      "SMTP_URL",
      "SMTP_FROM",
      v.SMTP_URL,
      v.SMTP_FROM,
      (url, from) => ({ url, from }),
    ),
    bootstrap: pair(
      "BOOTSTRAP_ADMIN_EMAIL",
      "BOOTSTRAP_ADMIN_PASSWORD",
      v.BOOTSTRAP_ADMIN_EMAIL,
      v.BOOTSTRAP_ADMIN_PASSWORD,
      (email, password) => ({ email, password }),
    ),
    personalIdleSeconds: v.PERSONAL_IDLE_SECONDS,
    clientIpHeader: v.CLIENT_IP_HEADER,
    clientIpTrustedProxies: v.CLIENT_IP_TRUSTED_PROXIES,
    oauthClientHosts: parseClientHosts(v.AUTH_OAUTH_CLIENT_HOSTS),
    oauthClients: parseClients(v.AUTH_OAUTH_CLIENTS),
    desktopSignIn: v.AUTH_DESKTOP_SIGN_IN,
    passkeys: v.AUTH_PASSKEYS,
    vault: v.VAULT,
    scim,
    recovery: recoveryOf(v),
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
  };
}

import { existsSync } from "node:fs";
import {
  newSecrets,
  readSecrets,
  type Secrets,
  type Vault,
  writeSecrets,
} from "../secrets.js";
import {
  APP_ORIGIN,
  fromUpstream,
  toUpstream,
  type Upstream,
} from "../transport/forward.js";
import type { CookieJar } from "../transport/jar.js";
import { fetchOverSocket } from "../transport/socket.js";

export type StartPlan =
  | { kind: "start"; secrets: Secrets; firstRun: boolean }
  | { kind: "blocked"; reason: "storage-unavailable" | "secrets-missing" };

/** `.invalid` is reserved (RFC 2606), so this address can never reach anyone. */
export const LOCAL_ACCOUNT_EMAIL = "local@standalone.invalid";

/**
 * Whether standalone may start, and with which secrets. New secrets are made
 * only when there is no data folder: a database is never given a new pepper.
 */
export function planStart(state: {
  dataExists: boolean;
  secrets: Secrets | "missing" | "unreadable";
  vaultAvailable: boolean;
}): StartPlan {
  const { dataExists, secrets } = state;
  if (!state.vaultAvailable)
    return { kind: "blocked", reason: "storage-unavailable" };
  if (secrets === "unreadable" || (secrets === "missing" && dataExists))
    return { kind: "blocked", reason: "secrets-missing" };
  return {
    kind: "start",
    secrets: secrets === "missing" ? newSecrets() : secrets,
    firstRun: !dataExists,
  };
}

/**
 * Reads the secrets from `dir`, plans the start, and on a first run writes the
 * secrets before returning, so before anything makes `dataDir`: a crash in
 * between leaves secrets and no data, never data without its secrets.
 */
export function prepareStart(
  dir: string,
  dataDir: string,
  vault: Vault,
): StartPlan {
  const available = vault.available();
  const plan = planStart({
    dataExists: existsSync(dataDir),
    secrets: available ? readSecrets(dir, vault) : "missing",
    vaultAvailable: available,
  });
  if (plan.kind === "start" && plan.firstRun)
    writeSecrets(dir, vault, plan.secrets);
  return plan;
}

/** The server's settings. The account's password goes in the start message, not here. */
export function standaloneEnv(
  secrets: Secrets,
  dataDir: string,
): Record<string, string> {
  return {
    PUBLIC_URL: "http://localhost",
    PGLITE_DIR: dataDir,
    BETTER_AUTH_SECRETS: `1:${secrets.authSecret}`,
    PERSONAL_KEY_PEPPER: secrets.pepper,
    AUTH_OAUTH_CLIENT_HOSTS: "none",
    AUTH_DESKTOP_SIGN_IN: "false",
  };
}

/** Signs the local account in over the socket; the session's cookies land in `jar`. */
export async function signInLocal(
  upstream: Upstream,
  jar: CookieJar,
  password: string,
): Promise<void> {
  if (upstream.kind !== "socket") throw new Error("standalone only");
  const out = toUpstream(
    new Request(`${APP_ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    }),
    upstream,
    jar,
  );
  if (out instanceof Response) throw new Error("refused");
  const reply = await fetchOverSocket(upstream.socketPath, {
    path: "/api/auth/sign-in/email",
    method: out.method,
    headers: out.headers,
    body: new Response(JSON.stringify({ email: LOCAL_ACCOUNT_EMAIL, password }))
      .body,
  });
  const res = fromUpstream(
    reply.status,
    reply.headers,
    reply.body,
    out.method,
    upstream,
    jar,
  );
  await res.body?.cancel();
  if (!res.ok) throw new Error(`the local sign-in answered ${res.status}`);
}

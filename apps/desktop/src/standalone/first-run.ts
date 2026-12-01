import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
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
import { stamp } from "./backup.js";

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

/** `restore-pending.json`: a restore is between its move and its last rename. */
export type RestoreMarker = { replaced: string | null; startedAt: string };

const MARKER = "restore-pending.json";
const PLACED = ["data", "secrets.bin"] as const;
const incoming = (name: string) => `${name}.incoming`;

export function planRecovery(found: {
  marker: RestoreMarker | null;
  data: boolean;
  secrets: boolean;
  incomingData: boolean;
  incomingSecrets: boolean;
}): "none" | "finish" | "roll-back" {
  if (found.marker === null) return "none";
  const placed = found.data && found.secrets;
  return placed && !found.incomingData && !found.incomingSecrets
    ? "finish"
    : "roll-back";
}

function readMarker(dir: string): RestoreMarker | null {
  let text: string;
  try {
    text = readFileSync(join(dir, MARKER), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const m = JSON.parse(text) as Partial<RestoreMarker> | null;
  // The name is joined to a path below, so it must be one this code makes.
  if (
    typeof m?.startedAt !== "string" ||
    !(m.replaced === null || /^replaced-\d{8}-\d{6}$/.test(m.replaced ?? ""))
  )
    throw new Error("restore-pending.json is not a marker");
  return { replaced: m.replaced ?? null, startedAt: m.startedAt };
}

/** A file in place with no `.incoming` beside it was renamed there by this restore, so it goes back to incoming. */
function rollBack(dir: string, marker: RestoreMarker): void {
  const kept = marker.replaced === null ? null : join(dir, marker.replaced);
  for (const name of PLACED) {
    const here = join(dir, name);
    const old = kept === null ? null : join(kept, name);
    if (
      existsSync(here) &&
      !existsSync(join(dir, incoming(name))) &&
      (old === null || existsSync(old))
    )
      renameSync(here, join(dir, incoming(name)));
    if (old !== null && existsSync(old) && !existsSync(here))
      renameSync(old, here);
  }
  for (const name of PLACED)
    rmSync(join(dir, incoming(name)), { recursive: true, force: true });
  // rmdir refuses a folder that still holds anything, and that one is kept.
  try {
    if (kept !== null) rmdirSync(kept);
  } catch {}
}

/** At launch, before `planStart`: settles a restore that a crash interrupted. */
export function recoverRestore(dir: string): "none" | "finish" | "roll-back" {
  const marker = readMarker(dir);
  const has = (name: string) => existsSync(join(dir, name));
  const plan = planRecovery({
    marker,
    data: has("data"),
    secrets: has("secrets.bin"),
    incomingData: has(incoming("data")),
    incomingSecrets: has(incoming("secrets.bin")),
  });
  if (plan === "roll-back" && marker !== null) rollBack(dir, marker);
  if (plan !== "none") rmSync(join(dir, MARKER));
  return plan;
}

/** Steps 2 to 5 of a restore, the server stopped. Any failure puts everything back before it throws. */
export async function placeRestore(
  dir: string,
  restored: {
    secrets: Secrets;
    vault: Vault;
    database(into: string): Promise<void>;
  },
  afterMove: () => Promise<void> = async () => {},
): Promise<"done" | "DATA_EXISTS"> {
  if (PLACED.some((name) => existsSync(join(dir, incoming(name)))))
    return "DATA_EXISTS";
  const now = new Date();
  const replaced = PLACED.some((name) => existsSync(join(dir, name)))
    ? `replaced-${stamp(now)}`
    : null;
  // A second restore within the same second would share the folder.
  if (replaced !== null && existsSync(join(dir, replaced)))
    throw new Error("a replaced folder of that name exists");
  const marker: RestoreMarker = { replaced, startedAt: now.toISOString() };
  try {
    await restored.database(join(dir, incoming("data")));
    writeSecrets(
      dir,
      restored.vault,
      restored.secrets,
      incoming("secrets.bin"),
    );
    writeFileSync(join(dir, `${MARKER}.tmp`), JSON.stringify(marker), {
      flush: true,
    });
    renameSync(join(dir, `${MARKER}.tmp`), join(dir, MARKER));
  } catch (e) {
    for (const name of PLACED)
      rmSync(join(dir, incoming(name)), { recursive: true, force: true });
    rmSync(join(dir, `${MARKER}.tmp`), { force: true });
    throw e;
  }
  try {
    if (replaced !== null) {
      mkdirSync(join(dir, replaced));
      for (const name of PLACED)
        if (existsSync(join(dir, name)))
          renameSync(join(dir, name), join(dir, replaced, name));
    }
    await afterMove();
    for (const name of PLACED)
      renameSync(join(dir, incoming(name)), join(dir, name));
  } catch (e) {
    rollBack(dir, marker);
    rmSync(join(dir, MARKER));
    throw e;
  }
  rmSync(join(dir, MARKER));
  return "done";
}

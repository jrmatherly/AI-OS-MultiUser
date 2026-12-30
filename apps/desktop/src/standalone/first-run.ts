import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type Keychain,
  newSecrets,
  readSecrets,
  type Secrets,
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
  | {
      kind: "blocked";
      reason: "storage-unavailable" | "secrets-missing" | "restore-unfinished";
    };

const MARKER = "restore-pending.json";

/** `.invalid` is reserved (RFC 2606), so this address can never reach anyone. */
export const LOCAL_ACCOUNT_EMAIL = "local@standalone.invalid";

/** Neither the notes nor their keys: a start now would make a new, empty install. */
export const nothingHere = (dir: string): boolean =>
  !existsSync(join(dir, FILE.data)) && !existsSync(join(dir, FILE.secrets));

/**
 * Whether standalone may start, and with which secrets. New secrets are made
 * only when there is no data folder: a database is never given a new pepper.
 */
export function planStart(state: {
  dataExists: boolean;
  secrets: Secrets | "missing" | "unreadable";
  vaultAvailable: boolean;
  /** `restore-pending.json` is still there: the earlier notes may sit in a replaced folder. */
  restorePending: boolean;
}): StartPlan {
  const { dataExists, secrets } = state;
  if (state.restorePending)
    return { kind: "blocked", reason: "restore-unfinished" };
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
  keychain: Keychain,
): StartPlan {
  const available = keychain.available();
  const plan = planStart({
    dataExists: existsSync(dataDir),
    secrets: available ? readSecrets(dir, keychain) : "missing",
    vaultAvailable: available,
    restorePending: existsSync(join(dir, MARKER)),
  });
  if (plan.kind === "start" && plan.firstRun)
    writeSecrets(dir, keychain, plan.secrets);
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

/** The server process's own environment: PATH alone, as the plan says, but for two names on Windows. */
export function processEnv(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const out: Record<string, string> = { PATH: env.PATH ?? "" };
  // Winsock cannot open a socket without SystemRoot.
  if (platform === "win32")
    for (const name of ["SystemRoot", "windir"]) {
      const value = env[name];
      if (value !== undefined) out[name] = value;
    }
  return out;
}

/** Sends one request of the app's own over the socket, and rejects on any other answer than a 2xx. Its cookies go in and out of `jar`. */
async function send(
  upstream: Upstream,
  jar: CookieJar,
  what: string,
  method: string,
  path: string,
  body: unknown,
): Promise<void> {
  if (upstream.kind !== "socket") throw new Error("standalone only");
  const out = toUpstream(
    new Request(`${APP_ORIGIN}${path}`, {
      method,
      headers: { "content-type": "application/json" },
    }),
    upstream,
    jar,
  );
  if (out instanceof Response) throw new Error("refused");
  const reply = await fetchOverSocket(upstream.socketPath, {
    path,
    method: out.method,
    headers: out.headers,
    body: new Response(JSON.stringify(body)).body,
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
  if (!res.ok)
    throw Object.assign(new Error(`${what} answered ${res.status}`), {
      code: `HTTP_${res.status}`,
    });
}

/** Signs the local account in over the socket; the session's cookies land in `jar`. */
export const signInLocal = (
  upstream: Upstream,
  jar: CookieJar,
  password: string,
): Promise<void> =>
  send(upstream, jar, "the local sign-in", "POST", "/api/auth/sign-in/email", {
    email: LOCAL_ACCOUNT_EMAIL,
    password,
  });

/** Sets the assistant's limit, in dollars a month or null for none, as the signed-in local account. */
export const setAssistantLimit = (
  upstream: Upstream,
  jar: CookieJar,
  dollars: number | null,
): Promise<void> =>
  send(
    upstream,
    jar,
    "the assistant's limit",
    "PUT",
    "/api/admin/usage/default-limit",
    // The route takes whole millionths of a dollar.
    { limit: dollars === null ? null : Math.round(dollars * 1_000_000) },
  );

/**
 * `restore-pending.json`, the restore's journal, written before anything else
 * it does. `moved` names what was in place when it began, so recovery tells
 * an original from this restore's copy by the journal alone.
 */
export type RestoreMarker = {
  replaced: string | null;
  moved: ("data" | "secrets")[];
  startedAt: string;
};

const FILE = { data: "data", secrets: "secrets.bin" } as const;
const KEYS = ["data", "secrets"] as const;
const incoming = (name: string) => `${name}.incoming`;

/** The file operations of a restore and its recovery, so a test can stop any one of them. */
export const restoreFs = {
  mkdir: mkdirSync,
  rename: renameSync,
  rm: rmSync,
  rmdir: rmdirSync,
  writeFile: writeFileSync,
  /** Puts a rename or removal in `dir` on disk, so a power loss cannot undo the journal's entry. */
  syncDir(dir: string): void {
    let fd: number | undefined;
    try {
      fd = openSync(dir, "r");
      fsyncSync(fd);
    } catch (e) {
      // Windows will not open or sync a folder; its file system orders these itself.
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (!["EINVAL", "ENOTSUP", "EPERM", "EISDIR"].includes(code)) throw e;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  },
};

/** Files only a restore writes; one left with no journal stops the next restore. */
export const RESTORE_LEFTOVERS = [
  "data.incoming",
  "secrets.bin.incoming",
  `${MARKER}.tmp`,
];

export const restoreLeftovers = (dir: string) =>
  RESTORE_LEFTOVERS.some((name) => existsSync(join(dir, name)));

export const restorePending = (dir: string) => existsSync(join(dir, MARKER));

/** `finish` only when step 5 is done: both in place, nothing incoming, each moved original still in the replaced folder. */
export function planRecovery(found: {
  marker: RestoreMarker | null;
  data: boolean;
  secrets: boolean;
  incomingData: boolean;
  incomingSecrets: boolean;
  keptData: boolean;
  keptSecrets: boolean;
}): "none" | "finish" | "roll-back" {
  const { marker } = found;
  if (marker === null) return "none";
  const kept = { data: found.keptData, secrets: found.keptSecrets };
  const done =
    found.data &&
    found.secrets &&
    !found.incomingData &&
    !found.incomingSecrets &&
    marker.moved.every((key) => kept[key]);
  return done ? "finish" : "roll-back";
}

/** Null when there is none. A journal that does not parse throws: recovery then touches nothing. */
function readMarker(dir: string): RestoreMarker | null {
  let text: string;
  try {
    text = readFileSync(join(dir, MARKER), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const m = JSON.parse(text) as Partial<RestoreMarker> | null;
  const moved: unknown = m?.moved;
  const valid =
    typeof m?.startedAt === "string" &&
    Array.isArray(moved) &&
    moved.every((k) => k === "data" || k === "secrets") &&
    new Set(moved).size === moved.length &&
    // The name is joined to a path, so it must be one this code makes.
    (moved.length === 0
      ? m.replaced === null
      : /^replaced-\d{8}-\d{6}$/.test(m.replaced ?? ""));
  if (!valid) throw new Error("restore-pending.json is not a journal");
  return m as RestoreMarker;
}

/**
 * Throws, touching nothing, when the folder contradicts the journal: a hand
 * edit or a moved folder, never a state a stopped restore or roll-back leaves.
 * A file is the restore's copy when its name is not in `moved`, or its
 * original is still in the replaced folder.
 */
function checkJournal(dir: string, marker: RestoreMarker): void {
  const kept = marker.replaced === null ? null : join(dir, marker.replaced);
  const at = (key: "data" | "secrets") => ({
    here: existsSync(join(dir, FILE[key])),
    incoming: existsSync(join(dir, incoming(FILE[key]))),
    kept: kept !== null && existsSync(join(kept, FILE[key])),
    moved: marker.moved.includes(key),
  });
  const s = { data: at("data"), secrets: at("secrets") };
  const copyInPlace = (k: "data" | "secrets") =>
    s[k].here && (!s[k].moved || s[k].kept);
  const contradiction =
    // The replaced folder holds only what the journal says was moved, besides
    // hidden files such as Finder's .DS_Store, which roll-back leaves in place.
    (kept !== null &&
      existsSync(kept) &&
      readdirSync(kept).some(
        (n) =>
          !n.startsWith(".") && !marker.moved.some((key) => FILE[key] === n),
      )) ||
    KEYS.some(
      (k) =>
        // An original is in place or in the replaced folder, never nowhere.
        (s[k].moved && !s[k].here && !s[k].kept) ||
        // A copy reached its place by a rename from `.incoming`.
        (copyInPlace(k) && s[k].incoming),
    ) ||
    // A copy is in place only after every move and before any original goes back.
    (KEYS.some(copyInPlace) && KEYS.some((k) => s[k].moved && !s[k].kept)) ||
    // Both copies exist from before the first move until the last original is back.
    (KEYS.some((k) => copyInPlace(k) || (s[k].moved && s[k].kept)) &&
      KEYS.some((k) => !s[k].incoming && !copyInPlace(k)));
  if (contradiction)
    throw new Error("the folder does not match restore-pending.json");
}

/**
 * Safe to run again after any stop: first every copy in place goes back to
 * `.incoming`, then the originals come back, then the copies are removed.
 */
function rollBack(dir: string, marker: RestoreMarker): void {
  checkJournal(dir, marker);
  const kept = marker.replaced === null ? null : join(dir, marker.replaced);
  const original = (key: "data" | "secrets") =>
    kept === null ? null : join(kept, FILE[key]);
  const aside = (key: "data" | "secrets") => {
    const o = original(key);
    return o !== null && existsSync(o);
  };
  for (const key of KEYS) {
    const here = join(dir, FILE[key]);
    if (existsSync(here) && (!marker.moved.includes(key) || aside(key))) {
      restoreFs.rm(join(dir, incoming(FILE[key])), {
        recursive: true,
        force: true,
      });
      restoreFs.rename(here, join(dir, incoming(FILE[key])));
    }
  }
  for (const key of marker.moved)
    if (aside(key) && !existsSync(join(dir, FILE[key])))
      restoreFs.rename(original(key) as string, join(dir, FILE[key]));
  for (const key of KEYS)
    restoreFs.rm(join(dir, incoming(FILE[key])), {
      recursive: true,
      force: true,
    });
  // macOS's rmdir deletes a folder that holds only AppleDouble `._` files, so it runs only on an empty one.
  const left = kept !== null && existsSync(kept) ? readdirSync(kept) : [];
  try {
    if (kept !== null && left.length === 0) restoreFs.rmdir(kept);
  } catch (e) {
    // Gone already, or holding something: either way it stays as it is.
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY") throw e;
  }
}

function removeJournal(dir: string): void {
  restoreFs.rm(join(dir, MARKER));
  try {
    restoreFs.syncDir(dir);
  } catch {
    // The folder is settled either way: a lost removal only makes the next launch's recovery run again.
  }
}

/** At launch, before `planStart`: settles a restore that stopped, from its journal. */
export function recoverRestore(dir: string): "none" | "finish" | "roll-back" {
  const marker = readMarker(dir);
  if (marker === null) {
    // A journal whose write stopped before its rename: nothing else was done yet.
    restoreFs.rm(join(dir, `${MARKER}.tmp`), { force: true });
    return "none";
  }
  checkJournal(dir, marker);
  const has = (name: string) => existsSync(join(dir, name));
  const keptHas = (key: "data" | "secrets") =>
    marker.replaced !== null && has(join(marker.replaced, FILE[key]));
  const plan = planRecovery({
    marker,
    data: has(FILE.data),
    secrets: has(FILE.secrets),
    incomingData: has(incoming(FILE.data)),
    incomingSecrets: has(incoming(FILE.secrets)),
    keptData: keptHas("data"),
    keptSecrets: keptHas("secrets"),
  });
  if (plan === "roll-back") rollBack(dir, marker);
  removeJournal(dir);
  return plan;
}

/** Steps 2 to 5 of a restore, the server stopped, all under the journal. Any failure puts everything back before it throws. */
export async function placeRestore(
  dir: string,
  restored: {
    secrets: Secrets;
    keychain: Keychain;
    database(into: string): Promise<void>;
  },
  afterMove: () => Promise<void> = async () => {},
): Promise<"done" | "DATA_EXISTS" | "UNFINISHED"> {
  if (restorePending(dir)) return "UNFINISHED";
  if (restoreLeftovers(dir)) return "DATA_EXISTS";
  const now = new Date();
  const moved = KEYS.filter((key) => existsSync(join(dir, FILE[key])));
  const replaced = moved.length > 0 ? `replaced-${stamp(now)}` : null;
  // A second restore within the same second would share the folder.
  if (replaced !== null && existsSync(join(dir, replaced)))
    throw new Error("a replaced folder of that name exists");
  const marker: RestoreMarker = {
    replaced,
    moved,
    startedAt: now.toISOString(),
  };
  const tmp = join(dir, `${MARKER}.tmp`);
  try {
    restoreFs.writeFile(tmp, JSON.stringify(marker), { flush: true });
    restoreFs.rename(tmp, join(dir, MARKER));
    // On disk before step 4 moves anything, or a power loss could leave moved originals and no journal.
    restoreFs.syncDir(dir);
  } catch (e) {
    restoreFs.rm(tmp, { force: true });
    throw e;
  }
  try {
    await restored.database(join(dir, incoming(FILE.data)));
    restoreFs.writeFile(
      join(dir, incoming(FILE.secrets)),
      restored.keychain.seal(JSON.stringify(restored.secrets)),
      { mode: 0o600, flush: true },
    );
    if (replaced !== null) {
      restoreFs.mkdir(join(dir, replaced));
      for (const key of moved)
        restoreFs.rename(join(dir, FILE[key]), join(dir, replaced, FILE[key]));
    }
    await afterMove();
    for (const key of KEYS)
      restoreFs.rename(join(dir, incoming(FILE[key])), join(dir, FILE[key]));
  } catch (e) {
    rollBack(dir, marker);
    removeJournal(dir);
    throw e;
  }
  removeJournal(dir);
  return "done";
}

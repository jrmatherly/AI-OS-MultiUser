import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import {
  DESKTOP_CALLBACK,
  DESKTOP_ORIGIN,
  DESKTOP_SCHEME,
} from "@aios/core/desktop";
import type { App } from "electron";
import type { ShellState } from "../ipc.js";
import type { Keychain } from "../secrets.js";
import type { Upstream } from "../transport/forward.js";
import type { SendHttps } from "../transport/handler.js";
import { CookieJar } from "../transport/jar.js";

/** Synchronous, the shape `@better-auth/electron`'s client takes. */
export type Storage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const SESSION = "session";
export const WAIT_MS = 120_000;
export const LOCK_UNCONFIRMED =
  "The server did not confirm that your personal space is locked, so AIOS did not open it. Try again.";
export const SESSION_ENDED =
  "Your session on this server ended. It may have expired, or an administrator may have ended it. Sign in again.";
export const BROWSER_DID_NOT_RETURN =
  "The browser did not return to AIOS. Another program may have taken the link, or the tab was closed.";

/** One JSON file of strings, mode 0600, replaced whole on each write. */
export function createFileStorage(path: string): Storage {
  const read = (): Record<string, unknown> => {
    try {
      const v: unknown = JSON.parse(readFileSync(path, "utf8"));
      return typeof v === "object" && v !== null ? { ...v } : {};
    } catch {
      return {};
    }
  };
  const write = (items: Record<string, unknown>) => {
    const tmp = `${path}.tmp`;
    // A leftover from a crash keeps its mode; a fresh file gets 0600.
    rmSync(tmp, { force: true });
    writeFileSync(tmp, JSON.stringify(items), { mode: 0o600, flush: true });
    renameSync(tmp, path);
  };
  return {
    getItem: (key) => {
      const v = read()[key];
      return typeof v === "string" ? v : null;
    },
    setItem: (key, value) => write({ ...read(), [key]: value }),
    removeItem: (key) => {
      const items = read();
      delete items[key];
      write(items);
    },
  };
}

/** Each value sealed by the keychain, base64 in the file, as the package's client stores it. */
export function sealed(storage: Storage, keychain: Keychain): Storage {
  return {
    getItem: (key) => {
      const v = storage.getItem(key);
      if (v === null) return null;
      try {
        return keychain.open(Buffer.from(v, "base64"));
      } catch {
        return null;
      }
    },
    setItem: (key, value) =>
      storage.setItem(key, keychain.seal(value).toString("base64")),
    removeItem: (key) => storage.removeItem(key),
  };
}

export function saveSession(
  storage: Storage,
  origin: string,
  jar: CookieJar,
): void {
  storage.setItem(SESSION, JSON.stringify({ origin, cookies: jar.toJSON() }));
}

/** The cookies saved for `origin`. A record for any other server is removed unread. */
export function loadSession(storage: Storage, origin: string): CookieJar {
  const raw = storage.getItem(SESSION);
  if (raw === null) return new CookieJar();
  let record: { origin?: unknown; cookies?: unknown } | null = null;
  try {
    record = JSON.parse(raw);
  } catch {}
  const cookies = record?.cookies;
  if (
    record?.origin === origin &&
    typeof cookies === "object" &&
    cookies !== null &&
    Object.values(cookies).every((v) => typeof v === "string")
  )
    return CookieJar.from(cookies as Record<string, string>);
  storage.removeItem(SESSION);
  return new CookieJar();
}

/** The sign-in link among a second copy's arguments. Nothing else is read from them. */
export function linkFromArgs(argv: readonly string[]): string | undefined {
  return argv.find((a) => a.startsWith(DESKTOP_CALLBACK));
}

/**
 * What a received link looks like, for the log: its start, and what kind of
 * part follows, never that part's value. It shows whether the system handed
 * the link over as the server wrote it.
 */
export function linkShape(url: string): string {
  const cut = url.search(/[?#]/);
  // Printable characters only: the link comes from outside, and a line break would forge a log line.
  const start = (cut < 0 ? url : url.slice(0, cut))
    .slice(0, 24)
    .replace(/[^\x21-\x7e]/g, "?");
  if (cut < 0) return start;
  const rest = url.slice(cut);
  // Only names the server is known to send: any other text before an "=" could be a value.
  const name =
    /^[?#](?:token|state|code|error)(?==)/.exec(rest)?.[0] ?? rest[0];
  return `${start}${name}… (${rest.length - 1} characters)`;
}

/** This Mac's or PC's handler for aios: links is the installed app, never a development build. */
export function registerLinkScheme(
  app: Pick<App, "isPackaged" | "setAsDefaultProtocolClient">,
): boolean {
  return app.isPackaged && app.setAsDefaultProtocolClient(DESKTOP_SCHEME);
}

/** `{ identifier, state }` from the link's token, or null. */
function readToken(
  token: string,
): { identifier: string; state: string } | null {
  try {
    const v = JSON.parse(
      Buffer.from(decodeURIComponent(token), "base64url").toString(),
    ) as { identifier?: unknown; state?: unknown } | null;
    return typeof v?.identifier === "string" &&
      v.identifier !== "" &&
      typeof v.state === "string"
      ? { identifier: v.identifier, state: v.state }
      : null;
  } catch {
    return null;
  }
}

export type Connect = ReturnType<typeof createConnect>;

/**
 * Whether the organization's pages may open. `ready` comes only from a lock
 * the server confirmed at this launch, or from a sign-in made in this run:
 * the server keeps an unlocked key per session id, set only by an unlock.
 */
export type Access = "signed-out" | "unconfirmed" | "ready";

/**
 * Sign-in to one server through the system browser. The wire format is
 * `@better-auth/electron`'s: the desktop query on the sign-in page, a link
 * `aios:/auth/callback#token=` and the exchange at `/electron/token`.
 */
export function createConnect(deps: {
  origin: string;
  storage: Storage;
  openExternal(url: string): Promise<void>;
  jar: CookieJar;
  now(): number;
  send: SendHttps;
}) {
  // One attempt at a time: a new one replaces the last, whose link is then ignored.
  let pending: { state: string; verifier: string; at: number } | undefined;
  // Bumped by forget(), so an exchange that answers afterwards keeps nothing.
  let forgets = 0;
  let access: Access = "signed-out";
  const forget = () => {
    forgets += 1;
    pending = undefined;
    access = "signed-out";
    deps.storage.removeItem(SESSION);
    deps.jar.clear();
  };
  return {
    access: (): Access => access,

    /** Takes the session saved for this server, which waits for the server to confirm its lock. */
    resume(): void {
      access = "signed-out";
      deps.jar.clear();
      deps.jar.replace(loadSession(deps.storage, deps.origin).toJSON());
      if (deps.jar.header() !== undefined) access = "unconfirmed";
    },

    /** The server's answer to the launch's lock: `status`, or null when none came. */
    lockAnswered(status: number | null): Access {
      if (access !== "unconfirmed") return access;
      const next = launchLock(status);
      if (next === "open") access = "ready";
      else if (next === "signed-out") forget();
      return access;
    },

    async signIn(): Promise<void> {
      const verifier = randomBytes(32).toString("base64url");
      const state = randomBytes(16).toString("base64url");
      pending = { state, verifier, at: deps.now() };
      const query = new URLSearchParams({
        client_id: "electron",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        state,
      });
      await deps.openExternal(`${deps.origin}/sign-in?${query}`);
    },

    async handleCallback(
      url: string,
    ): Promise<"signed-in" | "ignored" | "failed"> {
      const prefix = `${DESKTOP_CALLBACK}#token=`;
      const attempt = pending;
      if (attempt === undefined || !url.startsWith(prefix)) return "ignored";
      const token = readToken(url.slice(prefix.length));
      if (token === null || token.state !== attempt.state) return "ignored";
      pending = undefined;
      const forgetsBefore = forgets;
      try {
        const reply = await deps.send(
          `${deps.origin}/api/auth/electron/token`,
          {
            method: "POST",
            // The server takes the exchange only from the app's own origin.
            headers: {
              origin: DESKTOP_ORIGIN,
              "content-type": "application/json",
            },
            body: new Blob([
              JSON.stringify({
                token: token.identifier,
                state: token.state,
                code_verifier: attempt.verifier,
              }),
            ]).stream(),
          },
        );
        await reply.body?.cancel();
        if (forgets !== forgetsBefore) return "ignored";
        if (reply.status !== 200) return "failed";
        // Saved first, so a save that throws leaves the app signed out.
        const session = new CookieJar();
        for (const [k, v] of Object.entries(reply.headers))
          if (k.toLowerCase() === "set-cookie") session.store([v].flat());
        if (session.header() === undefined) return "failed";
        saveSession(deps.storage, deps.origin, session);
        deps.jar.replace(session.toJSON());
        access = "ready";
        return "signed-in";
      } catch {
        return "failed";
      }
    },

    /** Whether a browser sign-in is under way, or has run out of time. */
    status(): "idle" | "waiting" | "timed-out" {
      if (pending === undefined) return "idle";
      return deps.now() - pending.at < WAIT_MS ? "waiting" : "timed-out";
    },

    forget,
  };
}

export function signedOutState(
  server: string,
  connect: Connect,
): Extract<ShellState, { view: "signed-out" }> {
  const status = connect.status();
  return {
    view: "signed-out",
    server,
    waiting: status === "waiting",
    ...(status === "timed-out" && { error: BROWSER_DID_NOT_RETURN }),
  };
}

/**
 * What the launch does after asking the server to lock a saved session's
 * personal space: `status` is the answer's, or null when none came.
 */
export function launchLock(
  status: number | null,
): "open" | "signed-out" | "unconfirmed" {
  if (status === 401) return "signed-out";
  return status !== null && status >= 200 && status < 300
    ? "open"
    : "unconfirmed";
}

/** The one way to the product window: in connect mode, only once the session is ready. */
export async function openWhenReady(
  mode: "standalone" | "connect" | undefined,
  upstream: Upstream["kind"] | undefined,
  access: Access | undefined,
  open: () => Promise<void>,
): Promise<boolean> {
  if ((mode === "connect" || upstream === "https") && access !== "ready")
    return false;
  await open();
  return true;
}

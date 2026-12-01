import type { BrowserWindow, Session } from "electron";

export const RELEASES = "/jrmatherly/AI-OS-MultiUser/releases";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Same scheme and host. Node gives every app:// URL the origin "null", so origins cannot be compared. */
export function mayNavigate(url: string, own: string): boolean {
  const to = URL.parse(url);
  const home = new URL(own);
  return to?.protocol === home.protocol && to.host === home.host;
}

/** The one gate in front of shell.openExternal. */
export function mayOpenExternally(
  url: string,
  allowed: { server?: string },
): boolean {
  const to = URL.parse(url);
  if (to === null) return false;
  const server =
    allowed.server === undefined ? null : URL.parse(allowed.server);
  if (
    server !== null &&
    to.origin === server.origin &&
    (to.protocol === "https:" ||
      (to.protocol === "http:" && LOCAL_HOSTS.has(to.hostname)))
  ) {
    return true;
  }
  return (
    to.origin === "https://github.com" &&
    (to.pathname === RELEASES || to.pathname.startsWith(`${RELEASES}/`))
  );
}

/** Every permission refused, asked or checked. */
export function hardenSession(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  ses.setPermissionCheckHandler(() => false);
}

/** No new window, no webview, and no navigation off the window's own origin. */
export function hardenWindow(win: BrowserWindow, own: string): void {
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const stay = (e: { url: string; preventDefault(): void }) => {
    if (!mayNavigate(e.url, own)) e.preventDefault();
  };
  contents.on("will-navigate", stay);
  contents.on("will-redirect", stay);
  contents.on("will-attach-webview", (e) => e.preventDefault());
}

/** A `loadURL` rejection because the page moved on before the load finished, not a failure. */
export function abortedByNavigation(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === "ERR_ABORTED";
}

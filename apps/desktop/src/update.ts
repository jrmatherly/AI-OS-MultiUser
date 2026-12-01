import { RELEASES } from "./harden.js";
import type { UpdateState } from "./ipc.js";
import type { Signature } from "./signature.js";

export type UpdatePlan = "auto" | "notice" | "off";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Squirrel.Mac installs only into a Developer ID signed app, and an unsigned Windows build cannot check an update's signature, so those only say one exists. */
export function updatePlan(
  platform: NodeJS.Platform,
  packaged: boolean,
  signature: Signature,
): UpdatePlan {
  if (!packaged) return "off";
  // Unknown counts as unsigned: a notice never installs anything.
  if (platform === "darwin") return signature === "signed" ? "auto" : "notice";
  if (platform === "win32") return "notice";
  return "off";
}

/** The part of electron-updater's `autoUpdater` the app uses. */
export type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<{
    downloadPromise?: Promise<unknown> | null;
  } | null>;
  quitAndInstall(): void;
  on(
    event: "update-available" | "update-downloaded",
    listener: (info: { version: string }) => void,
  ): unknown;
  on(event: "error", listener: (e: Error) => void): unknown;
};

export type Updates = {
  state(): UpdateState | undefined;
  /** Stops the server, then restarts into a downloaded update. False when none is ready. */
  install(stopServer: () => Promise<void>): Promise<boolean>;
};

/** Checks at launch and every 24 hours. `make` is called only when the plan is not "off". */
export function startUpdates(
  plan: UpdatePlan,
  make: () => Updater,
  opts: {
    onChange(state: UpdateState): void;
    log(line: string): void;
    /** The server is already stopped: the app must come back on the version it has. */
    installFailed(): void;
  },
): Updates | undefined {
  if (plan === "off") return undefined;
  const updater = make();
  let state: UpdateState | undefined;
  let installing = false;
  const failInstall = () => {
    if (!installing) return;
    installing = false;
    opts.log("the update did not install");
    opts.installFailed();
  };
  const set = (s: UpdateState) => {
    state = s;
    opts.log(`update ${s.kind}: ${s.version}`);
    opts.onChange(s);
  };
  updater.autoDownload = plan === "auto";
  // Installing on quit would install without the person choosing it.
  updater.autoInstallOnAppQuit = false;
  updater.on("update-available", (info) => {
    if (plan === "notice")
      set({
        kind: "available",
        version: info.version,
        url: `https://github.com${RELEASES}/tag/v${encodeURIComponent(info.version)}`,
      });
  });
  updater.on("update-downloaded", (info) => {
    if (plan === "auto") set({ kind: "ready", version: info.version });
  });
  updater.on("error", (e) => {
    opts.log(`update failed: ${(e as NodeJS.ErrnoException).code ?? e.name}`);
    failInstall();
  });
  // The error event above logs a failed check or download.
  const check = () =>
    void updater.checkForUpdates().then(
      (r) => r?.downloadPromise?.catch(() => {}),
      () => {},
    );
  check();
  setInterval(check, DAY_MS);
  return {
    state: () => state,
    async install(stopServer) {
      if (state?.kind !== "ready") return false;
      installing = true;
      try {
        await stopServer();
      } catch {
        // The server may be half stopped: start again rather than leave it so.
        failInstall();
        return false;
      }
      try {
        updater.quitAndInstall();
      } catch {
        failInstall();
      }
      return true;
    },
  };
}

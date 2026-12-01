import { EventEmitter } from "node:events";
import { RELEASES } from "./harden.js";
import type { NoteBlock, UpdateState } from "./ipc.js";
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

export const NOTES_MAX = 20_000;

/** A string, trimmed and cut at NOTES_MAX. Anything else (null, electron-updater's list form) is "". */
export function notesText(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().slice(0, NOTES_MAX) : "";
}

/** One block per non-empty line: "## " or "### " starts a heading, "- " or "* " an item, anything else text. "**x**" inside a line is a bold part. Nothing else is recognised. */
export function notesBlocks(notes: string): NoteBlock[] {
  return notes
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const marked = /^(#{2,3}|[-*]) +(.*)$/.exec(line);
      const kind =
        marked === null
          ? "text"
          : marked[1]?.startsWith("#")
            ? "heading"
            : "item";
      // Odd pieces sit between a pair of "**"; the last piece of an unclosed pair does not.
      const pieces = (marked?.[2] ?? line).split("**");
      const closed = pieces.length % 2 === 1;
      const parts = pieces
        .map((text, i) => ({ text, bold: closed && i % 2 === 1 }))
        .filter((part) => part.text !== "");
      return {
        kind,
        parts: closed ? parts : [{ text: marked?.[2] ?? line, bold: false }],
      };
    });
}

/** True for a version first seen by the check made at launch, when it was not shown yet or its install did not work. */
export function opensByItself(
  foundAtLaunch: boolean,
  version: string,
  shown: string | undefined,
  failed?: string,
): boolean {
  return foundAtLaunch && (version !== shown || version === failed);
}

export const UPDATE_MENU_LABEL = "Update Available…";

/** The window's title with the indicator: "Personal · AIOS — update available". Unchanged when `on` is false. */
export function titleWith(title: string, on: boolean): string {
  return on ? `${title || "AIOS"} — update available` : title;
}

/** The release page of a version: this repository's tags are desktop-v<version>. */
export function releaseUrl(version: string): string {
  return `https://github.com${RELEASES}/tag/desktop-v${encodeURIComponent(version)}`;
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
    event: "update-available" | "update-downloaded" | "update-not-available",
    listener: (info: { version: string; releaseNotes?: unknown }) => void,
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
    /** `foundAtLaunch`: the version was first seen by the check made at launch. */
    onChange(state: UpdateState, foundAtLaunch: boolean): void;
    log(line: string): void;
    /** The server is already stopped: the app must come back on the version it has. */
    installFailed(): void;
  },
): Updates | undefined {
  if (plan === "off") return undefined;
  const updater = make();
  let state: UpdateState | undefined;
  let installing = false;
  let launchCheck = true;
  let foundAtLaunch = false;
  const failInstall = () => {
    if (!installing) return;
    installing = false;
    opts.log("the update did not install");
    opts.installFailed();
  };
  const set = (s: UpdateState) => {
    if (s.version !== state?.version) {
      foundAtLaunch = launchCheck;
      opts.log(`update found: ${s.version}`);
    }
    state = s;
    opts.log(
      s.kind === "downloading"
        ? `update download started: ${s.version}`
        : `update ${s.kind}: ${s.version}`,
    );
    opts.onChange(s, foundAtLaunch);
  };
  updater.autoDownload = plan === "auto";
  // Installing on quit would install without the person choosing it.
  updater.autoInstallOnAppQuit = false;
  updater.on("update-not-available", () =>
    opts.log("update check: nothing newer"),
  );
  // Every check that finds a newer version announces it again, the 24-hour ones too.
  updater.on("update-available", (info) => {
    if (info.version === state?.version) return;
    const notes = notesText(info.releaseNotes);
    set(
      plan === "notice"
        ? {
            kind: "available",
            version: info.version,
            url: releaseUrl(info.version),
            notes,
          }
        : { kind: "downloading", version: info.version, notes },
    );
  });
  updater.on("update-downloaded", (info) => {
    if (plan !== "auto") return;
    const notes =
      notesText(info.releaseNotes) ||
      (state?.version === info.version ? state.notes : "");
    set({ kind: "ready", version: info.version, notes });
  });
  updater.on("error", (e) => {
    opts.log(`update failed: ${(e as NodeJS.ErrnoException).code ?? e.name}`);
    failInstall();
  });
  // The error event above logs a failed check or download.
  const check = () =>
    updater.checkForUpdates().then(
      (r) => void r?.downloadPromise?.catch(() => {}),
      () => {},
    );
  void check().then(() => {
    launchCheck = false;
  });
  setInterval(() => void check(), DAY_MS);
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

/**
 * For the browser tests. AIOS_TEST_UPDATE holds JSON `{ plan, version?, notes?, ready? }`: what the check at launch
 * finds. Afterwards a test says what a later check or a finished download brings, with
 * `process.emit("aios-test-update", event, version, notes)`. A packaged build never reads the variable.
 */
export function testUpdater(
  packaged: boolean,
  env: NodeJS.ProcessEnv,
): { plan: UpdatePlan; make: () => Updater } | undefined {
  if (packaged || env.AIOS_TEST_UPDATE === undefined) return undefined;
  const found = JSON.parse(env.AIOS_TEST_UPDATE) as {
    plan: "auto" | "notice";
    version?: string;
    notes?: string;
    ready?: boolean;
  };
  return {
    plan: found.plan,
    make: () => {
      const events = new EventEmitter();
      let first = true;
      (process as unknown as EventEmitter).on(
        "aios-test-update",
        (event: string, version: string, releaseNotes?: string) =>
          events.emit(event, { version, releaseNotes }),
      );
      return {
        autoDownload: false,
        autoInstallOnAppQuit: false,
        async checkForUpdates() {
          if (!first) return null;
          first = false;
          const info = { version: found.version, releaseNotes: found.notes };
          if (found.version === undefined)
            events.emit("update-not-available", info);
          else {
            events.emit("update-available", info);
            if (found.plan === "auto" && found.ready !== false)
              events.emit("update-downloaded", info);
          }
          return null;
        },
        quitAndInstall() {},
        on: (event: string, listener: (arg: never) => void) =>
          events.on(event, listener as (arg: unknown) => void),
      };
    },
  };
}

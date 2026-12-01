/// <reference lib="dom" />
import type { RestoreResult, ShellState } from "../ipc.js";

declare global {
  interface Window {
    aiosShell: {
      state(): Promise<ShellState>;
      chooseStandalone(): Promise<void>;
      retry(): Promise<void>;
      takeBackupKey(): Promise<string | null>;
      backupKeySeen(): Promise<void>;
      backupNow(): Promise<{ path: string } | { cancelled: true }>;
      chooseBackupFolder(): Promise<string | null>;
      restore(typedKey: string): Promise<RestoreResult>;
      onState(fn: (state: ShellState) => void): void;
    };
  }
}

const LEFTOVERS =
  "An earlier restore that did not finish left files in the app's folder: data.incoming, secrets.bin.incoming or restore-pending.json.tmp. Move them elsewhere, then try again.";

type Blocked = Extract<ShellState, { view: "blocked" }>["reason"];

const LOCAL_ONLY =
  "Your notes stay on this computer. Nothing is sent to a server.";

const BLOCKED: Record<Blocked, { heading: string; text: string }> = {
  "storage-unavailable": {
    heading: "No secure storage",
    text: "This computer has no secure storage for the app's keys, so AIOS cannot keep notes here safely.",
  },
  "secrets-missing": {
    heading: "The keys are missing",
    text: "The keys for the notes on this computer are missing. Without them the notes cannot be opened. Restore from a backup, or contact whoever set up this computer.",
  },
  database: {
    heading: "The database did not open",
    text: "The local database could not be opened. Your files have not been changed.",
  },
  "server-stopped": {
    heading: "AIOS stopped",
    text: "AIOS stopped unexpectedly. Your notes are saved up to the last change.",
  },
  "restore-rolled-back": {
    heading: "The restore did not finish",
    text: "The restore did not finish. Your earlier notes are unchanged. Try again.",
  },
  "restore-unfinished": {
    heading: "The restore stopped partway",
    text: "AIOS could not settle an earlier restore, so it starts nothing. Your earlier notes and their keys are in place or in a folder named replaced- and the date, in the app's folder. Nothing has been deleted. Choose Start again to try once more. Do not move or rename anything in that folder, and restore again only after this page is gone, or contact whoever set up this computer.",
  },
  "restore-leftovers": {
    heading: "Files from an earlier restore",
    text: LEFTOVERS,
  },
};

const RESTORE_ERRORS: Record<
  Exclude<Extract<RestoreResult, { error: string }>["error"], "CANCELLED">,
  string
> = {
  NOT_A_BACKUP: "That file is not an AIOS backup.",
  WRONG_KEY: "The backup key does not open this file.",
  NEWER_VERSION:
    "This backup was made by a newer version of AIOS. Update the app, then restore.",
  DATA_EXISTS: LEFTOVERS,
  BUSY: "AIOS is starting or restoring. Wait until it has finished, then try again.",
  UNFINISHED:
    "An earlier restore has not been settled, so this one cannot begin. Nothing was changed. Choose Start again on the page about it.",
};

const KEY_SENTENCE =
  "A backup of this computer's notes can only be opened with this key. Keep it with your recovery codes. It is shown once.";

const view = document.getElementById("view") as HTMLElement;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string,
  props: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.textContent = text;
  return node;
}

function button(text: string, onClick: () => unknown, secondary = false) {
  const b = el("button", text, { type: "button" });
  if (secondary) b.className = "secondary";
  b.addEventListener("click", () => {
    if (b.getAttribute("aria-disabled") !== "true") onClick();
  });
  return b;
}

let ids = 0;
let current: ShellState = { view: "starting" };

function choice(b: HTMLButtonElement, text: string) {
  const id = `choice-${++ids}`;
  const p = el("p", text, { id });
  b.setAttribute("aria-describedby", id);
  const div = el("div", "", { className: "choice" });
  div.append(b, p);
  return div;
}

/** A line that says how an action went, in place of the last one. */
function say(text: string, role: "status" | "alert" = "status") {
  document.getElementById("said")?.remove();
  view.append(el("p", text, { id: "said", role }));
}

async function backUp(action: () => Promise<unknown>) {
  try {
    const r = await action();
    if (typeof r === "object" && r !== null && "path" in r)
      say(`Backup saved: ${r.path}`);
  } catch {
    say("The backup was not written. The log says why.", "alert");
  }
}

const restoreButton = () =>
  button("Restore from a backup", () => renderRestore(current), true);

/** Not a state of the app: a form over whatever the shell showed. */
function renderRestore(back: ShellState) {
  const input = el("input", "", {
    id: "backup-key",
    autocomplete: "off",
    spellcheck: false,
  });
  const label = el("label", "Backup key", { htmlFor: "backup-key" });
  const form = el("form", "");
  form.append(
    el(
      "p",
      "Type the backup key, then choose the backup file. The notes on this computer now are kept, with their keys, in a folder beside the restored ones.",
    ),
    label,
    input,
    el("p", ""),
    el("button", "Choose the backup file", { type: "submit" }),
    " ",
    button("Cancel", () => render(back), true),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    let r: RestoreResult;
    try {
      r = await window.aiosShell.restore(input.value);
    } catch {
      // The main process shows why, as a state of its own.
      return;
    }
    if ("error" in r && r.error !== "CANCELLED")
      say(RESTORE_ERRORS[r.error], "alert");
  });
  const h1 = el("h1", "Restore from a backup", { tabIndex: -1 });
  view.replaceChildren(h1, form);
  input.focus();
}

function render(state: ShellState) {
  current = state;
  const parts: (HTMLElement | string)[] = [];
  let heading: string;
  if (state.view === "choose") {
    heading = "How do you want to use AIOS?";
    const later = button("Connect to my organization's server", () => {}, true);
    later.setAttribute("aria-disabled", "true");
    parts.push(
      choice(
        button("On this computer only", () =>
          window.aiosShell.chooseStandalone(),
        ),
        LOCAL_ONLY,
      ),
      choice(later, "Available in a later version."),
      choice(restoreButton(), "From a backup file and its backup key."),
    );
  } else if (state.view === "starting") {
    heading = "Starting AIOS";
    parts.push(el("p", "Opening your notes.", { role: "status" }));
  } else if (state.view === "blocked") {
    ({ heading } = BLOCKED[state.reason]);
    parts.push(el("p", BLOCKED[state.reason].text));
    if (
      state.reason === "server-stopped" ||
      state.reason.startsWith("restore-")
    )
      parts.push(
        button("Start again", () => window.aiosShell.retry()),
        " ",
      );
    if (
      state.reason !== "storage-unavailable" &&
      state.reason !== "restore-unfinished"
    )
      parts.push(restoreButton());
  } else if (state.view === "backup-key") {
    heading = "Backup key";
    const key = el("p", "", { className: "secret" });
    key.append(el("code", state.key));
    parts.push(
      key,
      el("p", KEY_SENTENCE),
      button("I have saved it", async () => {
        await window.aiosShell.backupKeySeen();
        await backUp(
          state.then === "backup"
            ? window.aiosShell.backupNow
            : window.aiosShell.chooseBackupFolder,
        );
      }),
    );
  } else {
    heading = "Settings";
    if (state.mode === "standalone") {
      const last =
        state.lastBackupAt === null
          ? "No backup yet"
          : `Last backup: ${new Date(state.lastBackupAt).toLocaleString()}`;
      parts.push(
        el("p", LOCAL_ONLY),
        el("h2", "Backups"),
        el(
          "p",
          state.backupFailed
            ? `${last}. The backup at this launch failed; the log says why.`
            : last,
        ),
        el(
          "p",
          state.backupDir === null
            ? "Choose a folder, and AIOS saves a backup there once a day when it starts. The newest 7 are kept."
            : `A backup is saved in ${state.backupDir} once a day when AIOS starts. The newest 7 are kept.`,
        ),
        button("Back up now", () => backUp(window.aiosShell.backupNow)),
        " ",
        button(
          "Choose a backup folder",
          () => backUp(window.aiosShell.chooseBackupFolder),
          true,
        ),
        " ",
        restoreButton(),
        el(
          "p",
          `A restore does not delete the notes it replaces. It moves them, with the keys that open them, into a folder named replaced- and the date, in ${state.appDir}.`,
        ),
      );
    }
  }
  const h1 = el("h1", heading, { tabIndex: -1 });
  view.replaceChildren(h1, ...parts);
  // A screen reader starts at the new view's heading.
  h1.focus();
}

window.aiosShell.onState(render);
window.aiosShell.state().then(render);

/// <reference lib="dom" />
import type {
  AssistantAnswer,
  AssistantState,
  AssistantWish,
  NoteBlock,
  RestoreResult,
  ShellState,
  UpdateState,
} from "../ipc.js";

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
      chooseConnect(address: string): Promise<void>;
      signIn(): Promise<void>;
      forgetServer(): Promise<void>;
      switchMode(): Promise<void>;
      connector(): Promise<Connector>;
      setConnector(enabled: boolean, port?: number): Promise<void>;
      installUpdate(): Promise<{ error: "BUSY" } | undefined>;
      openReleasePage(): Promise<void>;
      back(): Promise<void>;
      assistant(): Promise<AssistantState>;
      setAssistant(wish: AssistantWish): Promise<AssistantAnswer>;
      stopDownload(): Promise<void>;
      forgetModelKey(): Promise<void>;
      removeAssistantProgram(): Promise<void>;
      restart(): Promise<void>;
      onAssistant(fn: (state: AssistantState) => void): void;
      onState(fn: (state: ShellState) => void): void;
    };
  }
}

type Connector = {
  enabled: boolean;
  port: number;
  open: boolean;
  command?: string;
  error?: string;
};

const CONNECTOR_SWITCH =
  "Let an AI app on this computer read and change my notes";
const CONNECTOR_TEXT =
  "This address works until you quit AIOS. After the next start, add it again with the new token. Personal notes are never shared. Any program on this computer that has the token can use it, from any account on it. The command stores the token in that AI app's settings file.";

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
  NOT_A_KEY:
    "That is not a backup key. A key has 52 characters: the letters A to Z and the digits 2 to 7, never 0 or 1.",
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

const hostOf = (origin: string) => new URL(origin).host;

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
  b.addEventListener("click", () => onClick());
  return b;
}

let ids = 0;
let current: ShellState = { view: "starting" };
/** What the address form shows again after the main process refuses an address, and where Back goes. */
let typedAddress = "";
let addressBack: ShellState | undefined;

function choice(b: HTMLButtonElement, text: string) {
  const id = `choice-${++ids}`;
  const p = el("p", text, { id });
  b.setAttribute("aria-describedby", id);
  const div = el("div", "", { className: "choice" });
  div.append(b, p);
  return div;
}

function connectorBox() {
  const box = el("div", "", { className: "connector" });
  window.aiosShell.connector().then((c) => renderConnector(box, c));
  return box;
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

/** The connector switch, the port, and when it is open the command to copy. */
function renderConnector(box: HTMLElement, c: Connector, focus = false) {
  const sw = el("button", "", { type: "button", id: "connector-switch" });
  sw.setAttribute("role", "switch");
  sw.setAttribute("aria-checked", String(c.enabled));
  const track = el("span", "", { className: "track" });
  track.setAttribute("aria-hidden", "true");
  sw.append(track, CONNECTOR_SWITCH);
  const port = el("input", "", {
    id: "connector-port",
    type: "text",
    inputMode: "numeric",
    autocomplete: "off",
    value: String(c.port),
    readOnly: c.enabled,
  });
  const parts: HTMLElement[] = [
    sw,
    el("label", "Port", { htmlFor: "connector-port" }),
    port,
  ];
  const problem = (text: string) => {
    port.setAttribute("aria-invalid", "true");
    port.setAttribute("aria-describedby", "connector-port-error");
    return el("p", text, { id: "connector-port-error", role: "alert" });
  };
  if (c.error === "PORT_IN_USE")
    parts.push(problem(`Port ${c.port} is in use. Choose another.`));
  else if (c.error !== undefined)
    parts.push(problem("The port did not open. The log says why."));
  if (c.open && c.command !== undefined) {
    const command = el("textarea", "", {
      id: "connector-command",
      readOnly: true,
      rows: 4,
      spellcheck: false,
      value: c.command,
    });
    parts.push(
      el("label", "Command", { htmlFor: "connector-command" }),
      command,
      button("Copy", () => {
        command.select();
        // The clipboard API asks for a permission the shell's session refuses; a copy from a click needs none.
        say(
          document.execCommand("copy")
            ? "Copied."
            : "Select the command and copy it.",
        );
      }),
      el("p", CONNECTOR_TEXT),
    );
  }
  sw.addEventListener("click", async () => {
    const wanted = Number(port.value.trim());
    if (
      !c.enabled &&
      !(Number.isInteger(wanted) && wanted >= 1 && wanted <= 65535)
    ) {
      box.querySelector("#connector-port-error")?.remove();
      port.after(problem("Choose a port from 1 to 65535."));
      port.focus();
      return;
    }
    try {
      await window.aiosShell.setConnector(!c.enabled, wanted);
    } catch {
      say("The setting was not saved. The log says why.", "alert");
    }
    renderConnector(box, await window.aiosShell.connector(), true);
  });
  box.replaceChildren(...parts);
  if (focus) sw.focus();
}

/** Shown first in settings: the app never restarts into an update on its own. */
function updateParts(u: UpdateState): HTMLElement[] {
  const failed = () => say("That did not work. The log says why.", "alert");
  if (u.kind !== "available") {
    const install = button("Restart and install", () =>
      window.aiosShell.installUpdate().then((r) => {
        if (r?.error === "BUSY") say(RESTORE_ERRORS.BUSY, "alert");
      }, failed),
    );
    install.disabled = u.kind === "downloading";
    return [
      el(
        "p",
        u.kind === "ready"
          ? `Version ${u.version} is ready. Restart to install.`
          : `Version ${u.version} is downloading.`,
      ),
      install,
    ];
  }
  return [
    el("p", `Version ${u.version} is available.`),
    button("Open the release page", () =>
      window.aiosShell.openReleasePage().catch(failed),
    ),
  ];
}

/** Release notes are untrusted: every character goes through textContent, and only headings, items and bold are drawn. */
function notesRegion(blocks: NoteBlock[]): HTMLElement {
  const region = el("div", "", { className: "notes", tabIndex: 0 });
  region.setAttribute("role", "region");
  region.setAttribute("aria-label", "Release notes");
  let list: HTMLUListElement | undefined;
  for (const block of blocks) {
    const node = el(
      block.kind === "heading" ? "h3" : block.kind === "item" ? "li" : "p",
      "",
    );
    node.append(
      ...block.parts.map((part) =>
        el(part.bold ? "strong" : "span", part.text),
      ),
    );
    if (block.kind !== "item") {
      list = undefined;
      region.append(node);
      continue;
    }
    if (list === undefined) {
      list = el("ul", "");
      region.append(list);
    }
    list.append(node);
  }
  return region;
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

/** The server's address, with the reason the last one was refused tied to the field. */
function renderAddress(
  state: Extract<ShellState, { view: "connect-address" }>,
) {
  const input = el("input", "", {
    id: "server-address",
    type: "text",
    autocomplete: "off",
    spellcheck: false,
    value: typedAddress,
  });
  input.setAttribute("autocapitalize", "off");
  const described = ["address-hint"];
  const form = el("form", "");
  form.append(
    el("label", "Server address", { htmlFor: "server-address" }),
    input,
    el(
      "p",
      "The address your organization gave you, such as notes.example.com.",
      { id: "address-hint" },
    ),
  );
  if (state.error !== undefined) {
    form.append(el("p", state.error, { id: "address-error", role: "alert" }));
    described.push("address-error");
    input.setAttribute("aria-invalid", "true");
  }
  input.setAttribute("aria-describedby", described.join(" "));
  form.append(el("button", "Connect", { type: "submit" }));
  const back = addressBack;
  if (back !== undefined)
    form.append(
      " ",
      button("Back", () => render(back), true),
    );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    typedAddress = input.value;
    say("Checking the server.");
    try {
      await window.aiosShell.chooseConnect(input.value);
    } catch {
      say("The address could not be checked. Try again.", "alert");
    }
  });
  return form;
}

function render(state: ShellState) {
  current = state;
  if (state.view !== "connect-address") addressBack = undefined;
  const parts: (HTMLElement | string)[] = [];
  let heading: string;
  if (state.view === "connect-address") {
    heading = "Connect to your organization's server";
    parts.push(renderAddress(state));
  } else if (state.view === "signed-out") {
    heading = "Sign in";
    parts.push(
      el(
        "p",
        `AIOS is connected to ${hostOf(state.server)}. Sign in with your browser, and approve this app there.`,
      ),
    );
    if (state.notice !== undefined)
      parts.push(el("p", state.notice, { role: "alert" }));
    if (state.error !== undefined)
      parts.push(el("p", state.error, { role: "alert" }));
    else if (state.waiting)
      parts.push(
        el(
          "p",
          "Waiting for your browser. Approve the sign-in there, and AIOS opens.",
          { role: "status" },
        ),
      );
    parts.push(
      button(
        state.error === undefined ? "Sign in with your browser" : "Try again",
        () => window.aiosShell.signIn(),
      ),
    );
  } else if (state.view === "choose") {
    heading = "How do you want to use AIOS?";
    parts.push(
      choice(
        button("On this computer only", () =>
          window.aiosShell.chooseStandalone(),
        ),
        LOCAL_ONLY,
      ),
      choice(
        button(
          "Connect to my organization's server",
          () => {
            addressBack = state;
            render({ view: "connect-address" });
          },
          true,
        ),
        "Sign in with your browser. Your notes stay on the server.",
      ),
      choice(restoreButton(), "From a backup file and its backup key."),
    );
  } else if (state.view === "no-notes") {
    heading = "No notes on this computer";
    parts.push(
      el("p", "AIOS kept notes on this computer before, and finds none now."),
      choice(
        button("Start new", () => window.aiosShell.chooseStandalone()),
        "An empty set of notes, with new keys.",
      ),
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
  } else if (state.view === "update") {
    heading = "Update available";
    if (state.installFailed)
      parts.push(
        el(
          "p",
          `Version ${state.update.version} did not install the last time. The log says why.`,
          { role: "alert" },
        ),
      );
    parts.push(
      ...updateParts(state.update),
      " ",
      button("Not now", () => window.aiosShell.back(), true),
      el("h2", "What's new"),
      state.blocks.length === 0
        ? el("p", "No release notes came with this version.")
        : notesRegion(state.blocks),
    );
  } else {
    heading = "Settings";
    // Settings… can open over a page that is the only way out of a state: Back returns to it.
    parts.push(
      button("Back", () => window.aiosShell.back(), true),
      " ",
    );
    if (state.update !== undefined)
      parts.push(el("h2", "Update"), ...updateParts(state.update));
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
        el("h2", "AI apps"),
        connectorBox(),
        el("h2", "Mode"),
        choice(
          button("Switch mode", () => window.aiosShell.switchMode(), true),
          "Use AIOS with your organization's server instead. AIOS restarts. The notes on this computer are kept for when you switch back.",
        ),
      );
    } else {
      parts.push(
        el(
          "p",
          state.server === null
            ? "No server is chosen yet."
            : `Connected to ${hostOf(state.server)}.`,
        ),
      );
      if (state.server !== null)
        parts.push(
          choice(
            button(
              "Forget this server",
              () => window.aiosShell.forgetServer(),
              true,
            ),
            "Signs this app out and removes the address. Your notes stay on the server.",
          ),
        );
      parts.push(
        el("h2", "Mode"),
        choice(
          button("Switch mode", () => window.aiosShell.switchMode(), true),
          "Use AIOS on this computer only. AIOS restarts. The server's address is kept for when you switch back.",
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

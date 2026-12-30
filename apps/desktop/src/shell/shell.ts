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
import type { AssistantModel } from "../settings.js";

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

const REACHES_ANTHROPIC =
  "Your notes are kept on this computer. When you ask the assistant, what it reads goes to Anthropic.";

const ASSISTANT_SWITCH = "Use the assistant on this Mac";

/** In the order they are offered. This page can import types alone, so the names are written out. */
const MODELS: Record<AssistantModel, string> = {
  "claude-sonnet-5-6": "Claude Sonnet 5.6",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-opus-5-6": "Claude Opus 5.6",
};

type AssistantOff = Extract<AssistantState, { kind: "off" }>;
/** The states with a form in them. */
type AssistantForm = Extract<AssistantState, { kind: "off" | "on" | "failed" }>;
type AssistantProblem =
  | Exclude<AssistantAnswer, "ok">
  | NonNullable<AssistantOff["failed"]>
  | "no-key";

const ASSISTANT_PROBLEMS: Record<AssistantProblem, string> = {
  "no-key": "Type your Anthropic API key.",
  refused: "Anthropic did not accept this key.",
  unreachable:
    "The key could not be checked. Look at your connection and try again.",
  "not-stored":
    "This Mac's secure storage did not take the key, so nothing was changed.",
  "no-limit-given": "Type an amount from 0 to 1 million, or choose No limit.",
  download: "The download did not finish. Try again.",
  space:
    "There is not enough space on this Mac. The assistant needs about 1 GB free while it is set up.",
  check:
    "The download is not what Anthropic published, so AIOS did not keep it. Try again later.",
  "not-removed": "Claude Code was not removed. The log says why.",
};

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

/** What the app last said of the assistant, or undefined while a new box waits for it. */
let assistantState: AssistantState | undefined;
/** What a change under way says of itself. */
let assistantDoing: string | undefined;
let assistantProblem: AssistantProblem | undefined;
/** What is typed in the assistant's form, for when it is drawn again. The key only until it is sent. */
const typed = {
  key: "",
  model: undefined as AssistantModel | undefined,
  limit: "20",
  unlimited: false,
};
let progressHeardAt = 0;

const keyKept = (state: AssistantForm) => state.kind !== "off" || state.hasKey;
const needsLimit = (state: AssistantForm) =>
  state.kind === "off" && state.needsLimit;

/** Dollars and cents, as isLimit in settings.ts takes them, or undefined. */
function limitOf(text: string): number | undefined {
  // Number("") is 0, which would be a limit.
  if (!/^\d+(\.\d{1,2})?$/.test(text.trim())) return undefined;
  const dollars = Number(text);
  return dollars <= 1_000_000 ? dollars : undefined;
}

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

const didNotWork = () => say("That did not work. The log says why.", "alert");

function switchButton(id: string, name: string, on: boolean) {
  const sw = el("button", "", { type: "button", id });
  sw.setAttribute("role", "switch");
  sw.setAttribute("aria-checked", String(on));
  const track = el("span", "", { className: "track" });
  track.setAttribute("aria-hidden", "true");
  sw.append(track, name);
  return sw;
}

/** The connector switch, the port, and when it is open the command to copy. */
function renderConnector(box: HTMLElement, c: Connector, focus = false) {
  const sw = switchButton("connector-switch", CONNECTOR_SWITCH, c.enabled);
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

/** The assistant's part of the settings, with its heading. Empty until the app has said what to draw. */
function assistantBox() {
  const box = el("div", "", { id: "assistant", className: "assistant" });
  assistantState = undefined;
  window.aiosShell.assistant().then((state) => {
    // A change that came meanwhile is newer, or another follows it.
    if (assistantState === undefined) showAssistant(state);
  });
  return box;
}

function showAssistant(state: AssistantState) {
  // The limit and the model are kept with the settings now, and a later form starts from there.
  if (state.kind === "restart") {
    typed.model = undefined;
    typed.limit = "20";
    typed.unlimited = false;
  }
  assistantState = state;
  drawAssistant();
}

/** One change at a time: Anthropic may take 15 seconds to answer about a key. */
async function changeAssistant(
  doing: string,
  work: () => Promise<AssistantAnswer> | Promise<void>,
) {
  if (assistantDoing !== undefined) return;
  document.getElementById("said")?.remove();
  assistantDoing = doing;
  assistantProblem = undefined;
  drawAssistant();
  try {
    const answer = await work();
    if (typeof answer === "string" && answer !== "ok")
      assistantProblem = answer;
  } catch {
    didNotWork();
  }
  assistantDoing = undefined;
  drawAssistant();
}

/** Sends the form, or says on the page what is missing in it. */
function sendAssistant(state: AssistantForm) {
  if (assistantDoing !== undefined) return;
  const key = typed.key.trim();
  const limit = typed.unlimited ? null : limitOf(typed.limit);
  const missing =
    key === "" && !keyKept(state)
      ? "no-key"
      : needsLimit(state) && limit === undefined
        ? "no-limit-given"
        : undefined;
  if (missing !== undefined) {
    assistantProblem = missing;
    drawAssistant();
    document
      .getElementById(
        missing === "no-key" ? "assistant-key" : "assistant-limit",
      )
      ?.focus();
    return;
  }
  const wish: AssistantWish = {
    enabled: true,
    model: typed.model ?? state.model,
    ...(key !== "" && { key }),
    ...(needsLimit(state) && { limit }),
  };
  typed.key = "";
  void changeAssistant("Checking the key with Anthropic.", () =>
    window.aiosShell.setAssistant(wish),
  );
}

/** Draws what the app last said, with what the person has typed. The focus stays where it was. */
function drawAssistant() {
  const box = document.getElementById("assistant");
  const state = assistantState;
  if (box === null || state === undefined) return;
  const progress = document.getElementById("assistant-progress");
  if (state.kind === "downloading" && progress !== null) {
    // Not drawn again: that would take the focus off the button at each megabyte.
    showProgress(progress, state);
    return;
  }
  const drawn = JSON.stringify([state, assistantDoing, assistantProblem]);
  // The same is not drawn, and said, twice.
  if (drawn === box.dataset.drawn) return;
  box.dataset.drawn = drawn;
  const focused = box.contains(document.activeElement)
    ? document.activeElement?.id
    : undefined;
  const heading = el("h2", "Assistant", {
    id: "assistant-heading",
    tabIndex: -1,
  });
  if (state.kind === "hidden") box.replaceChildren();
  else box.replaceChildren(heading, ...assistantParts(state));
  const reaches =
    state.kind === "restart" || state.kind === "on" || state.kind === "failed";
  const where = document.getElementById("where-notes-are");
  if (where !== null)
    where.textContent = reaches ? REACHES_ANTHROPIC : LOCAL_ONLY;
  if (focused !== undefined)
    (document.getElementById(focused) ?? heading).focus();
}

function assistantParts(
  state: Exclude<AssistantState, { kind: "hidden" }>,
): HTMLElement[] {
  const restart = () => {
    const b = button("Restart AIOS", () =>
      window.aiosShell.restart().catch(didNotWork),
    );
    b.id = "assistant-restart";
    return b;
  };
  switch (state.kind) {
    case "off": {
      const parts: HTMLElement[] = [
        el(
          "p",
          "Ask questions about your notes. You need your own Anthropic API key, and Anthropic charges you for what you use.",
        ),
      ];
      if (!state.hasProgram)
        parts.push(
          el(
            "p",
            "Turning it on downloads Claude Code from Anthropic, about 180 MB, and uses about 400 MB on this Mac.",
          ),
        );
      parts.push(assistantForm(state));
      if (state.hasKey) {
        const forget = button(
          "Forget the key",
          () => changeAssistant("", window.aiosShell.forgetModelKey),
          true,
        );
        forget.id = "assistant-forget";
        parts.push(forget);
      }
      if (state.hasProgram) {
        const remove = button(
          "Remove Claude Code",
          () => changeAssistant("", window.aiosShell.removeAssistantProgram),
          true,
        );
        remove.id = "assistant-remove";
        const removal = choice(
          remove,
          "Frees about 400 MB. Your notes and your key stay.",
        );
        if (problemOf(state) === "not-removed")
          removal.append(
            el("p", ASSISTANT_PROBLEMS["not-removed"], { role: "alert" }),
          );
        parts.push(removal);
      }
      return parts;
    }
    case "downloading": {
      const progress = el("p", "", { id: "assistant-progress" });
      progress.setAttribute("aria-hidden", "true");
      const heard = el("p", "", { id: "assistant-heard", className: "heard" });
      heard.setAttribute("role", "status");
      progressHeardAt = Number.NEGATIVE_INFINITY;
      showProgress(progress, state, heard);
      const stop = button(
        "Stop the download",
        () => window.aiosShell.stopDownload().catch(didNotWork),
        true,
      );
      stop.id = "assistant-stop";
      return [progress, heard, stop];
    }
    case "restart":
      return [
        el("p", "Save your notes, then restart AIOS to finish.", {
          role: "status",
        }),
        restart(),
      ];
    case "on":
      return [
        el(
          "p",
          `The assistant is on. It uses port ${state.port} on this Mac. Only programs on this Mac can reach it, and it refuses requests without AIOS's key.`,
        ),
        assistantSwitch(true),
        assistantForm(state),
      ];
    case "failed":
      return [
        el(
          "p",
          "The assistant is not running. Your notes are not affected. The log says where it stopped.",
        ),
        restart(),
        assistantSwitch(true),
        assistantForm(state),
      ];
  }
}

/** What is seen follows each megabyte. What a screen reader says changes at most every ten seconds. */
function showProgress(
  seen: HTMLElement,
  { done, total }: Extract<AssistantState, { kind: "downloading" }>,
  heard = document.getElementById("assistant-heard"),
) {
  const mb = (bytes: number) => Math.trunc(bytes / 1e6);
  seen.textContent = `Downloading: ${mb(done)} of ${mb(total)} MB.`;
  if (heard === null || Date.now() - progressHeardAt < 10_000) return;
  progressHeardAt = Date.now();
  heard.textContent = seen.textContent;
}

/** Off, it sends the form it is in. On, it turns the assistant off. */
function assistantSwitch(on: boolean) {
  const sw = switchButton("assistant-switch", ASSISTANT_SWITCH, on);
  if (assistantDoing !== undefined) sw.setAttribute("aria-disabled", "true");
  if (!on) sw.type = "submit";
  else
    sw.addEventListener("click", () =>
      changeAssistant("", () =>
        window.aiosShell.setAssistant({ enabled: false }),
      ),
    );
  return sw;
}

/** What the page has to say of the last try. How it ended is no news while the next one is under way. */
const problemOf = (state: AssistantForm): AssistantProblem | undefined =>
  assistantDoing === undefined
    ? (assistantProblem ?? (state.kind === "off" ? state.failed : undefined))
    : undefined;

/** Ties `hints` to `field`, and what is wrong with it, which is put after it. */
function explain(
  field: HTMLElement,
  hints: string[],
  problem: AssistantProblem | undefined,
) {
  if (problem !== undefined) {
    const id = `${field.id}-error`;
    field.after(el("p", ASSISTANT_PROBLEMS[problem], { id, role: "alert" }));
    field.setAttribute("aria-invalid", "true");
    hints.unshift(id);
  }
  field.setAttribute("aria-describedby", hints.join(" "));
}

/** The key and the model, and the limit when none was ever given. */
function assistantForm(state: AssistantForm) {
  const problem = problemOf(state);
  const form = el("form", "", { noValidate: true });

  const key = el("input", "", {
    id: "assistant-key",
    type: "password",
    autocomplete: "off",
    spellcheck: false,
    value: typed.key,
  });
  const hints = ["assistant-key-hint"];
  form.append(
    el("label", "Anthropic API key", { htmlFor: "assistant-key" }),
    key,
  );
  if (keyKept(state)) {
    form.append(
      el(
        "p",
        "A key is kept. Leave this empty to use it, or type another one.",
        { id: "assistant-key-kept" },
      ),
    );
    hints.push("assistant-key-kept");
  }
  form.append(
    el(
      "p",
      "Kept in this Mac's secure storage. It is not in the backups AIOS makes.",
      { id: "assistant-key-hint" },
    ),
  );
  explain(
    key,
    hints,
    problem === "no-key" ||
      problem === "refused" ||
      problem === "unreachable" ||
      problem === "not-stored"
      ? problem
      : undefined,
  );

  const model = el("select", "", { id: "assistant-model" });
  for (const [value, label] of Object.entries(MODELS))
    model.append(el("option", label, { value }));
  model.value = typed.model ?? state.model;
  form.append(el("label", "Model", { htmlFor: "assistant-model" }), model);

  const limit = el("input", "", {
    id: "assistant-limit",
    type: "text",
    inputMode: "decimal",
    autocomplete: "off",
    value: typed.limit,
    disabled: typed.unlimited,
  });
  const unlimited = el("input", "", {
    id: "assistant-no-limit",
    type: "checkbox",
    checked: typed.unlimited,
  });
  if (needsLimit(state)) {
    const none = el("label", "", { className: "check" });
    none.append(unlimited, "No limit");
    form.append(
      el("label", "Spending limit, in dollars a month", {
        htmlFor: "assistant-limit",
      }),
      limit,
    );
    explain(
      limit,
      ["assistant-limit-hint"],
      problem === "no-limit-given" ? problem : undefined,
    );
    form.append(
      none,
      el(
        "p",
        "AIOS stops at this limit. You can also set one in your Anthropic account.",
        { id: "assistant-limit-hint" },
      ),
    );
  }

  if (problem === "download" || problem === "space" || problem === "check")
    form.append(el("p", ASSISTANT_PROBLEMS[problem], { role: "alert" }));
  if (state.kind === "off") form.append(assistantSwitch(false));
  else
    form.append(el("button", "Save", { id: "assistant-save", type: "submit" }));
  form.append(
    el("p", assistantDoing ?? "", { id: "assistant-doing", role: "status" }),
  );

  form.addEventListener("input", () => {
    typed.key = key.value;
    typed.model = model.value as AssistantModel;
    typed.limit = limit.value;
    typed.unlimited = unlimited.checked;
    limit.disabled = unlimited.checked;
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    sendAssistant(state);
  });
  return form;
}

/** Shown first in settings: the app never restarts into an update on its own. */
function updateParts(u: UpdateState): HTMLElement[] {
  if (u.kind !== "available") {
    const install = button("Restart and install", () =>
      window.aiosShell.installUpdate().then((r) => {
        if (r?.error === "BUSY") say(RESTORE_ERRORS.BUSY, "alert");
      }, didNotWork),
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
      window.aiosShell.openReleasePage().catch(didNotWork),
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
        el("p", LOCAL_ONLY, { id: "where-notes-are" }),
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
        assistantBox(),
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
window.aiosShell.onAssistant(showAssistant);
window.aiosShell.state().then(render);

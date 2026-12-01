/// <reference lib="dom" />
import type { ShellState } from "../ipc.js";

declare global {
  interface Window {
    aiosShell: {
      state(): Promise<ShellState>;
      chooseStandalone(): Promise<void>;
      retry(): Promise<void>;
      onState(fn: (state: ShellState) => void): void;
    };
  }
}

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
};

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

function choice(b: HTMLButtonElement, text: string) {
  const id = `choice-${++ids}`;
  const p = el("p", text, { id });
  b.setAttribute("aria-describedby", id);
  const div = el("div", "", { className: "choice" });
  div.append(b, p);
  return div;
}

function render(state: ShellState) {
  const parts: HTMLElement[] = [];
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
    );
  } else if (state.view === "starting") {
    heading = "Starting AIOS";
    parts.push(el("p", "Opening your notes.", { role: "status" }));
  } else if (state.view === "blocked") {
    ({ heading } = BLOCKED[state.reason]);
    parts.push(el("p", BLOCKED[state.reason].text));
    if (state.reason === "server-stopped")
      parts.push(button("Start again", () => window.aiosShell.retry()));
  } else {
    heading = "Settings";
    if (state.mode === "standalone") parts.push(el("p", LOCAL_ONLY));
  }
  const h1 = el("h1", heading, { tabIndex: -1 });
  view.replaceChildren(h1, ...parts);
  // A screen reader starts at the new view's heading.
  h1.focus();
}

window.aiosShell.onState(render);
window.aiosShell.state().then(render);

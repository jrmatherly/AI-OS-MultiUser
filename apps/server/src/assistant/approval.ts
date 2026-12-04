import { createHash } from "node:crypto";

/** Whether a write waits for the person. `update` is true for a change to an existing note. `automation` is true for a write into the Automation folder. */
export function needsApproval(write: {
  shared: boolean;
  update: boolean;
  automation: boolean;
}): boolean {
  return write.shared || write.update || write.automation;
}

const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/u;
const mark = (cp: number) =>
  `⟦U+${cp.toString(16).toUpperCase().padStart(4, "0")}⟧`;

/** `text` with each character that does not print or that hides in a line replaced by ⟦U+XXXX⟧. Newline, tab and a plain space inside a line stay. */
export function showHidden(text: string): string {
  let out = "";
  // By code unit, so a lone surrogate is seen rather than skipped.
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) as number;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    out +=
      ch !== "\n" && ch !== "\t" && ch !== " " && HIDDEN.test(ch)
        ? mark(cp)
        : ch;
  }
  return out.replace(/[ \t]+(?=\n|$)/g, (run) =>
    [...run].map((c) => mark(c.codePointAt(0) as number)).join(""),
  );
}

const NAMED: Record<string, string> = {
  colon: ":",
  amp: "&",
  sol: "/",
  period: ".",
  lt: "<",
  gt: ">",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(colon|amp|sol|period|lt|gt));/g,
    (whole, dec?: string, hex?: string, name?: string) => {
      if (name) return NAMED[name] as string;
      const cp = dec ? Number(dec) : Number.parseInt(hex as string, 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    },
  );
}

const SCHEME = /^(?:https?:|mailto:)/i;
const ADDRESS = /(?:https?:|mailto:)[^\s<>]+/gi;

/** Every https:, http: and mailto: address in `text` after HTML entities are decoded, in order, each once, each through showHidden. */
export function linksOf(text: string): string[] {
  const found: string[] = [];
  // Entities do not shape markdown, so the structure is read from the raw
  // text. A decoded "&gt;" could otherwise end an address early.
  const plain = (raw: string) => {
    const hits: [number, string][] = [];
    const decoded = decodeEntities(raw);
    for (const m of decoded.matchAll(ADDRESS)) hits.push([m.index, m[0]]);
    for (const m of raw.matchAll(ADDRESS))
      hits.push([
        decodeEntities(raw.slice(0, m.index)).length,
        decodeEntities(m[0]),
      ]);
    for (const [, link] of hits.sort((a, b) => a[0] - b[0])) found.push(link);
  };
  let from = 0;
  // A backslash-escaped ">" does not close the address, and an unescaped "<" is not allowed in it.
  for (const m of text.matchAll(/\]\(<((?:\\.|[^\\\n<])*?)>\)/g)) {
    const inside = decodeEntities(m[1] as string);
    if (!SCHEME.test(inside)) continue;
    plain(text.slice(from, m.index));
    found.push(inside);
    from = m.index + m[0].length;
  }
  plain(text.slice(from));
  return [...new Set(found.map(showHidden))];
}

export type ApprovalOutcome = "allowed" | "refused" | "expired";
export type Approvals = {
  /** Settles on an answer, after `ms`, or as "refused" when `signal` aborts or is already aborted. A second open of a waiting id settles as "refused". */
  open(id: string, ms: number, signal: AbortSignal): Promise<ApprovalOutcome>;
  /** False when no approval with that id is waiting. */
  answer(id: string, allow: boolean): boolean;
};

export function createApprovals(): Approvals {
  const waiting = new Map<string, (outcome: ApprovalOutcome) => void>();
  return {
    open(id, ms, signal) {
      if (signal.aborted || waiting.has(id)) return Promise.resolve("refused");
      return new Promise((resolve) => {
        const settle = (outcome: ApprovalOutcome) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          waiting.delete(id);
          resolve(outcome);
        };
        const onAbort = () => settle("refused");
        const timer = setTimeout(() => settle("expired"), ms);
        signal.addEventListener("abort", onAbort);
        waiting.set(id, settle);
      });
    },
    answer(id, allow) {
      const settle = waiting.get(id);
      settle?.(allow ? "allowed" : "refused");
      return settle !== undefined;
    },
  };
}

export type Tickets = {
  /** One ticket for this tool and this input. */
  grant(tool: string, input: unknown): void;
  /** True once for each grant of the same tool and input, compared as canonical JSON. */
  take(tool: string, input: unknown): boolean;
};

const sortKeys = (_: string, value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      )
    : value;

// The fixed-length hash goes first, so no tool name can run into it.
const ticketKey = (tool: string, input: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(input, sortKeys) ?? "undefined")
    .digest("hex") + tool;

export function createTickets(): Tickets {
  const count = new Map<string, number>();
  return {
    grant(tool, input) {
      const key = ticketKey(tool, input);
      count.set(key, (count.get(key) ?? 0) + 1);
    },
    take(tool, input) {
      const key = ticketKey(tool, input);
      const left = count.get(key) ?? 0;
      if (left === 0) return false;
      if (left === 1) count.delete(key);
      else count.set(key, left - 1);
      return true;
    },
  };
}

/** A deadline that counts only while not paused. `spent` is called once, when `ms` of unpaused time has passed. */
export function createBudget(
  ms: number,
  spent: () => void,
): { pause(): void; resume(): void; stop(): void } {
  let left = ms;
  let started = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const run = () => {
    started = Date.now();
    timer = setTimeout(() => {
      done = true;
      timer = undefined;
      spent();
    }, left);
  };
  run();
  return {
    pause() {
      if (!timer) return;
      clearTimeout(timer);
      timer = undefined;
      left -= Date.now() - started;
    },
    resume() {
      if (!done && !timer) run();
    },
    stop() {
      done = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

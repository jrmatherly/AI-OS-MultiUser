import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

/** Whether a write waits for the person. `update` is true for a change to an existing note. `automation` is true for a write into the Automation folder. */
export function needsApproval(write: {
  shared: boolean;
  update: boolean;
  automation: boolean;
}): boolean {
  return write.shared || write.update || write.automation;
}

const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800\u27e6]/u;
const mark = (cp: number) =>
  `⟦U+${cp.toString(16).toUpperCase().padStart(4, "0")}⟧`;

/** `text` with each character that does not print or that hides in a line replaced by ⟦U+XXXX⟧. Newline, tab and a plain space inside a line stay. A literal ⟦ is marked too, so every ⟦ in the output begins a mark and two texts never look the same. */
export function showHidden(text: string): string {
  let out = "";
  // By code point: a lone surrogate comes out as its own code point, so it is seen rather than skipped.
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

export const LINKS_DEADLINE_MS = 1000;

/** linksOf could not read the text. `reason` is "timeout", "exit" for a worker that stopped without an answer, or the class of what the parser threw. */
export class LinksUnreadError extends Error {
  constructor(readonly reason: string) {
    super(`links not read: ${reason}`);
  }
}

// Some texts take the parser seconds, so it runs in a worker that can be stopped.
// The worker is source text, not a file, so it loads the same from vitest's .ts and from dist.
const MARKED = pathToFileURL(
  createRequire(import.meta.url).resolve("marked"),
).href;
// No require or import statement: the code is read as CommonJS or as a module, as the process's flags say.
const READER = `const { parentPort, workerData } = process.getBuiltinModule("node:worker_threads");
import(workerData.marked).then(({ Marked }) => {
  // Its own instance, so a marked.use() elsewhere cannot change what it reads.
  const parser = new Marked();
  const found = [];
  parser.walkTokens(parser.lexer(workerData.text), (token) => {
    if (token.type === "link" || token.type === "image") found.push(token.href);
    // Every raw HTML tag is listed whole: no list of attributes can be complete.
    else if (token.type === "html") found.push(token.raw);
  });
  parentPort.postMessage(found);
});`;

/** Every link, image and raw-HTML address in `text` as the web page's parser reads it, in order, each once, each through showHidden. Rejects with LinksUnreadError past LINKS_DEADLINE_MS, when the parser throws, or when the worker stops without an answer. */
// Must use the same parser and version as apps/web/src/markdown/render.ts.
export function linksOf(text: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(READER, {
      eval: true,
      workerData: { marked: MARKED, text },
    });
    let done = false;
    const end = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      settle();
    };
    const timer = setTimeout(
      () => end(() => reject(new LinksUnreadError("timeout"))),
      LINKS_DEADLINE_MS,
    );
    worker.once("message", (found: string[]) =>
      end(() => resolve([...new Set(found.map(showHidden))])),
    );
    worker.once("error", (e: unknown) =>
      end(() =>
        reject(new LinksUnreadError(e instanceof Error ? e.name : typeof e)),
      ),
    );
    // After a message or an error this finds the promise settled.
    worker.once("exit", () => end(() => reject(new LinksUnreadError("exit"))));
  });
}

export type ApprovalOutcome = "allowed" | "refused" | "expired";
export type Approvals = {
  /** Settles on an answer, after `ms`, or as "refused" when `signal` aborts or is already aborted. A second open of a waiting id settles as "refused". `onExtend` hears each extend. */
  open(
    id: string,
    ms: number,
    signal: AbortSignal,
    onExtend?: (ms: number) => void,
  ): Promise<ApprovalOutcome>;
  /** False when no approval with that id is waiting. */
  answer(id: string, allow: boolean): boolean;
  /** Restarts a waiting approval's timer at `ms`. False when none with that id is waiting, or it was extended before. */
  extend(id: string, ms: number): boolean;
};

export function createApprovals(): Approvals {
  const waiting = new Map<
    string,
    { settle(outcome: ApprovalOutcome): void; extend(ms: number): boolean }
  >();
  return {
    open(id, ms, signal, onExtend) {
      if (signal.aborted || waiting.has(id)) return Promise.resolve("refused");
      return new Promise((resolve) => {
        const settle = (outcome: ApprovalOutcome) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          waiting.delete(id);
          resolve(outcome);
        };
        const onAbort = () => settle("refused");
        let timer = setTimeout(() => settle("expired"), ms);
        let extended = false;
        signal.addEventListener("abort", onAbort);
        waiting.set(id, {
          settle,
          extend(more) {
            if (extended) return false;
            extended = true;
            clearTimeout(timer);
            timer = setTimeout(() => settle("expired"), more);
            onExtend?.(more);
            return true;
          },
        });
      });
    },
    answer(id, allow) {
      const w = waiting.get(id);
      w?.settle(allow ? "allowed" : "refused");
      return w !== undefined;
    },
    extend(id, ms) {
      return waiting.get(id)?.extend(ms) ?? false;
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

/** A deadline that counts only while not paused. `spent` is called once, when `ms` of unpaused time has passed. Pauses nest: the clock runs again once every `pause()` has its `resume()`. */
export function createBudget(
  ms: number,
  spent: () => void,
): { pause(): void; resume(): void; stop(): void } {
  let left = ms;
  let started = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  let pauses = 0;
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
      if (pauses++ > 0 || !timer) return;
      clearTimeout(timer);
      timer = undefined;
      left -= Date.now() - started;
    },
    resume() {
      if (pauses === 0 || --pauses > 0) return;
      if (!done && !timer) run();
    },
    stop() {
      done = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

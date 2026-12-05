import { randomUUID } from "node:crypto";
import type { ApprovalOutcome } from "./approval.js";
import type { ApprovalAsked, AssistantEvent, Ending } from "./turn.js";

/** An approval as the log keeps it: `settled` once settled and its body emptied, `extended` once given more time. */
type Approval = ApprovalAsked & {
  settled?: ApprovalOutcome;
  extended?: boolean;
};

export type ChatEvent =
  | Exclude<AssistantEvent, ApprovalAsked>
  | Approval
  | { type: "prompt"; text: string };
export type Entry = { seq: number; at: number; event: ChatEvent };
export type ChatSummary = {
  id: string;
  title: string;
  startedAt: number;
  usedAt: number;
  running: boolean;
};

/** Thrown by start when the chat's log has reached MAX_CHAT_BYTES. A running turn may pass it. */
export class ChatFullError extends Error {}

export const MAX_CHAT_BYTES = 2 * 1024 * 1024;
export const MAX_CHATS = 20;

type Follower = {
  sessionId: string;
  ended: boolean;
  /** The one entry an ended follower still yields: SANDBOX, when the sandbox failed. */
  final?: Entry;
  wake(): void;
};

export type Chat = {
  readonly id: string;
  title: string;
  startedAt: number;
  usedAt: number;
  /** Entry n has seq n + 1, and none is ever removed. */
  entries: Entry[];
  /** UTF-8 bytes of each event as appended. */
  bytes: number;
  running: boolean;
  /** The index of the running or last turn's first entry. */
  turn: number;
  /** The SDK's conversation, from the last `done`. */
  session?: string;
  followers: Set<Follower>;
};

export type PersonChats = {
  get(id: string): Chat | undefined;
  /** Appends the prompt to `chat`, or to a new chat, and sets it running. A new chat past MAX_CHATS removes the least recently used idle one. */
  open(chat: Chat | undefined, prompt: string): Chat;
  /** Appends one of the turn's events. `settled` empties its approval first; `extended` gives it its time again. */
  append(chat: Chat, event: Exclude<AssistantEvent, Ending>): void;
  /** In one step: settles the turn's waiting approvals as refused, appends `last`, clears running and wakes every follower. */
  finish(chat: Chat, last: Ending): void;
  /** `readable` is checked after each wake and before each entry. */
  follow(
    chat: Chat,
    sessionId: string,
    after: number,
    signal: AbortSignal,
    readable: () => boolean,
  ): { head: number; entries: AsyncIterable<Entry> };
  /** Newest first. */
  list(): ChatSummary[];
  /** Removes the chat and ends its followers. */
  remove(id: string): boolean;
  endSession(sessionId: string): void;
  /** Removes every chat and ends every follower. */
  endAll(): void;
  /** As endAll, but each follower first gets one SANDBOX entry. */
  fail(): void;
};

const emptied = (event: Approval, outcome: ApprovalOutcome): Approval => ({
  ...event,
  beforePath: null,
  beforeTitle: null,
  before: null,
  after: "",
  links: [],
  settled: outcome,
});

/** One person's conversations. No pool, no database, no timers: `now` is the clock. */
export function createChats(now: () => number): PersonChats {
  // In order of use, least recent first.
  const chats = new Map<string, Chat>();

  const push = (c: Chat, event: ChatEvent) => {
    c.entries.push({ seq: c.entries.length + 1, at: now(), event });
    c.bytes += Buffer.byteLength(JSON.stringify(event));
    for (const f of c.followers) f.wake();
  };

  /** The newest approval of the turn with that id and no settled. */
  const waiting = (c: Chat, id: string) => {
    for (let i = c.entries.length - 1; i >= c.turn; i--) {
      const entry = c.entries[i] as Entry;
      const { event } = entry;
      if (event.type === "approval" && event.id === id && !event.settled)
        return { entry, event };
    }
    return undefined;
  };

  const stop = (c: Chat, f: Follower, final?: Entry) => {
    c.followers.delete(f);
    if (f.ended) return;
    f.ended = true;
    f.final = final;
    f.wake();
  };

  const end = (c: Chat, final?: Entry) => {
    for (const f of c.followers) stop(c, f, final);
  };

  const remove = (id: string) => {
    const c = chats.get(id);
    if (c === undefined) return false;
    chats.delete(id);
    end(c);
    return true;
  };

  /** A copy of an approval still waiting, with its time left. */
  const shown = (e: Entry): Entry => {
    const { event } = e;
    if (event.type !== "approval" || event.settled) return e;
    const spent = Math.floor((now() - e.at) / 1000);
    return {
      ...e,
      event: { ...event, seconds: Math.max(0, event.seconds - spent) },
    };
  };

  return {
    get: (id) => chats.get(id),

    open(chat, prompt) {
      let c = chat;
      if (c === undefined) {
        if (chats.size >= MAX_CHATS)
          for (const old of chats.values())
            if (!old.running) {
              remove(old.id);
              break;
            }
        c = {
          id: randomUUID(),
          title: Array.from(prompt).slice(0, 80).join(""),
          startedAt: now(),
          usedAt: now(),
          entries: [],
          bytes: 0,
          running: false,
          turn: 0,
          followers: new Set(),
        };
      }
      chats.delete(c.id);
      chats.set(c.id, c);
      c.usedAt = now();
      c.turn = c.entries.length;
      c.running = true;
      push(c, { type: "prompt", text: prompt });
      return c;
    },

    append(c, event) {
      if (event.type === "settled") {
        const found = waiting(c, event.id);
        if (found) found.entry.event = emptied(found.event, event.outcome);
      } else if (event.type === "extended") {
        const found = waiting(c, event.id);
        if (found) {
          found.entry.event = {
            ...found.event,
            seconds: event.seconds,
            extended: true,
          };
          found.entry.at = now();
        }
      }
      push(c, event);
    },

    finish(c, last) {
      for (let i = c.turn; i < c.entries.length; i++) {
        const entry = c.entries[i] as Entry;
        const { event } = entry;
        if (event.type !== "approval" || event.settled) continue;
        entry.event = emptied(event, "refused");
        push(c, { type: "settled", id: event.id, outcome: "refused" });
      }
      if (last.type === "done") c.session = last.conversation;
      push(c, last);
      c.running = false;
    },

    follow(c, sessionId, after, signal, readable) {
      const f: Follower = { sessionId, ended: false, wake: () => {} };
      // Registered now, not at the first read, so an ending before then reaches
      // it; and gone on abort, so one that is never read does not stay.
      const onAbort = () => {
        c.followers.delete(f);
        f.wake();
      };
      if (!signal.aborted) {
        c.followers.add(f);
        signal.addEventListener("abort", onAbort, { once: true });
      }
      async function* entries() {
        let seq = Math.max(0, after);
        try {
          for (;;) {
            if (f.ended) {
              if (f.final) yield f.final;
              return;
            }
            if (signal.aborted || !readable()) return;
            const next = c.entries[seq];
            if (next !== undefined) {
              seq = next.seq;
              yield shown(next);
              continue;
            }
            if (!c.running) return;
            await new Promise<void>((resolve) => {
              f.wake = resolve;
            });
          }
        } finally {
          signal.removeEventListener("abort", onAbort);
          c.followers.delete(f);
        }
      }
      return { head: c.entries.length, entries: entries() };
    },

    list: () =>
      [...chats.values()]
        .reverse()
        .map(({ id, title, startedAt, usedAt, running }) => ({
          id,
          title,
          startedAt,
          usedAt,
          running,
        })),

    remove,

    endSession(sessionId) {
      for (const c of chats.values())
        for (const f of c.followers) if (f.sessionId === sessionId) stop(c, f);
    },

    endAll() {
      for (const c of chats.values()) end(c);
      chats.clear();
    },

    fail() {
      for (const c of chats.values())
        end(c, {
          seq: c.entries.length + 1,
          at: now(),
          event: { type: "error", code: "SANDBOX" },
        });
      chats.clear();
    },
  };
}

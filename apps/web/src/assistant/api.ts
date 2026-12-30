import { api, post, send } from "../api/client";
import { readEvents } from "./stream";

export type AssistantInfo = {
  available: true;
  personalNotes: boolean;
  told: boolean;
  notice: { host: string; operator: string; version: string } | null;
  idleSeconds: number;
  /** The skills in use that this person can be offered. A personal one is offered only with personal notes on for the turn. */
  skills: { name: string; personal: boolean }[];
  budget: Budget;
};

/** This month's spend and limit, in micro-dollars. `resetsAt` is an ISO instant. */
export type Budget = {
  month: string;
  spent: number;
  limit: number | null;
  resetsAt: string;
};

export type ApprovalOutcome = "allowed" | "refused" | "expired";

export type ApprovalEvent = {
  type: "approval";
  id: string;
  tool: "create_note" | "update_note" | "update_personal_note";
  scope: "org" | "team" | "personal";
  teamId?: string;
  teamName?: string;
  noteId?: string;
  path: string;
  title: string;
  beforePath: string | null;
  beforeTitle: string | null;
  before: string | null;
  after: string;
  links: string[];
  personal: boolean;
  /** The note is in the person's Automation folder. */
  automation: boolean;
  seconds: number;
  settled?: ApprovalOutcome;
  extended?: boolean;
};

/** One entry of a chat's log, as GET /api/assistant/chats/:id/events sends it. */
export type ChatEvent =
  | { type: "prompt"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; ok: boolean }
  | { type: "skill"; name?: string; ok: boolean }
  | ApprovalEvent
  | { type: "settled"; id: string; outcome: ApprovalOutcome }
  | { type: "extended"; id: string; seconds: number }
  | { type: "done"; conversation: string; turns: number }
  | {
      type: "error";
      code:
        | "MODEL"
        | "SANDBOX"
        | "STOPPED"
        | "TIMEOUT"
        | "TURNS"
        | "LIMIT"
        | "KEY"
        | "ACCOUNT";
    };

export type ChatSummary = {
  id: string;
  title: string;
  startedAt: number;
  usedAt: number;
  running: boolean;
};

const ok = async (p: Promise<unknown>) => {
  await p;
};

export const assistantInfo = () => api<AssistantInfo>("/api/assistant");

export const agreeToNotice = (version: string) =>
  ok(post("/api/assistant/notice", { version }));

export const startTurn = (input: {
  prompt: string;
  chat?: string;
  personal?: boolean;
}) => post<{ chat: string }>("/api/assistant/turns", input);

export const listChats = () =>
  api<{ chats: ChatSummary[] }>("/api/assistant/chats");

const chat = (id: string) => `/api/assistant/chats/${encodeURIComponent(id)}`;

/** One event of a followed chat. `ready` marks the end of the backlog; `id` is the last entry's seq. */
export type Followed = { id: number; event: ChatEvent | { type: "ready" } };

/** The chat's entries after `after`, then each new one, until the turn ends or signal aborts. */
export async function* followChat(
  id: string,
  after: number,
  signal: AbortSignal,
): AsyncGenerator<Followed> {
  const res = await send(`${chat(id)}/events?after=${after}`, { signal });
  for await (const s of readEvents(res)) {
    // The server writes each entry's own JSON with its type as the event name; it is trusted as typed.
    yield {
      id: s.id,
      event: s.type === "ready" ? { type: "ready" } : (s.data as ChatEvent),
    };
  }
}

export const endChat = (id: string) => ok(send(chat(id), { method: "DELETE" }));

export const stopRun = () =>
  ok(send("/api/assistant/run", { method: "DELETE" }));

const approval = (id: string) =>
  `/api/assistant/approvals/${encodeURIComponent(id)}`;

export const answerApproval = (id: string, allow: boolean) =>
  ok(post(approval(id), { allow }));

export const moreTime = (id: string) =>
  ok(send(`${approval(id)}/more`, { method: "POST" }));

export const endSession = () =>
  ok(send("/api/assistant/session", { method: "DELETE" }));

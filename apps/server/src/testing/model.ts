import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** In every error body the fake sends. No log line and no event may hold it. */
export const UPSTREAM_CANARY = "upstream-canary-5f1c";

/** Tokens a scripted answer reports. Absent cache counts report 0. */
export type FakeUsage = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
};

export type FakeTurn =
  // delayMs waits before anything is sent, gapMs after message_start and before the rest.
  // `after` is waited for before anything is sent, so a test can act first however slow the machine is.
  // `say` is a text block of its own ahead of the turn's.
  | {
      tool: string;
      input: Record<string, unknown>;
      say?: string;
      after?: Promise<unknown>;
      gapMs?: number;
      usage?: FakeUsage;
    }
  | {
      text: string;
      say?: string;
      after?: Promise<unknown>;
      delayMs?: number;
      gapMs?: number;
      usage?: FakeUsage;
    }
  // `error` in place of the canary. With `retry`, nothing tells claude not to ask again.
  | {
      status: 400 | 401 | 402 | 403 | 429 | 500;
      error?: { message: string; details?: { error_code: string } };
      retry?: true;
    }
  | { hang: true; usage?: FakeUsage }; // sends message_start, then nothing

export type FakeModel = {
  url: string;
  /** One entry per main call, oldest first. Side calls are not listed. */
  requests: {
    body: { model: string; messages: unknown[]; tools: { name: string }[] };
    headers: Record<string, string>;
  }[];
  /** The raw body of every request received, side calls and refused ones included, oldest first. */
  seen: string[];
  /** Replaces the turns in place and empties `requests`, so the next main call gets the first of `turns`. */
  script(turns: FakeTurn[]): void;
  /** Answers begun and not ended whose connection is still open. */
  open(): number;
  close(): Promise<void>;
};

type Body = FakeModel["requests"][number]["body"];

let ids = 0;

const event = (res: ServerResponse, type: string, data: object) =>
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);

// A main call with no usage scripted reports 1 and 1.
const ONE: FakeUsage = { input: 1, output: 1 };
// A side call reports none, so a test's sums are the scripted ones.
const NONE: FakeUsage = { input: 0, output: 0 };

const messageStart = (res: ServerResponse, usage: FakeUsage) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  event(res, "message_start", {
    message: {
      id: `msg_${++ids}`,
      type: "message",
      role: "assistant",
      model: "fake",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: usage.input,
        cache_creation_input_tokens: usage.cacheWrite ?? 0,
        cache_read_input_tokens: usage.cacheRead ?? 0,
        output_tokens: usage === NONE ? 0 : 1,
      },
    },
  });
};

/** The turn's content block, after its `say`, streamed as a whole message. */
const answer = async (
  res: ServerResponse,
  turn:
    | { text: string; say?: string; gapMs?: number }
    | {
        tool: string;
        input: Record<string, unknown>;
        say?: string;
        gapMs?: number;
      },
  usage: FakeUsage,
) => {
  messageStart(res, usage);
  if ("gapMs" in turn && turn.gapMs) {
    await new Promise((r) => setTimeout(r, turn.gapMs));
  }
  const said = (text: string) => [
    { type: "text", text: "" },
    { type: "text_delta", text },
  ];
  const blocks = [
    ...(turn.say === undefined ? [] : [said(turn.say)]),
    "text" in turn
      ? said(turn.text)
      : [
          {
            type: "tool_use",
            id: `toolu_${++ids}`,
            name: turn.tool,
            input: {},
          },
          {
            type: "input_json_delta",
            partial_json: JSON.stringify(turn.input),
          },
        ],
  ];
  for (const [index, [content_block, delta]] of blocks.entries()) {
    event(res, "content_block_start", { index, content_block });
    event(res, "content_block_delta", { index, delta });
    event(res, "content_block_stop", { index });
  }
  event(res, "message_delta", {
    delta: {
      stop_reason: "text" in turn ? "end_turn" : "tool_use",
      stop_sequence: null,
    },
    usage: { output_tokens: usage.output },
  });
  event(res, "message_stop", {});
  res.end();
};

const fail = (
  res: ServerResponse,
  {
    status,
    error = { message: UPSTREAM_CANARY },
    retry,
  }: Extract<FakeTurn, { status: number }>,
) =>
  res
    .writeHead(status, {
      "content-type": "application/json",
      // Without it claude retries a 429 or a 500 with backoff for minutes.
      ...(!retry && { "x-should-retry": "false" }),
    })
    .end(JSON.stringify({ error }));

/**
 * Answers each main call with the next of `turns`, streamed. A main call is a
 * POST /v1/messages whose body offers at least one tool. Any other POST
 * /v1/messages is Claude Code's own side call: it gets the text "ok" and uses
 * up no turn. A main call past the end of `turns` answers 500. An error's body
 * is {"error":{"message":UPSTREAM_CANARY}} unless the turn gives another.
 */
export async function startFakeModel(
  turns: FakeTurn[],
  host = "127.0.0.1",
): Promise<FakeModel> {
  const requests: FakeModel["requests"] = [];
  const seen: string[] = [];
  const open = new Set<ServerResponse>();
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen.push(raw);
    const path = new URL(req.url ?? "/", "http://fake").pathname;
    if (req.method !== "POST" || path !== "/v1/messages") {
      res.writeHead(404).end();
      return;
    }
    let body: Body;
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!body.tools?.length) {
      await answer(res, { text: "ok" }, NONE);
      return;
    }
    requests.push({ body, headers: req.headers as Record<string, string> });
    const turn = turns[requests.length - 1];
    if (!turn || "status" in turn) {
      fail(res, turn ?? { status: 500 });
      return;
    }
    if ("after" in turn) await turn.after;
    if ("text" in turn && turn.delayMs) {
      await new Promise((r) => setTimeout(r, turn.delayMs));
    }
    // Counted from here, so a delayed answer is not open until it begins.
    open.add(res);
    res.once("close", () => open.delete(res));
    if ("hang" in turn) messageStart(res, turn.usage ?? ONE);
    else await answer(res, turn, turn.usage ?? ONE);
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return {
    url: `http://${host}:${(server.address() as AddressInfo).port}`,
    requests,
    seen,
    script(next) {
      turns.splice(0, turns.length, ...next);
      requests.length = 0;
    },
    open: () => open.size,
    close: () =>
      new Promise((resolve) => {
        // A hung answer holds its connection open, and close() waits for it.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

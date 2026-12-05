import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** In every error body the fake sends. No log line and no event may hold it. */
export const UPSTREAM_CANARY = "upstream-canary-5f1c";

export type FakeTurn =
  | { tool: string; input: Record<string, unknown> }
  | { text: string; delayMs?: number } // waits delayMs before it sends anything
  | { status: 401 | 429 | 500 }
  | { hang: true }; // sends message_start, then nothing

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
  close(): Promise<void>;
};

type Body = FakeModel["requests"][number]["body"];

let ids = 0;

const event = (res: ServerResponse, type: string, data: object) =>
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);

const messageStart = (res: ServerResponse) => {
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
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
};

/** One content block, streamed as a whole message. */
const answer = (
  res: ServerResponse,
  turn: { text: string } | { tool: string; input: Record<string, unknown> },
) => {
  messageStart(res);
  const [block, delta] =
    "text" in turn
      ? [
          { type: "text", text: "" },
          { type: "text_delta", text: turn.text },
        ]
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
        ];
  event(res, "content_block_start", { index: 0, content_block: block });
  event(res, "content_block_delta", { index: 0, delta });
  event(res, "content_block_stop", { index: 0 });
  event(res, "message_delta", {
    delta: {
      stop_reason: "text" in turn ? "end_turn" : "tool_use",
      stop_sequence: null,
    },
    usage: { output_tokens: 1 },
  });
  event(res, "message_stop", {});
  res.end();
};

const fail = (res: ServerResponse, status: number) =>
  res
    // Without it claude retries a 429 or a 500 with backoff for minutes.
    .writeHead(status, {
      "content-type": "application/json",
      "x-should-retry": "false",
    })
    .end(JSON.stringify({ error: { message: UPSTREAM_CANARY } }));

/**
 * Answers each main call with the next of `turns`, streamed. A main call is a
 * POST /v1/messages whose body offers at least one tool. Any other POST
 * /v1/messages is Claude Code's own side call: it gets the text "ok" and uses
 * up no turn. A main call past the end of `turns` answers 500. An error's body
 * is {"error":{"message":UPSTREAM_CANARY}}.
 */
export async function startFakeModel(turns: FakeTurn[]): Promise<FakeModel> {
  const requests: FakeModel["requests"] = [];
  const seen: string[] = [];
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
      answer(res, { text: "ok" });
      return;
    }
    requests.push({ body, headers: req.headers as Record<string, string> });
    const turn = turns[requests.length - 1];
    if (!turn) fail(res, 500);
    else if ("status" in turn) fail(res, turn.status);
    else if ("hang" in turn) messageStart(res);
    else if ("text" in turn && turn.delayMs) {
      await new Promise((r) => setTimeout(r, turn.delayMs));
      answer(res, turn);
    } else answer(res, turn);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    seen,
    script(next) {
      turns.splice(0, turns.length, ...next);
      requests.length = 0;
    },
    close: () =>
      new Promise((resolve) => {
        // A hung answer holds its connection open, and close() waits for it.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

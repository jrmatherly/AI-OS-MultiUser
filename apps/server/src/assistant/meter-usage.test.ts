import { describe, expect, it } from "vitest";
import { CHARS_PER_TOKEN, type Reading, usageReader } from "./meter-usage.js";

const SSE = "text/event-stream";
const MiB = 1024 * 1024;

const frame = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

const read = (contentType: string | undefined, chunks: (string | Buffer)[]) => {
  const r = usageReader(contentType);
  for (const c of chunks) r.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return r.read();
};

const start = (usage: object, model = "claude-opus-5-5") =>
  frame("message_start", {
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  });
const delta = (usage: object) =>
  frame("message_delta", {
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage,
  });
const block = (delta: object) =>
  frame("content_block_delta", { index: 0, delta });

const RECORDED = [
  start({
    input_tokens: 2679,
    cache_read_input_tokens: 300,
    cache_creation_input_tokens: 1000,
    cache_creation: {
      ephemeral_5m_input_tokens: 600,
      ephemeral_1h_input_tokens: 400,
    },
    output_tokens: 1,
    speed: "fast",
    inference_geo: "us",
  }),
  frame("content_block_start", {
    index: 0,
    content_block: { type: "text", text: "" },
  }),
  block({ type: "text_delta", text: "Héllo, " }),
  block({ type: "text_delta", text: "wörld ✓" }),
  frame("content_block_stop", { index: 0 }),
  delta({ input_tokens: 10682, output_tokens: 42 }),
  frame("message_stop", {}),
].join("");

const RECORDED_READING: Reading = {
  served: {
    model: "claude-opus-5-5",
    tokens: {
      input: 10682,
      output: 42,
      cacheRead: 300,
      cacheWrite5m: 600,
      cacheWrite1h: 400,
    },
    fast: true,
    usInference: true,
    webSearches: 0,
  },
  started: true,
  final: true,
};

describe("usageReader", () => {
  it("a stream's counts are the same whatever the chunking", () => {
    const bytes = Buffer.from(RECORDED);
    expect(read(SSE, [bytes])).toEqual(RECORDED_READING);
    const single = [...bytes].map((b) => Buffer.from([b]));
    expect(read(SSE, single)).toEqual(RECORDED_READING);
    for (let at = 1; at < bytes.length; at++) {
      expect(read(SSE, [bytes.subarray(0, at), bytes.subarray(at)])).toEqual(
        RECORDED_READING,
      );
    }
    expect(read("text/event-stream; charset=utf-8", [bytes])).toEqual(
      RECORDED_READING,
    );
  });

  it("input and cache counts come from message_start unless message_delta restates them, and output from the last message_delta", () => {
    const r = read(SSE, [
      start({
        input_tokens: 2679,
        cache_read_input_tokens: 50,
        output_tokens: 1,
      }),
      delta({ input_tokens: 3000, output_tokens: 5 }),
      delta({ input_tokens: 10682, output_tokens: 10682 }),
    ]);
    expect(r.served.tokens).toEqual({
      input: 10682,
      output: 10682,
      cacheRead: 50,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
    });
    expect(r.final).toBe(true);
  });

  it("the cache-write split, the speed and the place come from message_start", () => {
    const restated = read(SSE, [
      start({
        input_tokens: 1,
        cache_creation_input_tokens: 1000,
        cache_creation: { ephemeral_1h_input_tokens: 400 },
        output_tokens: 1,
        speed: "fast",
        inference_geo: "us",
      }),
      delta({
        output_tokens: 3,
        cache_creation_input_tokens: 1500,
        speed: "standard",
        inference_geo: "global",
      }),
    ]);
    expect(restated.served.tokens.cacheWrite1h).toBe(400);
    expect(restated.served.tokens.cacheWrite5m).toBe(1100);
    expect(restated.served.fast).toBe(true);
    expect(restated.served.usInference).toBe(true);

    const below = read(SSE, [
      start({
        input_tokens: 1,
        cache_creation_input_tokens: 400,
        cache_creation: { ephemeral_1h_input_tokens: 400 },
        output_tokens: 1,
        speed: "standard",
        inference_geo: "global",
      }),
      delta({ output_tokens: 3, cache_creation_input_tokens: 100 }),
    ]);
    expect(below.served.tokens.cacheWrite1h).toBe(400);
    expect(below.served.tokens.cacheWrite5m).toBe(0);
    expect(below.served.fast).toBe(false);
    expect(below.served.usInference).toBe(false);
  });

  it("a stream with no message_delta is an estimate from the text it carried", () => {
    const hundred = "x".repeat(100);
    const carried = [
      start({ input_tokens: 7, output_tokens: 1 }),
      block({ type: "text_delta", text: hundred }),
      block({ type: "thinking_delta", thinking: hundred }),
      block({ type: "input_json_delta", partial_json: hundred }),
      block({ type: "signature_delta", signature: hundred }),
    ];
    const r = read(SSE, carried);
    expect(CHARS_PER_TOKEN).toBe(3);
    expect(r.served.tokens.output).toBe(100);
    expect(r.served.tokens.input).toBe(7);
    expect(r.started).toBe(true);
    expect(r.final).toBe(false);

    const oneMore = read(SSE, [
      ...carried,
      block({ type: "text_delta", text: "y" }),
    ]);
    expect(oneMore.served.tokens.output).toBe(101);

    const placeholder = read(SSE, [
      start({ input_tokens: 7, output_tokens: 150 }),
      ...carried.slice(1),
    ]);
    expect(placeholder.served.tokens.output).toBe(150);
  });

  it("a stream that ends before message_start reads as not started", () => {
    const r = read(SSE, [
      frame("ping", {}),
      start({ input_tokens: 9, output_tokens: 1 }).slice(0, -2),
    ]);
    expect(r).toEqual({
      served: {
        model: null,
        tokens: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
        },
        fast: false,
        usInference: false,
        webSearches: 0,
      },
      started: false,
      final: false,
    });
  });

  it("a JSON answer with no readable usage reads as not started", () => {
    for (const body of [
      { model: "claude-opus-5-5", content: [] },
      { model: "claude-opus-5-5", usage: { input_tokens: 9 } },
      {
        model: "claude-opus-5-5",
        usage: { input_tokens: 9, output_tokens: 1.5 },
      },
      {
        model: "claude-opus-5-5",
        usage: { input_tokens: 9, output_tokens: "4" },
      },
    ]) {
      const r = read("application/json", [JSON.stringify(body)]);
      expect(r.started).toBe(false);
      expect(r.final).toBe(false);
      expect(r.served.model).toBeNull();
    }
  });

  it("a JSON answer is read whole", () => {
    const body = JSON.stringify({
      id: "msg_1",
      type: "message",
      model: "claude-sonnet-5",
      content: [{ type: "text", text: "hi" }],
      usage: {
        input_tokens: 12,
        output_tokens: 34,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 9,
        cache_creation: { ephemeral_1h_input_tokens: 4 },
        server_tool_use: { web_search_requests: 2 },
        speed: "fast",
        inference_geo: "us",
      },
    });
    const want: Reading = {
      served: {
        model: "claude-sonnet-5",
        tokens: {
          input: 12,
          output: 34,
          cacheRead: 5,
          cacheWrite5m: 5,
          cacheWrite1h: 4,
        },
        fast: true,
        usInference: true,
        webSearches: 2,
      },
      started: true,
      final: true,
    };
    const thirds = [body.slice(0, 20), body.slice(20, 90), body.slice(90)];
    expect(read("application/json", thirds)).toEqual(want);
    expect(read(undefined, [body])).toEqual(want);
  });

  it("a body that is not JSON, and one over 8 MiB, read as not started", () => {
    const notJson = read("application/json", ["<html>busy</html>"]);
    expect(notJson.started).toBe(false);
    expect(notJson.final).toBe(false);
    expect(notJson.served.model).toBeNull();

    const usage = { input_tokens: 5, output_tokens: 5 };
    const big = `{"model":"claude-opus-5-5","usage":${JSON.stringify(usage)},"pad":"${"x".repeat(8 * MiB)}"}`;
    const chunks: string[] = [];
    for (let i = 0; i < big.length; i += 64 * 1024) {
      chunks.push(big.slice(i, i + 64 * 1024));
    }
    const over = read("application/json", chunks);
    expect(over.started).toBe(false);
    expect(over.served.tokens.input).toBe(0);
  });

  it("a frame that is not JSON, a ping and an unknown event count nothing and break nothing", () => {
    const r = read(SSE, [
      "event: message_start\ndata: {not json\n\n",
      "event: message_start\ndata: null\n\n",
      "event: message_delta\ndata: [1,2]\n\n",
      frame("ping", {}),
      frame("surprise", { usage: { output_tokens: 999 } }),
      ": a comment\n\n",
      RECORDED,
      delta({ output_tokens: "12", input_tokens: 1.5 }),
      delta({ output_tokens: -4 }),
    ]);
    expect(r).toEqual(RECORDED_READING);

    const fractions = read(SSE, [
      start({
        input_tokens: 2.5,
        cache_read_input_tokens: -1,
        output_tokens: 1,
      }),
      delta({ output_tokens: 3, input_tokens: 1e300 }),
    ]);
    expect(fractions.served.tokens.input).toBe(0);
    expect(fractions.served.tokens.cacheRead).toBe(0);
    expect(fractions.served.tokens.output).toBe(3);
  });

  it("CRLF line ends are read as LF", () => {
    const bytes = Buffer.from(RECORDED.replaceAll("\n", "\r\n"));
    expect(read(SSE, [bytes])).toEqual(RECORDED_READING);
    for (let at = 1; at < bytes.length; at++) {
      expect(read(SSE, [bytes.subarray(0, at), bytes.subarray(at)])).toEqual(
        RECORDED_READING,
      );
    }
  });

  it("web searches are counted", () => {
    const r = read(SSE, [
      start({ input_tokens: 1, output_tokens: 1 }),
      delta({ output_tokens: 2, server_tool_use: { web_search_requests: 3 } }),
    ]);
    expect(r.served.webSearches).toBe(3);
  });

  it("a frame over 8 MiB is dropped and the rest is still read", () => {
    const giant = `event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":999999},"pad":"${"x".repeat(8 * MiB)}"}\n\n`;
    const inPieces = (s: string) => {
      const out: string[] = [];
      for (let i = 0; i < s.length; i += 64 * 1024) {
        out.push(s.slice(i, i + 64 * 1024));
      }
      return out;
    };
    const open = start({ input_tokens: 4, output_tokens: 1 });

    const dropped = read(SSE, [open, ...inPieces(giant)]);
    expect(dropped.final).toBe(false);
    expect(dropped.served.tokens.output).toBeGreaterThanOrEqual(
      Math.ceil((8 * MiB) / CHARS_PER_TOKEN),
    );

    const after = read(SSE, [
      open,
      ...inPieces(giant.replaceAll("\n", "\r\n")),
      delta({ output_tokens: 7 }),
    ]);
    expect(after.final).toBe(true);
    expect(after.served.tokens.output).toBe(7);
    expect(after.served.tokens.input).toBe(4);
  });
});

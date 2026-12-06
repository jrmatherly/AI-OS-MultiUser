import { StringDecoder } from "node:string_decoder";
import type { Served } from "@aios/core";

export const CHARS_PER_TOKEN = 3;
const MAX = 8 * 1024 * 1024;

export type Reading = {
  served: Served;
  /** `message_start`, or a whole JSON body, was read. */
  started: boolean;
  /** `message_delta`, or a whole JSON body, was read, so the counts are the model's own. */
  final: boolean;
};

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Obj)
    : undefined;

// The budget store prices with BigInt, which throws on a fraction.
const count = (v: unknown): number | undefined =>
  Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined;

const TEXT: Record<string, string> = {
  text_delta: "text",
  thinking_delta: "thinking",
  input_json_delta: "partial_json",
};

/** Fed the bytes of one response in any chunking. Never throws: bytes it cannot read count nothing. */
export function usageReader(contentType: string | undefined): {
  push(chunk: Buffer): void;
  read(): Reading;
} {
  const s = {
    started: false,
    final: false,
    model: null as string | null,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    fast: false,
    usInference: false,
    webSearches: 0,
    placeholder: 0,
    output: 0,
    chars: 0,
  };

  const start = (m: Obj | undefined) => {
    if (m === undefined) return;
    const u = obj(m.usage) ?? {};
    s.started = true;
    s.model = typeof m.model === "string" ? m.model : null;
    s.input = count(u.input_tokens) ?? 0;
    s.cacheRead = count(u.cache_read_input_tokens) ?? 0;
    s.cacheWrite = count(u.cache_creation_input_tokens) ?? 0;
    s.cacheWrite1h =
      count(obj(u.cache_creation)?.ephemeral_1h_input_tokens) ?? 0;
    s.fast = u.speed === "fast";
    s.usInference = u.inference_geo === "us";
    s.placeholder = count(u.output_tokens) ?? 0;
  };

  // Each call overwrites what it restates, so the last message_delta wins.
  const delta = (u: Obj | undefined) => {
    const output = count(u?.output_tokens);
    if (u === undefined || output === undefined) return;
    s.final = true;
    s.output = output;
    s.input = count(u.input_tokens) ?? s.input;
    s.cacheRead = count(u.cache_read_input_tokens) ?? s.cacheRead;
    s.cacheWrite = count(u.cache_creation_input_tokens) ?? s.cacheWrite;
    s.webSearches =
      count(obj(u.server_tool_use)?.web_search_requests) ?? s.webSearches;
  };

  const dispatch = (event: string, data: string | null) => {
    if (
      data === null ||
      (event !== "message_start" &&
        event !== "message_delta" &&
        event !== "content_block_delta")
    ) {
      return;
    }
    let o: Obj | undefined;
    try {
      o = obj(JSON.parse(data));
    } catch {
      return;
    }
    if (o === undefined) return;
    if (event === "message_start") start(obj(o.message));
    else if (event === "message_delta") delta(obj(o.usage));
    else {
      const d = obj(o.delta);
      const field = TEXT[String(d?.type)];
      const text = field === undefined ? undefined : d?.[field];
      if (typeof text === "string") s.chars += text.length;
    }
  };

  const read = (): Reading => ({
    served: {
      model: s.model,
      tokens: {
        input: s.input,
        output: s.final
          ? s.output
          : Math.max(s.placeholder, Math.ceil(s.chars / CHARS_PER_TOKEN)),
        cacheRead: s.cacheRead,
        cacheWrite5m: Math.max(0, s.cacheWrite - s.cacheWrite1h),
        cacheWrite1h: s.cacheWrite1h,
      },
      fast: s.fast,
      usInference: s.usInference,
      webSearches: s.webSearches,
    },
    started: s.started,
    final: s.final,
  });

  if (
    contentType?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream"
  ) {
    let chunks: Buffer[] = [];
    let bytes = 0;
    let parsed = false;
    return {
      push(chunk) {
        bytes += chunk.length;
        if (bytes > MAX) chunks = [];
        else chunks.push(chunk);
      },
      read() {
        if (!parsed && bytes <= MAX) {
          parsed = true;
          try {
            const o = obj(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            const u = obj(o?.usage);
            // With no output count it is not the model's answer: the meter charges it by size.
            if (count(u?.output_tokens) !== undefined) {
              start(o);
              delta(u);
            }
          } catch {}
          chunks = [];
        }
        return read();
      },
    };
  }

  const decoder = new StringDecoder("utf8");
  // The frame being read: its fields, its length so far, and whether it passed MAX.
  let event = "";
  let data: string | null = null;
  let size = 0;
  let dropping = false;
  // The line not yet ended. While dropping it keeps only its last character, for a split "\r\n".
  let partial = "";
  let partialLen = 0;

  const drop = () => {
    dropping = true;
    event = "";
    data = null;
  };

  const line = (piece: string) => {
    let text = partial + piece;
    let len = partialLen + piece.length;
    partial = "";
    partialLen = 0;
    if (text.endsWith("\r")) {
      text = text.slice(0, -1);
      len--;
    }
    if (len === 0) {
      if (dropping) s.chars += size;
      else dispatch(event, data);
      event = "";
      data = null;
      size = 0;
      dropping = false;
      return;
    }
    size += len + 1;
    if (!dropping && size > MAX) drop();
    if (dropping || text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const name = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (name === "event") event = value;
    else if (name === "data")
      data = data === null ? value : `${data}\n${value}`;
  };

  return {
    push(chunk) {
      const text = decoder.write(chunk);
      let from = 0;
      for (
        let nl = text.indexOf("\n");
        nl !== -1;
        nl = text.indexOf("\n", from)
      ) {
        line(text.slice(from, nl));
        from = nl + 1;
      }
      const rest = text.slice(from);
      partial += rest;
      partialLen += rest.length;
      if (!dropping && size + partialLen > MAX) drop();
      if (dropping) partial = partial.slice(-1);
    },
    read,
  };
}

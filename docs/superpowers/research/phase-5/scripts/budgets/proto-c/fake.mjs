// Throwaway: a fake Anthropic Messages endpoint with known usage, streamed slowly so incremental delivery shows.
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
const PORT = Number(process.argv[2]);
const LOG = new URL("./fake.log", import.meta.url).pathname;
const GAP = Number(process.env.GAP_MS ?? 300);
const log = (o) => appendFileSync(LOG, JSON.stringify({ t: Date.now() / 1000, ...o }) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ids = 0;
createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const h = req.headers;
  log({ ev: "req", method: req.method, url: req.url, turn: h["x-aios-turn"], key: h["x-api-key"], ae: h["accept-encoding"], len: raw.length });
  if (req.url.startsWith("/fast")) return res.end(JSON.stringify({ ok: true }));
  if (req.url.startsWith("/sse")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (let i = 0; i < 5; i++) { res.write(`event: tick\ndata: {"i":${i}}\n\n`); log({ ev: "wrote", i }); await sleep(GAP); }
    return res.end();
  }
  const body = JSON.parse(raw || "{}");
  const usage = { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const id = `msg_${++ids}`;
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ id, type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", stop_sequence: null, usage: { ...usage, output_tokens: 50 } }));
  }
  const ev = (type, data) => { res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`); log({ ev: "wrote", id, type }); };
  res.writeHead(200, { "content-type": "text/event-stream" });
  ev("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  for (const w of ["one ", "two ", "three ", "four"]) { await sleep(GAP); ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: w } }); }
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 50 } });
  ev("message_stop", {});
  res.end();
}).listen(PORT, "127.0.0.1", () => log({ ev: "listening", port: PORT }));

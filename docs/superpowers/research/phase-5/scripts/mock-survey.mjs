// usage: node sdk.mjs <aimock|mls|lms|hand>  — one scripted MCP tool turn through the Agent SDK
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const TOOL = "mcp__notes__read_note";
const FINAL = "FINAL: the note says MARKER-7421";
const rawHasResult = (body) => {
  const last = body?.messages?.at(-1);
  return Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
};
const rawHasTool = (body) => (body?.tools ?? []).length > 0; // the MCP tool is deferred behind ToolSearch, so it is not listed by name

const fakes = {
  async aimock() {
    const { LLMock } = await import("@copilotkit/aimock");
    const m = new LLMock({ port: 0 });
    m.addFixture({ match: { predicate: (r) => rawHasResult(r) || (r.messages ?? []).some((x) => x.role === "tool") }, response: { content: FINAL } });
    m.addFixture({ match: { predicate: (r) => (r.tools ?? []).length > 0 }, response: { toolCalls: [{ name: TOOL, arguments: JSON.stringify({ id: "n1" }) }] } });
    m.addFixture({ match: { predicate: () => true }, response: { content: "side call" } });
    await m.start();
    return { url: m.url, stop: () => m.stop(), journal: () => m.getRequests().map((r) => `${r.path} stream=${r.body?.stream} status=${r.response?.status}`) };
  },
  async mls() {
    const { startMockLLM } = await import("mock-llm-server");
    const m = await startMockLLM({ fallback: "side call" });
    m.on((req) => req.messages.at(-1)?.role === "tool", FINAL);
    m.on((req) => req.tools.length > 0, { toolCalls: [{ name: TOOL, arguments: { id: "n1" } }] });
    return { url: m.anthropicBaseURL, stop: () => m.close(), journal: () => m.requests.map((r) => `${r.path ?? r.url ?? "?"} tools=${r.tools?.length} lastRole=${r.messages.at(-1)?.role}`) };
  },
  async lms() {
    const { createMock } = await import("llm-mock-server");
    const s = await createMock();
    s.when((req) => rawHasResult(req.raw)).reply(FINAL);
    s.when((req) => rawHasTool(req.raw)).reply({ tools: [{ name: TOOL, args: { id: "n1" } }] });
    s.fallback("side call");
    return { url: s.url, stop: () => s.stop(), journal: () => [...s.history].map((e) => `${e.request.path} rule=${e.rule}`) };
  },
  async hand() {
    const seen = [];
    const sse = (res, blocks, stop) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      blocks.forEach((b, index) => {
        if (b.type === "text") { ev("content_block_start", { index, content_block: { type: "text", text: "" } }); ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } }); }
        else { ev("content_block_start", { index, content_block: { type: "tool_use", id: "toolu_1", name: b.name, input: {} } }); ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } }); }
        ev("content_block_stop", { index });
      });
      ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
      ev("message_stop", {}); res.end();
    };
    const srv = http.createServer(async (req, res) => {
      let body = ""; for await (const c of req) body += c;
      if (req.method !== "POST" || !req.url.startsWith("/v1/messages?")) { res.writeHead(404).end(); return; }
      const j = JSON.parse(body); seen.push(`${req.url} tools=${j.tools?.length}` + (process.env.DBG ? " " + (j.tools ?? []).map((t) => t.name + (t.defer_loading ? "(deferred)" : "")).join(",") + " betas=" + req.headers["anthropic-beta"] : ""));
      if (rawHasResult(j)) sse(res, [{ type: "text", text: FINAL }], "end_turn");
      else if (rawHasTool(j)) sse(res, [{ type: "tool_use", name: TOOL, input: { id: "n1" } }], "tool_use");
      else sse(res, [{ type: "text", text: "side call" }], "end_turn");
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}`, stop: () => srv.close(), journal: () => seen };
  },
};

const name = process.argv[2];
const t0 = Date.now();
const fake = await fakes[name]();
const startMs = Date.now() - t0;
// logging pass-through so paths are recorded the same way for every fake
const paths = [];
const up = new URL(fake.url);
const proxy = http.createServer((req, res) => {
  const r = http.request({ host: up.hostname, port: up.port, path: req.url, method: req.method, headers: req.headers }, (u) => {
    paths.push(`${req.method} ${req.url} -> ${u.statusCode}`); res.writeHead(u.statusCode, u.headers); u.pipe(res);
  });
  r.on("error", (e) => { paths.push(`${req.method} ${req.url} -> ERR ${e.code}`); res.writeHead(502).end(); });
  req.pipe(r);
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

let handlerRan = 0;
const notes = createSdkMcpServer({ name: "notes", version: "1.0.0", tools: [
  tool("read_note", "Read a note by id", { id: z.string() }, async ({ id }) => { handlerRan++; return { content: [{ type: "text", text: `note ${id}: MARKER-7421` }] }; }),
] });
const home = mkdtempSync(join(tmpdir(), "sdkhome-"));
const env = { HOME: home, ANTHROPIC_API_KEY: "dummy", ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.address().port}` };
if (process.env.WITH_PATH) env.PATH = process.env.PATH;
let result, err; const types = [];
const timer = setTimeout(() => { console.log("TIMEOUT"); finish(); }, 90000);
async function finish() {
  clearTimeout(timer);
  console.log(JSON.stringify({ fake: name, startMs, totalMs: Date.now() - t0, handlerRan, result, err, types: types.join(","), paths, journal: fake.journal() }, null, 1));
  proxy.close(); await fake.stop(); process.exit(0);
}
try {
  for await (const m of query({ prompt: "read note n1", options: { env, cwd: home, settingSources: [], mcpServers: { notes }, allowedTools: [TOOL], maxTurns: 4 } })) {
    types.push(m.type + (m.subtype ? ":" + m.subtype : ""));
    if (m.type === "result") result = m.result ?? m.subtype;
  }
} catch (e) { err = String(e).slice(0, 400); }
await finish();

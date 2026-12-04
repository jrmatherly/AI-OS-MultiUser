// The hand-written Messages API fake from ../mock-survey.mjs (its `hand` branch), as a module.
// startFake(decide) records every POST /v1/messages body in order. decide(body) returns
// { blocks, stop }, where a block is { type: "text", text } or { type: "tool_use", name, input }.
import http from "node:http";

export const hasToolResult = (body) => {
  const last = body?.messages?.at(-1);
  return Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
};

export async function startFake(decide) {
  const bodies = [];
  let ids = 0;
  const sse = (res, blocks, stop) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    ev("message_start", { message: { id: `msg_${++ids}`, type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    blocks.forEach((b, index) => {
      if (b.type === "text") {
        ev("content_block_start", { index, content_block: { type: "text", text: "" } });
        ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
      } else {
        ev("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++ids}`, name: b.name, input: {} } });
        ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      }
      ev("content_block_stop", { index });
    });
    ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
    ev("message_stop", {});
    res.end();
  };
  const srv = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) { res.writeHead(404).end(); return; }
    if (req.url.startsWith("/v1/messages/count_tokens")) { res.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}'); return; }
    const body = JSON.parse(raw);
    bodies.push({ url: req.url, body });
    const { blocks, stop } = decide(body);
    sse(res, blocks, stop);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, bodies, stop: () => srv.close() };
}

// The main call offers tools, the side call offers none (Step 1 checks this holds).
export const isMain = (body) => (body.tools ?? []).length > 0;
export const toolNames = (body) => (body.tools ?? []).map((t) => t.name + (t.defer_loading ? "(deferred)" : ""));

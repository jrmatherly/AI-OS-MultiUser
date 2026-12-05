// Which hosts does the bundled claude ask for, with and without CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC?
// Every request but the fake model's goes to a local proxy that logs the target and refuses it, so nothing leaves this machine.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = "/Users/jason/dev/AI-OS-MutliUser";
const HERE = import.meta.dirname;
const imp = (p) => import(pathToFileURL(join(REPO, p)).href);
const { query } = await imp("apps/server/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
const { claudeBinary } = await imp("apps/server/dist/testing/assistant.js");

// A fake model that also records the path of everything it is asked.
const paths = [];
const model = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  paths.push(`${req.method} ${req.url}`);
  if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  ev("message_stop", {});
  res.end();
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelUrl = `http://127.0.0.1:${model.address().port}`;

const asked = [];
const proxy = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  res.writeHead(502).end();
});
proxy.on("connect", (req, socket) => {
  asked.push(`CONNECT ${req.url}`);
  socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;

async function run(label, extraEnv, waitMs) {
  asked.length = 0;
  paths.length = 0;
  const root = join(HERE, "run", `home-${label}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "home"), { recursive: true });
  mkdirSync(join(root, "work"), { recursive: true });
  let child;
  for await (const m of query({
    prompt: "hello",
    options: {
      pathToClaudeCodeExecutable: "claude",
      spawnClaudeCodeProcess: (o) => {
        child = spawn(claudeBinary(), o.args, {
          cwd: join(root, "work"),
          env: {
            HOME: join(root, "home"), PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp",
            ANTHROPIC_BASE_URL: modelUrl, ANTHROPIC_API_KEY: "test-key", CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
            HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, https_proxy: proxyUrl, http_proxy: proxyUrl, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
            ...extraEnv,
          },
          signal: o.signal,
          killSignal: "SIGKILL",
        });
        return child;
      },
      env: {}, cwd: "/sandbox", model: "claude-test", settingSources: [], tools: [], maxTurns: 2,
    },
  })) {
    if (m.type === "result") console.log(label, "result:", m.subtype, m.is_error);
  }
  // Telemetry is batched: give it time after the turn.
  await new Promise((r) => setTimeout(r, waitMs));
  const count = (list) => Object.entries(list.reduce((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {}));
  console.log(label, "through the proxy:", JSON.stringify(count(asked)));
  console.log(label, "at the model:", JSON.stringify(count(paths)));
}

await run("with", { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, 8000);
await run("without", {}, 8000);
model.close();
proxy.close();
process.exit(0);

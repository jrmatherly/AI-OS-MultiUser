// Step 1: one turn through the Agent SDK against the fake, with tools: [] and one MCP tool.
// usage: node step1-two-calls.mjs [out.json]   (writes every recorded request body to out.json)
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { startFake, hasToolResult, isMain, toolNames } from "./step1-fake.mjs";

export const TOOL = "mcp__notes__read_note";
export const FINAL = "FINAL: the note says MARKER-7421";

// Main call: first ask for the tool, then answer once its result is in. Side call: plain text.
export const notesScript = (body) =>
  !isMain(body) ? { blocks: [{ type: "text", text: "side call" }], stop: "end_turn" }
  : hasToolResult(body) ? { blocks: [{ type: "text", text: FINAL }], stop: "end_turn" }
  : { blocks: [{ type: "tool_use", name: TOOL, input: { id: "n1" } }], stop: "tool_use" };

export function notesServer(onCall) {
  return createSdkMcpServer({ name: "notes", version: "0.0.0", tools: [
    tool("read_note", "Read a note by id", { id: z.string() }, async ({ id }) => { onCall(id); return { content: [{ type: "text", text: `note ${id}: MARKER-7421` }] }; }),
  ] });
}

// One query() against a running fake. Returns the messages the SDK yielded.
export async function runTurn({ fakeUrl, home, prompt, mcpServers = {}, extra = {} }) {
  const env = { HOME: home, PATH: process.env.PATH, ANTHROPIC_API_KEY: "dummy", ANTHROPIC_BASE_URL: fakeUrl };
  const messages = [];
  for await (const m of query({ prompt, options: { env, cwd: home, settingSources: [], tools: [], mcpServers, allowedTools: [TOOL], maxTurns: 4, ...extra } })) messages.push(m);
  return messages;
}

export const newHome = () => mkdtempSync(join(tmpdir(), "sc-home-"));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fake = await startFake(notesScript);
  const calls = [];
  const msgs = await runTurn({ fakeUrl: fake.url, home: newHome(), prompt: "read note n1", mcpServers: { notes: notesServer((id) => calls.push(id)) } });
  fake.stop();
  const init = msgs.find((m) => m.type === "system" && m.subtype === "init");
  const result = msgs.find((m) => m.type === "result");
  const main = fake.bodies.filter((b) => isMain(b.body));
  const side = fake.bodies.filter((b) => !isMain(b.body));
  const summary = {
    handlerCalls: calls,
    result: result?.result ?? result?.subtype,
    requests: fake.bodies.map((b, i) => ({ i, url: b.url, main: isMain(b.body), tools: toolNames(b.body), keys: Object.keys(b.body).sort(), model: b.body.model, max_tokens: b.body.max_tokens, messages: b.body.messages.length })),
    initTools: init?.tools,
  };
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(fake.bodies, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  const pass = calls.length === 1 && summary.result === FINAL && main.length > 0 && side.length > 0;
  console.log(pass ? "PASS" : "FAIL", `main=${main.length} side=${side.length}`);
  process.exit(pass ? 0 : 1);
}

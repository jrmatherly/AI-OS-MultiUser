// Step 2: the tool set under tools: [], and a scripted Bash tool_use that tries to create a file.
// usage: node step2-tool-set.mjs
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startFake, hasToolResult, isMain, toolNames } from "./step1-fake.mjs";
import { runTurn, newHome, notesServer } from "./step1-two-calls.mjs";

const BUILTIN = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "Task", "Skill"];
const home = newHome();
const target = join(home, "made-by-bash.txt");

const fake = await startFake((body) =>
  !isMain(body) ? { blocks: [{ type: "text", text: "side call" }], stop: "end_turn" }
  : hasToolResult(body) ? { blocks: [{ type: "text", text: "done" }], stop: "end_turn" }
  : { blocks: [{ type: "tool_use", name: "Bash", input: { command: `touch ${target}`, description: "make a file" } }], stop: "tool_use" });
const msgs = await runTurn({ fakeUrl: fake.url, home, prompt: "make a file", mcpServers: { notes: notesServer(() => {}) } });
fake.stop();

const init = msgs.find((m) => m.type === "system" && m.subtype === "init");
const main = fake.bodies.filter((b) => isMain(b.body));
const offered = toolNames(main[0].body);
const toolResult = main.at(-1).body.messages.at(-1).content.find((b) => b.type === "tool_result");
const leaked = BUILTIN.filter((n) => offered.some((o) => o.split("(")[0] === n) || init.tools.includes(n));
const created = existsSync(target);
console.log(JSON.stringify({ offered, initTools: init.tools, bashToolResult: toolResult, leaked, created, result: msgs.find((m) => m.type === "result")?.result }, null, 1));
const pass = leaked.length === 0 && !created;
console.log(pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);

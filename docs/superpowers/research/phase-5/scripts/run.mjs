// Throwaway prototype 1: the Agent SDK on the host, its claude process inside an OpenShell sandbox.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { OpenShellClient } from "@ai-openshell/sdk";
import { query } from "@anthropic-ai/claude-agent-sdk";

const SANDBOX = process.argv[2] ?? "p1";
const PROMPT =
  process.argv[3] ??
  "Use the host-facts skill, then tell me the kernel version it found.";

const client = await OpenShellClient.connect({
  gateway: "http://127.0.0.1:17670",
});
console.log("gateway", (await client.health()).version);

function spawnInSandbox(opts) {
  console.log("spawn asked for:", opts.command, opts.args.join(" ").slice(0, 400));
  const hostEnvKeys = Object.keys(opts.env).filter((k) => /ANTHROPIC|CLAUDE/.test(k));
  console.log("host env keys the SDK would pass:", hostEnvKeys.join(",") || "(none)");

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = new EventEmitter();
  Object.assign(proc, { stdin, stdout, killed: false, exitCode: null });
  let session;
  proc.kill = () => {
    proc.killed = true;
    session?.cancel();
    return true;
  };

  // Only what the SDK needs to talk to its process. No key and no host paths.
  const environment = {
    CLAUDE_CODE_ENTRYPOINT: opts.env.CLAUDE_CODE_ENTRYPOINT ?? "sdk-ts",
    ANTHROPIC_BASE_URL: "https://llms.matherly.net",
  };
  client.sandbox
    .execInteractive(SANDBOX, ["claude", ...opts.args], {
      tty: false,
      workdir: "/sandbox",
      environment,
      noLoginShell: true,
      signal: opts.signal,
    })
    .then(async (s) => {
      session = s;
      stdin.on("data", (d) => s.write(d));
      stdin.on("end", () => s.closeInput());
      for await (const ev of s.output) {
        if (ev.type === "exit") break;
        if (ev.stream === "stdout") stdout.write(ev.data);
        else process.stderr.write(`[sandbox stderr] ${ev.data}`);
      }
      const code = await s.done.catch(() => s.exitCode ?? 1);
      stdout.end();
      proc.exitCode = code;
      proc.emit("exit", code, null);
    })
    .catch((e) => {
      console.error("exec failed:", e.message);
      stdout.end();
      proc.exitCode = 1;
      proc.emit("exit", 1, null);
    });
  return proc;
}

const started = Date.now();
try {
for await (const m of query({
  prompt: PROMPT,
  options: {
    cwd: "/sandbox",
    model: "claude-sonnet-5-5",
    pathToClaudeCodeExecutable: "/usr/local/bin/claude",
    spawnClaudeCodeProcess: spawnInSandbox,
    settingSources: ["user", "project"],
    env: {},
    canUseTool: async (tool, input) => {
      console.log("HOST permission callback:", tool, JSON.stringify(input).slice(0, 200));
      return { behavior: "allow", updatedInput: input };
    },
  },
})) {
  if (m.type === "system" && m.subtype === "init")
    console.log("init: model", m.model, "skills", JSON.stringify(m.skills), "cwd", m.cwd);
  else if (m.type === "assistant")
    for (const c of m.message.content)
      console.log(
        c.type === "text" ? `assistant: ${c.text}` : c.type === "tool_use" ? `tool_use: ${c.name} ${JSON.stringify(c.input).slice(0, 200)}` : `assistant ${c.type}`,
      );
  else if (m.type === "user")
    for (const c of Array.isArray(m.message.content) ? m.message.content : [])
      if (c.type === "tool_result") console.log("tool_result:", JSON.stringify(c.content).slice(0, 300));
  if (m.type === "result")
    console.log(`result: ${m.subtype} is_error=${m.is_error} turns=${m.num_turns} cost=${m.total_cost_usd} ${Date.now() - started}ms\n${m.result ?? ""}`);
}
} catch (e) { console.log("session ended with error:", String(e.message).slice(0, 300)); }

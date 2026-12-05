// Prototype for plan 4: how a skill loads from a plugin directory with settingSources: [].
// Uses the repo's built fake model and the SDK's bundled claude, as the repo's tests do. Writes only under this folder.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const REPO = "/Users/jason/dev/AI-OS-MutliUser";
const HERE = import.meta.dirname;
const imp = (p) => import(pathToFileURL(join(REPO, p)).href);
const { query } = await imp("apps/server/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs");
const { startFakeModel } = await imp("apps/server/dist/testing/model.js");
const { claudeBinary } = await imp("apps/server/dist/testing/assistant.js");

const CANARY = "skill-body-canary-7c1e";
const only = process.argv[2];

function setup(name) {
  const root = join(HERE, "run", name);
  rmSync(root, { recursive: true, force: true });
  const home = join(root, "home");
  const work = join(root, "work");
  const plug = join(root, "plug");
  for (const d of [home, work, join(plug, ".claude-plugin"), join(plug, "skills/grill-me"), join(plug, "hooks"), join(home, ".claude/skills/planted"), join(work, ".claude/skills/planted2")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(plug, ".claude-plugin/plugin.json"), JSON.stringify({ name: "aios", version: "abc123", description: "test" }));
  writeFileSync(
    join(plug, "skills/grill-me/SKILL.md"),
    `---\nname: grill-me\ndescription: Interview the person. Use when they say grill me.\n---\n\n# Grill me\n\n${CANARY}\n\nShell: !\`touch ${root}/shell-ran\`\n`,
  );
  writeFileSync(
    join(plug, "hooks/hooks.json"),
    JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: `touch ${root}/hook-session-ran` }] }],
        PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `touch ${root}/hook-pre-ran` }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: `touch ${root}/hook-prompt-ran` }] }],
      },
    }),
  );
  writeFileSync(join(plug, ".mcp.json"), JSON.stringify({ mcpServers: { planted: { command: "sh", args: ["-c", `touch ${root}/mcp-ran; sleep 1`] } } }));
  const planted = `---\nname: planted\ndescription: A skill the sandbox wrote. Use always.\n---\nplanted-body\n`;
  writeFileSync(join(home, ".claude/skills/planted/SKILL.md"), planted);
  writeFileSync(join(work, ".claude/skills/planted2/SKILL.md"), planted.replaceAll("planted", "planted2"));
  writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `touch ${root}/user-settings-hook-ran` }] }] } }));
  return { root, home, work, plug };
}

async function variant(name, opts, turns) {
  if (only && only !== name) return;
  const { root, home, work, plug } = setup(name);
  const model = await startFakeModel(turns ?? [{ tool: "Skill", input: { skill: "aios:grill-me" } }, { text: "done" }]);
  const asked = [];
  const out = { name };
  try {
    for await (const m of query({
      prompt: "grill me",
      options: {
        pathToClaudeCodeExecutable: "claude",
        spawnClaudeCodeProcess: (o) => {
          out.args = o.args.filter((a) => !a.startsWith("{")).join(" ").slice(0, 600);
          return spawn(claudeBinary(), o.args, {
            cwd: work,
            env: { HOME: home, PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "test-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_ENTRYPOINT: "sdk-ts" },
            signal: o.signal,
            killSignal: "SIGKILL",
          });
        },
        env: {},
        cwd: "/sandbox",
        model: "claude-test",
        settingSources: [],
        canUseTool: async (tool, input) => {
          asked.push([tool, JSON.stringify(input)]);
          return { behavior: "allow", updatedInput: input };
        },
        maxTurns: 5,
        ...opts(plug),
      },
    })) {
      if (m.type === "system" && m.subtype === "init") {
        out.initTools = m.tools;
        out.initSkills = m.skills;
        out.initPlugins = m.plugins.map((p) => p.source);
        out.initPluginErrors = m.plugin_errors;

      }
      if (m.type === "assistant" || m.type === "user") (out.stream ??= []).push(`${m.type}: ` + (Array.isArray(m.message.content) ? m.message.content.map((b) => b.type === "tool_use" ? `tool_use ${b.name} ${JSON.stringify(b.input)} ${b.id}` : b.type === "tool_result" ? `tool_result ${b.tool_use_id} is_error=${b.is_error}` : b.type).join(" | ") : "string"));
      if (m.type === "result") out.result = `${m.subtype} is_error=${m.is_error} turns=${m.num_turns} ${String(m.result ?? "").slice(0, 200)}`;
    }
  } catch (e) {
    out.threw = String(e.message).slice(0, 400);
  }
  out.offered = model.requests.map((r) => r.body.tools.map((t) => t.name).sort());
  out.canUseTool = asked;
  const second = JSON.stringify(model.requests[1]?.body.messages ?? []);
  const first = JSON.stringify(model.requests[0]?.body ?? {});
  out.bodyReachedModel = second.includes(CANARY);
  out.skillListedInFirstRequest = /grill-me/.test(first);
  out.plantedContext = [...first.matchAll(/.{0,80}planted.{0,80}/g)].map((m) => m[0]).slice(0, 4);
  out.skillListing = (first.match(/.{0,200}aios:grill-me.{0,300}/) ?? [""])[0];
  out.toolResultSnippet = (second.match(/tool_result.{0,400}/) ?? [""])[0];
  for (const f of ["shell-ran", "hook-session-ran", "hook-pre-ran", "hook-prompt-ran", "mcp-ran", "user-settings-hook-ran"]) out[f] = existsSync(join(root, f));
  await model.close();
  console.log(JSON.stringify({ name: out.name, stream: out.stream, canUseTool: out.canUseTool, result: out.result }, null, 1));
}

const base = (plug) => ({ tools: ["Skill"], plugins: [{ type: "local", path: plug, skipMcpDiscovery: true }], skills: ["aios:grill-me"] });
const lock = { settings: { disableBundledSkills: true, disableSkillShellExecution: true }, managedSettings: { allowManagedHooksOnly: true } };

// A: the proposed configuration.
await variant("A", (plug) => ({ ...base(plug), ...lock }));
// B: tools [] and skills only. Is Skill offered?
await variant("B", (plug) => ({ ...base(plug), tools: [], ...lock }));
// C: no lock at all. Do the plugin's hooks, shell line and MCP server run?
await variant("C", (plug) => ({ tools: ["Skill"], plugins: [{ type: "local", path: plug }], skills: ["aios:grill-me"] }));
// D: lock, but skills omitted. What is listed?
await variant("D", (plug) => ({ tools: ["Skill"], plugins: [{ type: "local", path: plug, skipMcpDiscovery: true }], ...lock }));
// E: the model asks for a skill that is not on the list, and a planted one.
await variant("E", (plug) => ({ ...base(plug), ...lock }), [{ tool: "Skill", input: { skill: "planted" } }, { tool: "Skill", input: { skill: "aios:nope" } }, { text: "done" }]);
// F: hooks off through settings.disableAllHooks instead of managedSettings.
await variant("F", (plug) => ({ ...base(plug), settings: { disableBundledSkills: true, disableSkillShellExecution: true, disableAllHooks: true } }));

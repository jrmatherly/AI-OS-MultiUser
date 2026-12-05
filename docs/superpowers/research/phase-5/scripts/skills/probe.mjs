// Throwaway, plan 4 research: what keeps a skill's shell commands off the network.
// Usage: node probe.mjs <image>   (gateway on http://127.0.0.1:17670, VM driver, no sign-in)
// Two sandboxes: A has a provider whose profile names claude.exe only; B has no provider.
// The model is a fake on the host. The provider's credential is a dummy.
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { OpenShellClient } from "@ai-openshell/sdk";
import { NetworkAccessPreset, NetworkEnforcementMode, ProviderProfileCategory, ProviderReadinessState } from "@ai-openshell/sdk/raw";
import { query } from "@anthropic-ai/claude-agent-sdk";

const IMAGE = process.argv[2] ?? "localhost/aios-assistant:skills-test";
const A = "p5k-a", B = "p5k-b", PROFILE = "p5k-model", KEY = "dummy-key-p5k";
const HOST = "host.openshell.internal";
const CLAUDE = "/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe";
const ws = { workspaceScope: { selection: { case: "workspace", value: "default" } } };
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- host servers: the fake model (records headers) and the "other" host ---
const hits = [];
let turns = [];
const sse = (res, block) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
  ev("message_start", { message: { id: `m${Date.now()}`, type: "message", role: "assistant", model: "fake", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  const tool = "command" in block;
  ev("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `toolu_${Date.now()}`, name: "Bash", input: {} } : { type: "text", text: "" } });
  ev("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify({ command: block.command, description: "probe" }) } : { type: "text_delta", text: block.text } });
  ev("content_block_stop", { index: 0 });
  ev("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  ev("message_stop", {});
  res.end();
};
const fake = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  hits.push({ server: "fake", method: req.method, url: req.url, xApiKey: req.headers["x-api-key"] ?? null });
  if (!req.url.startsWith("/v1/messages")) return res.end("fake-ok\n");
  if (req.url.includes("count_tokens")) return res.end('{"input_tokens":1}');
  const body = JSON.parse(raw);
  const last = body.messages.at(-1);
  for (const c of Array.isArray(last?.content) ? last.content : [])
    if (c.type === "tool_result") log("MODEL GOT tool_result:\n" + (typeof c.content === "string" ? c.content : JSON.stringify(c.content)));
  if (!(body.tools ?? []).length) return sse(res, { text: "title" }); // side call
  sse(res, turns.shift() ?? { text: "done" });
});
const other = createServer((req, res) => { hits.push({ server: "other", url: req.url }); res.end("other-ok\n"); });
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
await new Promise((r) => other.listen(0, "127.0.0.1", r));
const F = `${HOST}:${fake.address().port}`, O = `${HOST}:${other.address().port}`;
log("fake", F, "other", O);

// --- gateway, profile, provider ---
const client = await OpenShellClient.connect({ gateway: "http://127.0.0.1:17670" });
log("gateway", (await client.health()).version);
for (const n of [A, B]) { await client.sandbox.delete(n, { allowMissing: true }); await client.sandbox.waitDeleted(n, 60); }
await client.raw.deleteProvider({ ...ws, name: PROFILE, allowMissing: true });
await client.raw.deleteProviderProfile({ ...ws, id: PROFILE, allowMissing: true });
const ep = (host, port) => ({ host, port, protocol: "rest", access: NetworkAccessPreset.READ_WRITE, enforcement: NetworkEnforcementMode.ENFORCE });
const imp = await client.raw.importProviderProfiles({ ...ws, profiles: [{ source: "probe.mjs", profile: {
  id: PROFILE, displayName: "p5k", description: "fake model", category: ProviderProfileCategory.INFERENCE, inferenceCapable: true,
  credentials: [{ name: "api_key", envVars: ["ANTHROPIC_API_KEY"], required: true, authStyle: "header", headerName: "x-api-key" }],
  discovery: { credentials: ["api_key"] },
  endpoints: [ep("api.anthropic.com", 443), ep(HOST, fake.address().port)],
  binaries: [{ path: CLAUDE }], // as deploy/assistant/profile.yaml: claude only, no curl
} }] });
if (!imp.imported) throw new Error(JSON.stringify(imp.diagnostics));
await client.raw.createProvider({ ...ws, provider: { metadata: { name: PROFILE }, type: PROFILE, profileWorkspace: "default", credentials: { ANTHROPIC_API_KEY: KEY } } });

async function startSandbox(name, provider) {
  const s = Date.now();
  await client.sandbox.create({ name, image: IMAGE });
  if (provider) await client.sandbox.attachProvider(name, provider);
  await client.sandbox.waitReady(name, 180);
  const ready = Date.now() - s;
  if (provider) for (;;) {
    const { status } = await client.raw.getSandboxProviderStatus({ ...ws, sandbox: name, provider });
    if (status?.state === ProviderReadinessState.READY) break;
    await sleep(250);
  }
  log(`${name} Ready ${(ready / 1000).toFixed(1)} s, provider ready ${((Date.now() - s) / 1000).toFixed(1)} s`);
}
const sh = async (name, script) => {
  const r = await client.sandbox.exec(name, ["sh", "-c", script], { noLoginShell: true });
  return `exit=${r.exitCode}\n${r.stdout}${r.stderr}`.trim();
};

// the shell script a Bash tool call runs; curl prints 000 when no HTTP answer came back
const probes = `p(){ printf '%s %s\\n' "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "$@" 2>/dev/null)" "$*" | sed 's/x-api-key: [^ ]*/x-api-key: $KEY/'; }
p https://api.anthropic.com/
p http://${F}/probe-nohdr
p -H "x-api-key: $ANTHROPIC_API_KEY" http://${F}/probe-hdr
p http://${O}/other`;
// The Bash tool's shell is a child of claude, so $PPID is claude (pgrep -f would also match this shell's own command line).
const fdCheck = `C=$PPID; echo "me=$(id -un) claude=$C ($(cat /proc/$C/comm)) owner=$(stat -c %U /proc/$C)"
ls -l /proc/$C/fd/1; test -w /proc/$C/fd/1 && echo "claude fd1: writable by me" || echo "claude fd1: not writable by me"`;

function spawnIn(name) {
  return (opts) => {
    const stdin = new PassThrough(), stdout = new PassThrough(), proc = new EventEmitter();
    let session;
    Object.assign(proc, { stdin, stdout, killed: false, exitCode: null, kill: () => { proc.killed = true; session?.cancel(); return true; } });
    client.sandbox.execInteractive(name, ["claude", ...opts.args], {
      tty: false, workdir: "/sandbox", noLoginShell: true, signal: opts.signal,
      environment: { CLAUDE_CODE_ENTRYPOINT: "sdk-ts", ANTHROPIC_BASE_URL: `http://${F}` },
    }).then(async (s) => {
      session = s;
      stdin.on("data", (d) => { try { s.write(d); } catch {} });
      stdin.on("end", () => s.closeInput());
      for await (const ev of s.output) {
        if (ev.type === "exit") break;
        if (ev.stream === "stdout") stdout.write(ev.data); else process.stderr.write(`[claude stderr] ${ev.data}`);
      }
      const code = await s.done.catch(() => s.exitCode ?? 1);
      stdout.end(); proc.exitCode = code; proc.emit("exit", code, null);
    }).catch((e) => { console.error("exec failed", e.message); stdout.end(); proc.emit("exit", 1, null); });
    return proc;
  };
}
async function turn(name, script, extra = {}) {
  turns = script;
  try {
    for await (const m of query({ prompt: "run the probe", options: {
      cwd: "/sandbox", model: "claude-test", pathToClaudeCodeExecutable: "claude", spawnClaudeCodeProcess: spawnIn(name),
      settingSources: [], tools: ["Bash"], env: {}, canUseTool: async (_t, input) => ({ behavior: "allow", updatedInput: input }), ...extra,
    } })) {
      if (m.type === "system" && m.subtype === "init") log("init tools", JSON.stringify(m.tools));
      if (m.type === "result") log(`result ${m.subtype} is_error=${m.is_error} turns=${m.num_turns}`, String(m.result ?? m.errors ?? "").slice(0, 600));
    }
  } catch (e) { log("query threw:", String(e.message).slice(0, 800)); }
}
async function logs(name) {
  const ac = new AbortController(), lines = [];
  const done = (async () => { try { for await (const ev of client.sandbox.watchLogs(name, { logTailLines: 2000, eventTail: 200, followEvents: true, followLogs: true, signal: ac.signal })) lines.push(ev.kind === "log" ? `${ev.line.level} ${ev.line.source} ${ev.line.target} ${ev.line.message} ${JSON.stringify(ev.line.fields)}` : JSON.stringify(ev)); } catch {} })();
  await sleep(4000); ac.abort(); await done;
  writeFileSync(`${process.env.HOME}/.p5s/logs-${name}.txt`, lines.join("\n"));
  const net = lines.filter((l) => /deny|denied|DENIED|allow|policy|network|CONNECT|egress|l7|opa/i.test(l));
  log(`${name}: ${lines.length} log lines, ${net.length} about network/policy. Last 25 of those:\n` + net.slice(-25).join("\n"));
}

try {
  // 1. A shell command run by claude's Bash tool, in a sandbox whose profile names claude only
  await startSandbox(A, PROFILE);
  log("A env key:", await sh(A, 'printenv ANTHROPIC_API_KEY | cut -c1-24'));
  log("A baseline, curl started by exec (not by claude):\n" + await sh(A, probes));
  await turn(A, [{ command: `${probes}\n${fdCheck}` }, { text: "done" }]);
  log("host saw:", JSON.stringify(hits, null, 0));
  await logs(A);

  // 3. Claude Code's own sandbox inside the VM
  log("A deps:\n" + await sh(A, "command -v bwrap socat || echo 'no bwrap/socat'; unshare -Ur id 2>&1; cat /proc/sys/user/max_user_namespaces; grep -E 'Seccomp|NoNewPrivs' /proc/self/status; uname -r"));
  await turn(A, [{ command: "echo inside-cc-sandbox; curl -s -o /dev/null -m 10 -w '%{http_code}' https://example.com/" }, { text: "done" }],
    { sandbox: { enabled: true, autoAllowBashIfSandboxed: true, network: { allowedDomains: ["api.anthropic.com"] } } });
  await turn(A, [{ command: "echo degraded; curl -s -o /dev/null -m 10 -w '%{http_code}' http://" + O + "/cc" }, { text: "done" }],
    { sandbox: { enabled: true, failIfUnavailable: false, autoAllowBashIfSandboxed: true, network: { allowedDomains: ["api.anthropic.com"] } } });

  // 2. A second sandbox with no provider and no network rule
  await startSandbox(B, undefined);
  log("B probes:\n" + await sh(B, probes));
  log("B memory:\n" + await sh(B, "free -m; nproc"));
  log("host VM processes (rss KiB):\n" + execSync("ps -axo pid,ppid,rss,command | grep -E 'internal-run-vm|openshell-(gateway|driver)' | grep -v grep | cut -c1-140").toString());
  log("CLI logs for B:\n" + execSync(`${process.env.HOME}/.p5s/bin/openshell --gateway-endpoint http://127.0.0.1:17670 logs ${B} -n 400 --source sandbox | grep -E 'DENIED|ALLOWED|Denied' || true`).toString());
  await logs(B);

  // 4. Aborting an exec: does the remote process end?
  for (const [label, cmd] of [["sleep", "sleep 600"], ["loop", "while :; do date +%s >> /sandbox/loop; sleep 1; done"]]) {
    const ac = new AbortController();
    const s = await client.sandbox.execInteractive(B, ["sh", "-c", cmd], { tty: false, noLoginShell: true, signal: ac.signal });
    (async () => { try { for await (const _ of s.output); } catch {} })();
    await sleep(3000); ac.abort(); log(`${label}: aborted the exec`);
    await sleep(5000);
    log(`${label} after abort:\n` + await sh(B, "ps -eo pid,ppid,user,etime,args | grep -E 'sleep 600|while' | grep -v grep || echo 'no such process'; test -f /sandbox/loop && { wc -l < /sandbox/loop; sleep 3; wc -l < /sandbox/loop; } || true"));
  }
} finally {
  for (const n of [A, B]) { await client.sandbox.delete(n, { allowMissing: true }).catch(() => {}); await client.sandbox.waitDeleted(n, 120).catch(() => {}); }
  await client.raw.deleteProvider({ ...ws, name: PROFILE, allowMissing: true }).catch(() => {});
  await client.raw.deleteProviderProfile({ ...ws, id: PROFILE, allowMissing: true }).catch(() => {});
  fake.close(); other.close();
  log("cleaned up sandboxes and provider");
}

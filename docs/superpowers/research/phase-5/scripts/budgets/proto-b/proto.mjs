// THROWAWAY prototype for Phase 5 budgets, option B: a metering forwarder in front of a fake Anthropic Messages API.
// node proto.mjs <section>   sections: stream identity refuse kill match down latency
import { createServer, request } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const BIN = "/Users/jason/dev/AI-OS-MutliUser/node_modules/.pnpm/@anthropic-ai+claude-agent-sdk-darwin-arm64@0.3.334/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude";
const T0 = Date.now();
const t = () => ((Date.now() - T0) / 1000).toFixed(3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = mkdtempSync(join(import.meta.dirname, "run-"));

// ---------- fake Anthropic ----------
// scripts[token] = list of turns for main (tools present) requests. Side calls get a fixed small turn.
const scripts = {};
const fakeLog = [];
const ev = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
const fake = createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};
  const token = req.headers["x-turn-token"];
  const main = !!body.tools?.length;
  const turn = main ? scripts[token]?.shift() : { text: "side", in: 11, out: 5, cw: 0, cr: 0 };
  const rec = { t: t(), url: req.url, token, main, model: body.model, stream: body.stream, closedEarly: false };
  fakeLog.push(rec);
  req.on("close", () => {}); res.on("close", () => { if (!res.writableFinished) rec.closedEarly = t(); });
  if (!turn) { res.writeHead(500, { "x-should-retry": "false", "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "api_error", message: "fake: script empty" } })); return; }
  if (!body.stream) { // non-streaming side call
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "msg_side", type: "message", role: "assistant", model: body.model, content: [{ type: "text", text: turn.text }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: turn.in, output_tokens: turn.out, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  ev(res, "message_start", { message: { id: `msg_${fakeLog.length}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: turn.in, output_tokens: 1, cache_creation_input_tokens: turn.cw ?? 0, cache_read_input_tokens: turn.cr ?? 0 } } });
  rec.sentStart = t();
  if (turn.gap) await sleep(turn.gap);
  ev(res, "ping", {});
  const isText = turn.text !== undefined;
  ev(res, "content_block_start", { index: 0, content_block: isText ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_${fakeLog.length}`, name: turn.tool, input: {} } });
  for (let i = 0; i < (turn.deltas ?? 1); i++) {
    if (res.destroyed) return;
    ev(res, "content_block_delta", { index: 0, delta: isText ? { type: "text_delta", text: turn.text } : { type: "input_json_delta", partial_json: JSON.stringify(turn.input) } });
    if (turn.deltaGap) await sleep(turn.deltaGap);
  }
  if (res.destroyed) return;
  ev(res, "content_block_stop", { index: 0 });
  ev(res, "message_delta", { delta: { stop_reason: isText ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: turn.out } });
  ev(res, "message_stop", {});
  rec.sentEnd = t();
  res.end();
});

// ---------- the forwarder (the thing being prototyped) ----------
const PRICE = { in: 3, out: 15, cw: 3.75, cr: 0.3 }; // $/Mtok, one table for the proto
const tally = {}; // token -> {in,out,cw,cr,usd}
const policy = {}; // token -> {limit, status, retryHeader}
const fwdLog = [];
const usd = (u) => (u.in * PRICE.in + u.out * PRICE.out + u.cw * PRICE.cw + u.cr * PRICE.cr) / 1e6;
let UP = "";
const fwd = createServer((req, res) => {
  const token = req.headers["x-turn-token"] ?? "(none)";
  const rec = { t: t(), method: req.method, url: req.url, token, refused: null, usage: null, firstByteToClient: null, upstreamEnd: null, clientGone: null };
  fwdLog.push(rec);
  const tl = (tally[token] ??= { in: 0, out: 0, cw: 0, cr: 0, usd: 0 });
  const p = policy[token];
  if (p && tl.usd >= p.limit) {
    rec.refused = p.status;
    const h = { "content-type": "application/json", "request-id": "req_budget" };
    if (p.noRetry) h["x-should-retry"] = "false";
    res.writeHead(p.status, h).end(JSON.stringify({ type: "error", error: { type: p.errType ?? "rate_limit_error", message: "Monthly model budget reached for this person." } }));
    req.resume();
    return;
  }
  const u = { in: 0, out: 0, cw: 0, cr: 0 };
  rec.usage = u;
  const headers = { ...req.headers }; delete headers.host;
  const up = request(UP + req.url, { method: req.method, headers }, (ur) => {
    res.writeHead(ur.statusCode, ur.headers);
    let buf = "";
    ur.on("data", (chunk) => {
      if (!rec.firstByteToClient) rec.firstByteToClient = t();
      res.write(chunk); // pass through first, parse a copy after
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        const d = frame.split("\n").find((l) => l.startsWith("data: "));
        if (!d) continue;
        let m; try { m = JSON.parse(d.slice(6)); } catch { continue; }
        const add = (x, final) => {
          if (!x) return;
          // message_start carries input/cache counts; message_delta carries cumulative output (and may repeat input counts)
          if (x.input_tokens != null) u.in = x.input_tokens;
          if (x.cache_creation_input_tokens != null) u.cw = x.cache_creation_input_tokens;
          if (x.cache_read_input_tokens != null) u.cr = x.cache_read_input_tokens;
          if (x.output_tokens != null) u.out = x.output_tokens;
        };
        if (m.type === "message_start") add(m.message.usage);
        else if (m.type === "message_delta") add(m.usage);
      }
    });
    ur.on("end", () => {
      if (!ur.headers["content-type"]?.includes("event-stream") && buf) { try { const m = JSON.parse(buf); if (m.usage) Object.assign(u, { in: m.usage.input_tokens, out: m.usage.output_tokens, cw: m.usage.cache_creation_input_tokens ?? 0, cr: m.usage.cache_read_input_tokens ?? 0 }); } catch {} }
      rec.upstreamEnd = t(); res.end();
    });
  });
  up.on("error", (e) => { rec.upErr = e.code; if (!res.headersSent) res.writeHead(502).end(); });
  req.pipe(up);
  const settle = () => { if (rec.settled) return; rec.settled = true; for (const k of ["in", "out", "cw", "cr"]) tl[k] += u[k]; tl.usd = usd(tl); };
  res.on("close", () => {
    if (!res.writableFinished) { rec.clientGone = t(); up.destroy(); rec.abortedUpstream = true; }
    settle();
  });
});

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
const FAKE = await listen(fake); UP = FAKE;
const FWD = await listen(fwd);

// ---------- run claude ----------
const run = ({ label, dirName = label, base = FWD, token, turns, extra = [], prompt = "go", nonessential = true, killWhen, timeout = 150000 }) => new Promise((resolve) => {
  const dir = join(root, dirName.replace(/\W+/g, "_")); const home = join(dir, "home"), work = join(dir, "work");
  mkdirSync(home, { recursive: true }); mkdirSync(work, { recursive: true }); writeFileSync(join(work, "a.txt"), "contents of a\n");
  if (turns) scripts[token] = turns(work);
  const env = { HOME: home, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR ?? "/tmp", ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "test-key", CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
    ANTHROPIC_CUSTOM_HEADERS: `X-Turn-Token: ${token}` };
  if (nonessential) env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  const start = Date.now();
  const child = spawn(BIN, ["-p", prompt, "--output-format", "stream-json", "--verbose", "--model", "claude-sonnet-4-5", "--max-turns", "20", ...extra], { cwd: work, env });
  child.stdin.end();
  let out = "", err = "", lines = [];
  child.stdout.on("data", (d) => { out += d; for (const l of d.toString().split("\n").filter(Boolean)) { try { const m = JSON.parse(l); lines.push({ t: t(), m }); if (killWhen?.(m)) { lines.push({ t: t(), killed: true }); child.kill("SIGKILL"); } } catch {} } });
  child.stderr.on("data", (d) => (err += d));
  const to = setTimeout(() => { lines.push({ t: t(), timeout: true }); child.kill("SIGKILL"); }, timeout);
  child.on("close", (code, sig) => { clearTimeout(to); resolve({ label, code, sig, secs: (Date.now() - start) / 1000, err: err.trim().slice(0, 600), lines, result: lines.find((l) => l.m?.type === "result")?.m }); });
});
const summarizeResult = (r) => r ? { subtype: r.subtype, is_error: r.is_error, result: typeof r.result === "string" ? r.result.slice(0, 200) : r.result, usage: r.usage && { in: r.usage.input_tokens, out: r.usage.output_tokens, cw: r.usage.cache_creation_input_tokens, cr: r.usage.cache_read_input_tokens }, modelUsage: r.modelUsage && Object.fromEntries(Object.entries(r.modelUsage).map(([k, v]) => [k, { in: v.inputTokens, out: v.outputTokens, cw: v.cacheCreationInputTokens, cr: v.cacheReadInputTokens, usd: v.costUSD }])), total_cost_usd: r.total_cost_usd, session: r.session_id } : null;
const sumFwd = (token) => fwdLog.filter((r) => r.token === token).reduce((a, r) => { if (r.usage) for (const k of ["in", "out", "cw", "cr"]) a[k] += r.usage[k]; return a; }, { in: 0, out: 0, cw: 0, cr: 0 });
const show = (x) => console.log(JSON.stringify(x));
const reqsFor = (token) => fwdLog.filter((r) => r.token === token).map((r) => ({ t: r.t, url: r.url, refused: r.refused, usage: r.usage, model: fakeLog.find((f) => f.token === token && Math.abs(f.t - r.t) < 0.05)?.model }));
const two = (w) => [{ tool: "Read", input: { file_path: join(w, "a.txt") }, in: 1000, out: 200, cw: 500, cr: 4000 }, { text: "done", in: 2000, out: 300, cw: 0, cr: 4500 }];

const section = process.argv[2];

if (section === "stream") {
  // a 2 s gap between message_start and the rest; does claude emit message_start before the fake ends?
  const r = await run({ label: "stream", token: "tok-stream", turns: () => [{ text: "hello", in: 1234, out: 56, cw: 10, cr: 20, gap: 2000 }], extra: ["--include-partial-messages"] });
  const f = fakeLog.find((x) => x.token === "tok-stream" && x.main);
  const fr = fwdLog.find((x) => x.token === "tok-stream" && x.usage?.in === 1234);
  const firstEv = r.lines.find((l) => l.m?.type === "stream_event" && l.m.event.type === "message_start");
  show({ fakeSentStart: f.sentStart, fwdFirstByteToClient: fr.firstByteToClient, claudePrintedMessageStart: firstEv?.t, fakeSentEnd: f.sentEnd, fwdCounted: fr.usage, exit: r.code });
}

if (section === "identity") {
  for (const ne of [true, false]) {
    const token = `tok-id-${ne ? "quiet" : "loud"}`;
    const r = await run({ label: token, token, turns: two, nonessential: ne });
    show({ token, nonessentialDisabled: ne, exit: r.code, fwdRequests: fwdLog.filter((x) => x.token === token).length, noToken: fwdLog.filter((x) => x.token === "(none)").map((x) => x.url),
      fake: fakeLog.filter((x) => x.token === token).map((x) => [x.url, x.main ? "main" : "side", x.model, x.stream ? "stream" : "json"]), result: summarizeResult(r.result) });
  }
}

if (section === "refuse") {
  const cases = [];
  for (const status of [429, 400, 402, 403, 413]) for (const noRetry of [false, true]) cases.push({ status, noRetry });
  cases.push({ status: 429, noRetry: true, errType: "billing_error" }, { status: 403, noRetry: false, errType: "permission_error" }, { status: 400, noRetry: true, errType: "invalid_request_error" });
  const results = await Promise.all(cases.map(async (c) => {
    const token = `tok-ref-${c.status}-${c.noRetry ? "nr" : "r"}-${c.errType ?? "rl"}`;
    policy[token] = { limit: 0.001, ...c }; // first response (1000 in, 200 out, 500 cw, 4000 cr) costs ~0.0098
    const r = await run({ label: token, token, turns: two, timeout: 120000 });
    const reqs = fwdLog.filter((x) => x.token === token);
    return { status: c.status, xShouldRetryFalse: c.noRetry, errType: c.errType ?? "rate_limit_error", served: reqs.filter((x) => !x.refused).length, refused: reqs.filter((x) => x.refused).length,
      refusedAt: reqs.filter((x) => x.refused).map((x) => x.t), exit: r.code, sig: r.sig, secs: r.secs, timedOut: r.lines.some((l) => l.timeout),
      result: r.result && { subtype: r.result.subtype, is_error: r.result.is_error, result: String(r.result.result).slice(0, 160), num_turns: r.result.num_turns }, stderr: r.err.slice(0, 200),
      lastAssistant: (() => { const a = r.lines.filter((l) => l.m?.type === "assistant").pop()?.m; return a && { text: a.message.content.map((b) => b.text ?? b.type).join("|").slice(0, 160), error: a.error, isApiErrorMessage: a.isApiErrorMessage }; })(),
      systemApiRetry: r.lines.filter((l) => l.m?.type === "system" && l.m.subtype === "api_retry").length };
  }));
  for (const x of results) show(x);
}

if (section === "kill") {
  // long stream: message_start then 40 deltas 250 ms apart; kill claude once it prints message_start
  const token = "tok-kill";
  const r = await run({ label: "kill", token, turns: () => [{ text: "x", in: 5000, out: 999, cw: 100, cr: 200, deltas: 40, deltaGap: 250 }], extra: ["--include-partial-messages"],
    killWhen: (m) => m.type === "stream_event" && m.event.type === "message_start" });
  await sleep(500);
  const fr = fwdLog.find((x) => x.token === token && x.usage?.in === 5000);
  const f = fakeLog.find((x) => x.token === token && x.main);
  show({ killedAt: r.lines.find((l) => l.killed)?.t, sig: r.sig, fwdClientGone: fr.clientGone, fwdAbortedUpstream: fr.abortedUpstream, fakeSawClose: f.closedEarly, fakeSentEnd: f.sentEnd ?? "never", countedPartial: fr.usage, tally: tally[token] });
}

if (section === "match") {
  const token1 = "tok-m1", token2 = "tok-m2";
  const r1 = await run({ label: "m1", token: token1, turns: two });
  const r2 = await run({ label: "m2", dirName: "m1", token: token2, turns: (w) => [{ tool: "Read", input: { file_path: join(w, "a.txt") }, in: 300, out: 40, cw: 70, cr: 9000 }, { text: "again", in: 400, out: 50, cw: 0, cr: 9100 }], extra: ["--resume", r1.result.session_id] });
  // resume runs in a different cwd -> sessions are per project dir; rerun in same dir if needed
  show({ turn1: { fwd: sumFwd(token1), reqs: reqsFor(token1), result: summarizeResult(r1.result) } });
  show({ turn2resume: { fwd: sumFwd(token2), reqs: reqsFor(token2), exit: r2.code, err: r2.err.slice(0, 200), result: summarizeResult(r2.result) } });
}

if (section === "down") {
  // nothing listening: grab a port and close it
  const s = createServer(); const dead = await listen(s); s.close();
  const r = await run({ label: "down-refused", base: dead, token: "tok-down", timeout: 300000 });
  show({ case: "connection refused", exit: r.code, secs: r.secs, timedOut: r.lines.some((l) => l.timeout), apiRetryEvents: r.lines.filter((l) => l.m?.type === "system" && l.m.subtype === "api_retry").map((l) => ({ t: l.t, attempt: l.m.attempt, delay: l.m.retry_delay_ms, err: l.m.error_status ?? l.m.error })), result: summarizeResult(r.result) && { subtype: r.result.subtype, result: String(r.result.result).slice(0, 200) }, stderr: r.err.slice(0, 300) });
  // accept-then-reset, to count attempts
  let attempts = []; const rst = createServer((req) => { attempts.push(t()); req.socket.destroy(); }); const rurl = await listen(rst);
  const r2 = await run({ label: "down-reset", base: rurl, token: "tok-reset", timeout: 300000 });
  show({ case: "accept then reset", attempts: attempts.length, attemptTimes: attempts, exit: r2.code, secs: r2.secs, result: r2.result && { subtype: r2.result.subtype, result: String(r2.result.result).slice(0, 200) }, stderr: r2.err.slice(0, 300) });
  rst.close();
}

if (section === "latency") {
  // N sequential streamed requests, direct vs via forwarder; TTFB and total
  const N = 200;
  const body = JSON.stringify({ model: "claude-sonnet-4-5", stream: true, tools: [{ name: "x" }], messages: [{ role: "user", content: "hi" }] });
  const one = async (base) => { scripts.lat = [{ text: "hello world", in: 10, out: 10, deltas: 20 }]; const s = performance.now(); const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-turn-token": "lat" }, body }); const rd = r.body.getReader(); await rd.read(); const ttfb = performance.now() - s; while (!(await rd.read()).done); return [ttfb, performance.now() - s]; };
  const stats = (a) => { a.sort((x, y) => x - y); return { p50: +a[Math.floor(a.length / 2)].toFixed(3), p95: +a[Math.floor(a.length * 0.95)].toFixed(3), mean: +(a.reduce((s, x) => s + x, 0) / a.length).toFixed(3) }; };
  for (let i = 0; i < 20; i++) { await one(FAKE); await one(FWD); } // warm
  const res = { direct: { ttfb: [], total: [] }, fwd: { ttfb: [], total: [] } };
  for (let i = 0; i < N; i++) for (const [k, b] of [["direct", FAKE], ["fwd", FWD]]) { const [a, z] = await one(b); res[k].ttfb.push(a); res[k].total.push(z); }
  show({ N, ms: { direct: { ttfb: stats(res.direct.ttfb), total: stats(res.direct.total) }, fwd: { ttfb: stats(res.fwd.ttfb), total: stats(res.fwd.total) } } });
}

fake.closeAllConnections(); fake.close(); fwd.closeAllConnections(); fwd.close();

// Main: privileged custom scheme whose handler forwards every request to the socket.
const { app, BrowserWindow, protocol, session, utilityProcess, net } = require("electron");
const http = require("node:http");
const { Readable } = require("node:stream");
const { randomBytes, createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execSync } = require("node:child_process");

const SCHEME = process.env.SCHEME ?? "app", HOST = SCHEME === "app" ? "aios" : "aios.localhost", UPSTREAM = "http://localhost";
const MODE = process.env.COOKIES ?? "native"; // native: Chromium's store. jar: kept in main.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-")); // 0700
const SOCK = path.join(dir, "s.sock");
const TOKEN = randomBytes(32).toString("base64url");
const out = { electron: process.versions.electron, node: process.versions.node, mode: MODE, scheme: SCHEME };

if (SCHEME === "app") protocol.registerSchemesAsPrivileged([{ scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const jar = new Map();
function forward(request) {
  const u = new URL(request.url);
  if (u.search.includes("foreign")) (out.foreignReachedHandler ??= []).push(`${request.method} ${u.pathname}${u.search} referrer=${JSON.stringify(request.referrer)} mode=${request.mode} dest=${request.destination}`);
  if (u.host !== HOST) return new Response("bad host", { status: 400 });
  const headers = Object.fromEntries(request.headers);
  if (u.pathname === "/api/login") out.headersHandlerSaw = Object.keys(headers).join(",") + " | origin=" + headers.origin + " referer=" + headers.referer + " sfs=" + headers["sec-fetch-site"];
  headers.host = "localhost";
  if (headers.origin === `${SCHEME}://${HOST}`) headers.origin = UPSTREAM;
  headers["x-launch-token"] = TOKEN;
  if (MODE === "jar" && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCK, path: u.pathname + u.search, method: request.method, headers }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (k === "set-cookie") {
          if (MODE === "jar") { for (const c of v) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); } }
          else for (const c of v) h.append(k, c);
        } else if (!["connection", "keep-alive", "transfer-encoding"].includes(k)) h.set(k, [].concat(v).join(", "));
      }
      const empty = [204, 304].includes(res.statusCode) || request.method === "HEAD";
      resolve(new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, headers: h }));
    });
    req.on("error", reject);
    if (request.body) Readable.fromWeb(request.body).pipe(req); else req.end();
  });
}

const raw = (opts, body) => new Promise((resolve) => {
  const r = http.request({ socketPath: SOCK, ...opts }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
  r.on("error", (e) => resolve(e.code)); r.end(body);
});

app.whenReady().then(async () => {
  const child = utilityProcess.fork(path.join(__dirname, "transport-server.mjs"), [], { env: { ...process.env, SOCK, TOKEN } });
  await new Promise((r) => child.once("message", r));
  protocol.handle(SCHEME, forward);

  const st = fs.statSync(SOCK), sd = fs.statSync(dir);
  out.socket = { path: SOCK, mode: (st.mode & 0o777).toString(8), dirMode: (sd.mode & 0o777).toString(8) };
  out.noTokenStatus = await raw({ path: "/api/whoami" });
  fs.chmodSync(SOCK, 0o000);
  out.connectWithSocketMode000 = await raw({ path: "/api/whoami", headers: { "x-launch-token": TOKEN } });
  fs.chmodSync(SOCK, 0o600);

  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.webContents.on("console-message", (e) => (out.console ??= []).push(e.message));
  await win.loadURL(`${SCHEME}://${HOST}/`);
  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const step = async (name, code) => { try { out[name] = await js(code); } catch (e) { out[name] = { FAILED: String(e) }; } };

  await step("page", `return { origin: location.origin, secure: isSecureContext, subtle: !!crypto.subtle, script: !!window.scriptLoaded,
    node: typeof require + "/" + typeof process, wasm: await WebAssembly.instantiate(new Uint8Array([0,97,115,109,1,0,0,0])).then(() => true, (e) => String(e)) }`);
  await step("login", `return await (await fetch("/api/login", { method: "POST", credentials: "same-origin" })).json()`);
  await step("whoami", `return { server: await (await fetch("/api/whoami", { credentials: "same-origin" })).json(), documentCookie: document.cookie }`);
  out.chromiumCookies = (await session.defaultSession.cookies.get({})).map((c) => `${c.name} domain=${c.domain} secure=${c.secure} httpOnly=${c.httpOnly}`);
  for (const mib of [8, 50]) {
    await step(`post${mib}MiB`, `const b = new Uint8Array(${mib} * 1024 * 1024); for (let i = 0; i < b.length; i += 4096) b[i] = i % 251;
      const want = [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
      const t = performance.now(); const r = await fetch("/api/upload", { method: "POST", body: b, headers: { "content-type": "application/octet-stream" } });
      const j = await r.json(); return { status: r.status, bytes: j.bytes, shaMatches: j.sha === want, ms: Math.round(performance.now() - t) }`);
  }
  await step("post51MiB_overCap", `const r = await fetch("/api/upload", { method: "POST", body: new Uint8Array(51 * 1024 * 1024) }); return r.status`);
  // A disk-backed File in a multipart form, as the web UI's import sends it.
  const zip = path.join(dir, "notes.zip");
  fs.writeFileSync(zip, randomBytes(8 * 1024 * 1024));
  try {
    const dbg = win.webContents.debugger; dbg.attach();
    const { root } = await dbg.sendCommand("DOM.getDocument");
    const { nodeId } = await dbg.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "#f" });
    await dbg.sendCommand("DOM.setFileInputFiles", { nodeId, files: [zip] }); dbg.detach();
    await step("multipartDiskFile8MiB", `const form = new FormData(); form.set("scope", "org"); form.set("file", document.querySelector("#f").files[0]);
      const r = await fetch("/api/import", { method: "POST", body: form }); return { status: r.status, ...(await r.json()) }`);
    if (out.multipartDiskFile8MiB.sha) out.multipartDiskFile8MiB.shaMatches = out.multipartDiskFile8MiB.sha === createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
  } catch (e) { out.multipartDiskFile8MiB = { FAILED: String(e) }; }
  await step("streamedResponse", `const t = performance.now(); const rd = (await fetch("/api/stream")).body.getReader(); const at = [];
    for (;;) { const { done, value } = await rd.read(); if (done) break; at.push(Math.round(performance.now() - t) + "ms:" + value.length + "B"); } return at`);
  await step("download20MiB", `return (await (await fetch("/api/download")).blob()).size`);
  await step("crossOriginFetchFromPage", `return await fetch("https://example.com/").then((r) => "allowed " + r.status, (e) => "blocked: " + e.message)`);
  await step("spaRoute", `history.pushState({}, "", "/notes/1"); return location.href`);
  await win.loadURL(`${SCHEME}://${HOST}/deep/route`);
  await step("reloadAfterNav", `return { href: location.href, title: document.title }`);
  await step("cookieAfterNav", `return (await (await fetch("/api/whoami")).json()).cookie`);

  // A page from another origin in the same session: can it make the handler act?
  const evil = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await evil.loadURL("data:text/html,<title>evil</title>");
  try { out.foreignFetch = await evil.webContents.executeJavaScript(`fetch("${SCHEME}://${HOST}/api/login?foreign=fetch", { method: "POST", mode: "no-cors" }).then((r) => "resolved type=" + r.type, (e) => "rejected: " + e.message)`); } catch (e) { out.foreignFetch = String(e); }
  try { await evil.webContents.executeJavaScript(`const f = document.createElement("form"); f.method = "POST"; f.action = "${SCHEME}://${HOST}/api/login?foreign=form"; document.body.append(f); f.submit(); new Promise((r) => setTimeout(r, 800))`); } catch (e) { out.foreignForm = String(e); }
  await new Promise((r) => setTimeout(r, 500));
  out.foreignWindowUrlAfterForm = evil.webContents.getURL();
  const pids = app.getAppMetrics().map((m) => m.pid);
  out.processes = app.getAppMetrics().map((m) => `${m.type}${m.name ? ":" + m.name : ""}`);
  let tcp = ""; try { tcp = execSync(`lsof -nP -iTCP -sTCP:LISTEN -a -p ${pids.join(",")}`).toString(); } catch { tcp = ""; }
  out.tcpListeners = tcp.trim() || "none";

  console.log(JSON.stringify(out, null, 1));
  child.kill(); fs.rmSync(dir, { recursive: true, force: true }); app.quit();
}).catch((e) => { console.error("FATAL", e); app.exit(1); });

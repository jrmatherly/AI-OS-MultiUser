// Serves a page under the plan's Task 16 CSP that runs hash-wasm Argon2id. ?csp=nowasm drops 'wasm-unsafe-eval' as a control.
import http from "node:http"; import { readFileSync } from "node:fs";
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const files = {
  "/": ["text/html", `<!doctype html><meta charset="utf-8"><title>argon</title><pre id="out">running</pre><script src="/argon2.js"></script><script src="/app.js"></script>`],
  "/argon2.js": ["text/javascript", readFileSync("node_modules/hash-wasm/dist/argon2.umd.min.js", "utf8")],
  "/app.js": ["text/javascript", `(async () => { const out = document.getElementById("out"); const r = [];
    try { for (let i = 0; i < 3; i++) { const t = performance.now();
      await hashwasm.argon2id({ password: "correct horse battery", salt: crypto.getRandomValues(new Uint8Array(16)), parallelism: 1, iterations: 3, memorySize: 65536, hashLength: 32, outputType: "binary" });
      r.push(Math.round(performance.now() - t)); } out.textContent = "OK ms " + r.join(","); }
    catch (e) { out.textContent = "ERR " + e.name + ": " + e.message; } })();`],
};
http.createServer((req, res) => { const u = new URL(req.url, "http://x"); const f = files[u.pathname]; if (!f) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", f[0]); res.setHeader("content-security-policy", u.searchParams.get("csp") === "nowasm" ? CSP.replace(" 'wasm-unsafe-eval'", "") : CSP); res.end(f[1]); }).listen(8799, "127.0.0.1", () => console.log("listening 8799"));

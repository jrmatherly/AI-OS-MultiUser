// Utility process: Hono on a Unix socket, guarded by a per-launch token.
import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

const { SOCK, TOKEN } = process.env;
const app = new Hono();
app.use(async (c, next) => {
  if (c.req.header("x-launch-token") !== TOKEN) return c.text("no token", 401);
  await next();
  c.header("content-security-policy",
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
});
app.use("/api/*", bodyLimit({ maxSize: 50 * 1024 * 1024 }));
app.get("/", (c) => c.html('<!doctype html><title>p</title><script src="/app.js"></script><input type="file" id="f">'));
app.get("/deep/route", (c) => c.html('<!doctype html><title>deep</title>'));
app.get("/app.js", (c) => c.body("window.scriptLoaded = true;", 200, { "content-type": "text/javascript" }));
const seen = (c) => ({ origin: c.req.header("origin") ?? null, host: c.req.header("host") ?? null, url: c.req.url, cookie: c.req.header("cookie") ?? null });
app.post("/api/login", (c) => {
  c.header("set-cookie", "sid=s3cret; Path=/; HttpOnly; SameSite=Lax", { append: true });
  c.header("set-cookie", "__Secure-sid2=x; Path=/; HttpOnly; Secure; SameSite=Lax", { append: true });
  c.header("set-cookie", "vis=1; Path=/; SameSite=Lax", { append: true });
  return c.json(seen(c));
});
app.get("/api/whoami", (c) => c.json(seen(c)));
app.post("/api/upload", async (c) => {
  const buf = Buffer.from(await c.req.arrayBuffer());
  return c.json({ bytes: buf.length, sha: createHash("sha256").update(buf).digest("hex"), type: c.req.header("content-type") });
});
app.post("/api/import", async (c) => {
  const form = await c.req.formData();
  const f = form.get("file");
  const buf = Buffer.from(await f.arrayBuffer());
  return c.json({ name: f.name, bytes: buf.length, sha: createHash("sha256").update(buf).digest("hex"), scope: form.get("scope") });
});
app.get("/api/stream", () => {
  let i = 0;
  return new Response(new ReadableStream({
    async pull(ctl) {
      if (i++ >= 5) return ctl.close();
      await new Promise((r) => setTimeout(r, 300));
      ctl.enqueue(new TextEncoder().encode(`chunk${i}\n`));
    },
  }), { headers: { "content-type": "text/plain" } });
});
app.get("/api/download", (c) => c.body(Buffer.alloc(20 * 1024 * 1024, 7), 200, { "content-type": "application/zip" }));

const server = createAdaptorServer({ fetch: app.fetch });
server.listen(SOCK, () => {
  chmodSync(SOCK, 0o600);
  process.parentPort.postMessage("ready");
});

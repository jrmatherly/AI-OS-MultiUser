// Run in the server's container, on stdin: `node --input-type=module - <turns as JSON> [chat id]`. Scripts the fake
// model, asks one question as the bootstrap administrator, and prints one line of JSON: how it ended and how long it took.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [turns, chat] = process.argv.slice(2);
const BASE = "http://127.0.0.1:8787";
const JAR = "/tmp/trial-cookie";
const headers = {
  origin: new URL(process.env.PUBLIC_URL).origin,
  "content-type": "application/json",
};
const secret = (name) =>
  readFileSync(`/run/secrets/bootstrap/${name}`, "utf8").trim();

const post = async (path, body) => {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res;
};
if (!existsSync(JAR)) {
  const password = secret("bootstrap_admin_password");
  const jar = new Map();
  const keep = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c);
      jar.set(name, value);
    }
    headers.cookie = [...jar].map((c) => c.join("=")).join("; ");
  };
  keep(
    await post("/api/auth/sign-in/email", {
      email: secret("bootstrap_admin_email"),
      password,
    }),
  );
  // An administrator made at deploy must choose a password before anything else.
  keep(
    await post("/api/auth/change-password", {
      currentPassword: password,
      newPassword: `${password}-changed`,
    }),
  );
  writeFileSync(JAR, headers.cookie, { mode: 0o600 });
}
headers.cookie = readFileSync(JAR, "utf8");

const scripted = await fetch(`${process.env.ASSISTANT_MODEL_BASE_URL}/__script`, {
  method: "POST",
  body: turns,
});
if (!scripted.ok) throw new Error(`the fake model answered ${scripted.status}`);

const prompt = `trial question ${crypto.randomUUID()}`;
const t0 = Date.now();
const since = () => Number(((Date.now() - t0) / 1000).toFixed(1));
const posted = await fetch(`${BASE}/api/assistant/turns`, {
  method: "POST",
  headers,
  body: JSON.stringify({ prompt, ...(chat && { chat }) }),
});
const body = await posted.json();
if (!posted.ok) {
  console.log(JSON.stringify({ status: posted.status, body }));
  process.exit(0);
}
const out = { chat: body.chat, texts: [] };
// An old chat's log is replayed first, so nothing counts until this question's own prompt.
let mine = false;
const res = await fetch(`${BASE}/api/assistant/chats/${body.chat}/events`, {
  headers,
  signal: AbortSignal.timeout(400_000),
});
let buffer = "";
read: for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
  buffer += chunk;
  const parts = buffer.split("\n\n");
  buffer = parts.pop();
  for (const part of parts) {
    const data = /^data: ?(.*)$/m.exec(part)?.[1];
    if (!data) continue;
    const event = JSON.parse(data);
    if (event.type === "prompt") mine = event.text === prompt;
    if (!mine) continue;
    if (event.type === "done" || event.type === "error") {
      out.ending = event.type === "done" ? "done" : event.code;
      break read;
    }
    if (event.type === "text") {
      out.firstText ??= since();
      out.texts.push(event.text);
    }
  }
}
out.total = since();
console.log(JSON.stringify(out));
process.exit(0);

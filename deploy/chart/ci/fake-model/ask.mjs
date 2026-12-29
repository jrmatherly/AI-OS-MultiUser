// The people of assistant-test.sh, run in the fake model's pod. Each keeps a cookie jar in /tmp.
//   ask.mjs setup                   the administrator's password on stdin: signs `owner` in, and invites m1, m2 and m3
//   ask.mjs get <person> <path>     prints the status
//   ask.mjs note <person>           writes a note of the organization and reads it back
//   ask.mjs script <turns>          what the fake model answers from now on, as JSON
//   ask.mjs begun                   waits until the fake model has been asked since the last script
//   ask.mjs ask <person> <question> [chat id]   asks, and prints how it ended and how long it took, as JSON.
//   ask.mjs schedule <administrator> <answer>   lets schedules run, makes one, runs it now, and prints how it ended and
//                                   whether what is stored is that answer, as JSON. Never the prompt or the answer
// A question is JSON: `turns` is a script to give first, `pad` adds that many bytes to the prompt.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const BASE = "http://aios.aios.svc.cluster.local";
const [command, person, ...rest] = process.argv.slice(2);
const jar = (who) => `/tmp/${who}.cookies`;

const call = (cookie, method, path, body, signal) =>
  fetch(BASE + path, {
    method,
    headers: {
      cookie,
      origin: "https://aios.example.com",
      // As an ingress controller that serves HTTPS sends them.
      "x-forwarded-proto": "https",
      "x-forwarded-for": "192.0.2.1",
      "content-type": "application/json",
    },
    body: body && JSON.stringify(body),
    signal,
  });
const must = async (what, res) => {
  if (!res.ok) throw new Error(`${what} answered ${res.status}`);
  return res;
};
const keep = (who, cookie, res) => {
  const jarred = new Map(cookie.split("; ").map((c) => c.split(/=(.*)/s, 2)));
  for (const c of res.headers.getSetCookie()) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(c);
    jarred.set(name, value);
  }
  jarred.delete("");
  const kept = [...jarred].map((c) => c.join("=")).join("; ");
  writeFileSync(jar(who), kept, { mode: 0o600 });
  return kept;
};
const as = (who) => readFileSync(jar(who), "utf8");
const model = (method, body) =>
  fetch("http://127.0.0.1:8081", { method, body });

const commands = {
  async setup() {
    const password = readFileSync(0, "utf8");
    let owner = keep(
      "owner",
      "",
      await must(
        "sign-in",
        await call("", "POST", "/api/auth/sign-in/email", {
          email: "owner@example.com",
          password,
        }),
      ),
    );
    // An administrator made at deploy must choose a password before anything else.
    owner = keep(
      "owner",
      owner,
      await must(
        "change-password",
        await call(owner, "POST", "/api/auth/change-password", {
          currentPassword: password,
          newPassword: randomBytes(24).toString("hex"),
        }),
      ),
    );
    for (const who of ["m1", "m2", "m3"]) {
      const invited = await must(
        "invite",
        await call(owner, "POST", "/api/admin/invites", {
          email: `${who}@example.com`,
          role: "member",
        }),
      );
      const { id } = await invited.json();
      const body = { name: who, password: randomBytes(24).toString("hex") };
      keep(
        who,
        "",
        await must("accept", await call("", "POST", `/api/invite/${id}`, body)),
      );
    }
  },
  async get(path) {
    console.log((await call(as(person), "GET", path)).status);
  },
  async note() {
    const body = `kept while the gateway is away ${crypto.randomUUID()}`;
    const made = await must(
      "a new note",
      await call(as(person), "POST", "/api/notes", {
        scope: "org",
        path: `trial/${crypto.randomUUID()}.md`,
        title: "Trial",
        body,
      }),
    );
    const { id } = await made.json();
    const read = await must(
      "the note",
      await call(as(person), "GET", `/api/notes/${id}`),
    );
    if (!(await read.text()).includes(body)) throw new Error("not that note");
  },
  async script() {
    await must("the script", await model("POST", person));
  },
  async begun() {
    const until = Date.now() + 60_000;
    while ((await (await model("GET")).text()) === "0") {
      if (Date.now() > until) throw new Error("the model was not asked");
      await new Promise((r) => setTimeout(r, 200));
    }
  },
  async schedule(answer) {
    const cookie = as(person);
    const api = async (what, method, path, body) =>
      must(what, await call(cookie, method, path, body));
    const now = await api("the settings", "GET", "/api/admin/schedules");
    const { settings: was } = await now.json();
    await api("new settings", "PUT", "/api/admin/schedules/settings", {
      stopped: false,
      monthLimit: 1_000_000,
      runLimit: 1_000_000,
      keepDays: 1,
      was,
    });
    const made = await api("a new schedule", "POST", "/api/schedules", {
      name: "Trial",
      prompt: `trial schedule ${crypto.randomUUID()}`,
      mail: false,
      personal: false,
      // An hour ago, so it is not due again while the test runs.
      at: new Date(Date.now() - 3_600_000).toISOString().slice(11, 16),
      days: [1, 2, 3, 4, 5, 6, 7],
      zone: "UTC",
    });
    const { id } = await made.json();
    await model("POST", JSON.stringify([{ text: answer }]));
    const started = await api("run now", "POST", `/api/schedules/${id}/run`);
    const { run } = await started.json();
    const until = Date.now() + 180_000;
    for (;;) {
      const listed = await api("the list", "GET", "/api/schedules");
      const { outcome, reason } = (await listed.json()).runs.find(
        (r) => r.id === run,
      );
      if (outcome === "done") {
        const path = `/api/schedules/runs/${run}`;
        const read = await api("the answer", "GET", path);
        return { outcome, same: (await read.json()).answer === answer };
      }
      if (outcome) return { outcome, reason };
      if (Date.now() > until) return { outcome: "STILL GOING" };
      await new Promise((r) => setTimeout(r, 500));
    }
  },
  async ask(question, chat) {
    const { turns, pad = 0 } = JSON.parse(question);
    if (turns) await model("POST", JSON.stringify(turns));
    const cookie = as(person);
    const prompt = `trial question ${crypto.randomUUID()} ${"word ".repeat(pad / 5)}`;
    const t0 = performance.now();
    const since = () => Math.round(performance.now() - t0) / 1000;
    const posted = await call(cookie, "POST", "/api/assistant/turns", {
      prompt,
      ...(chat && { chat }),
    });
    const body = await posted.json();
    if (!posted.ok) return { ending: `${posted.status}`, body, texts: [] };
    const out = { chat: body.chat, texts: [], skills: [] };
    const res = await call(
      cookie,
      "GET",
      `/api/assistant/chats/${body.chat}/events`,
      undefined,
      AbortSignal.timeout(400_000),
    );
    // The conversation may already be gone.
    if (!res.ok) return { ...out, ending: `${res.status}` };
    // An old chat's log is replayed first, so nothing counts until this question's own prompt.
    let mine = false;
    let buffer = "";
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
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
          const ending = event.type === "done" ? "done" : event.code;
          return { ...out, ending, total: since() };
        }
        if (event.type === "skill") out.skills.push(event.ok && event.name);
        if (event.type === "text") {
          out.firstText ??= since();
          // The long conversation's answers are not worth a page of log each.
          out.texts.push(event.text.slice(0, 100));
        }
      }
    }
    return { ...out, ending: "CUT", total: since() };
  },
};
const out = await commands[command](...rest);
if (out) console.log(JSON.stringify(out));
process.exit(0);

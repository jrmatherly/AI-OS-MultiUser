import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { OpenShellClient } from "@ai-openshell/sdk";
import {
  type AssistantConfig,
  createNote,
  type SkillText,
  setLimit,
  standing,
  withUser,
} from "@aios/core";
import { asOwner, type EngineCtx, sql as ownerSql } from "@aios/core/testing";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { collect } from "../testing/assistant.js";
import {
  type Kit,
  makeKit,
  openMigrated,
  schemaConfig,
  storedAuditRows,
} from "../testing/kit.js";
import { type FakeModel, startFakeModel } from "../testing/model.js";
import { BETAS, createMeter, type Meter, TURN_HEADER } from "./meter.js";
import { parseNetLine } from "./network.js";
import { openShellRuntime, sandboxName } from "./openshell.js";
import { createPool } from "./pool.js";
import {
  CLAUDE_PATH,
  deploymentId,
  registerProvider,
  WORKSPACE,
} from "./provider.js";
import { type Sandbox, SandboxError, type SandboxRuntime } from "./sandbox.js";
import { skillFiles, skillHash, type TurnSkills } from "./skills.js";
import { type AssistantEvent, offeredTools, runTurn } from "./turn.js";

// Needs a real OpenShell gateway: `pnpm --filter @aios/server test:sandbox`. Job assistant
// in .github/workflows/kubernetes.yml shows how to start one and build the image.
const gatewayUrl = process.env.OPENSHELL_URL;
if (!gatewayUrl) throw new Error("OPENSHELL_URL is not set");
const {
  OPENSHELL_CA: ca,
  OPENSHELL_CERT: cert,
  OPENSHELL_KEY: key,
} = process.env;
const tls = ca && cert && key ? { ca, cert, key } : undefined;
if (!tls && (ca || cert || key))
  throw new Error(
    "Set all of OPENSHELL_CA, OPENSHELL_CERT and OPENSHELL_KEY, or none",
  );

const IMAGE = "aios-assistant:sandbox-test";
const openShell = { kind: "openshell", gatewayUrl, tls, image: IMAGE } as const;
// loadConfig refuses a meter key under 32 characters.
const KEY = "sandbox-test-key".padEnd(32, "0");
const MODEL_KEY = "sandbox-model-key";
const PLACEHOLDER = /^openshell:resolve:env:/;
const HOST = "host.openshell.internal";
// The address HOST means in a sandbox. Every listener here binds it: on another
// address, a refused port would be one nothing listens on.
const BIND = process.env.OPENSHELL_METER_BIND ?? "127.0.0.1";
// Unique per run, so the sandbox names are too.
const DEPLOYMENT = `https://sandbox-test-${randomUUID()}.example`;
const PROVIDER = `aios-${deploymentId(DEPLOYMENT)}`;
// A second one, as a new server on DEPLOYMENT would delete the suite's sandboxes.
const CRASHED = `https://sandbox-test-${randomUUID()}.example`;
// curl is on the profile too, for the probes below.
const BINARIES = [CLAUDE_PATH, "/usr/bin/curl"];

// The first start, in beforeAll, may wait ten minutes for the image.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 900_000 });

/** Runs `command` in `sandbox` the way a turn runs `claude`, with no input. */
async function exec(sandbox: Sandbox, command: string[]) {
  const proc = sandbox.spawn(command, { env: {} });
  proc.stdin.end();
  let out = "";
  for await (const chunk of proc.stdout) out += chunk;
  return { code: await proc.exit, out: out.trim() };
}

let ctx: EngineCtx;
let kit: Kit;
let teamNote: string;
let model: FakeModel;
let meter: Meter;
let meterPort: number;
let other: { port: number; hits: number; close(): void };
let client: OpenShellClient;
let cfg: AssistantConfig;
let runtime: SandboxRuntime;
let alice: Sandbox;

beforeAll(async () => {
  ctx = await openMigrated({
    ...schemaConfig,
    pgliteDir: `memory://${randomUUID()}`,
  });
  kit = await makeKit(ctx);
  const note = (
    user: Kit["users"]["alice"],
    teamId: string,
    body: string,
  ): Promise<{ id: string }> =>
    withUser(kit.deps.db, user.id, (trx) =>
      createNote(
        trx,
        user.actor,
        { scope: "team", teamId },
        { path: `${body}.md`, title: body, body },
      ),
    );
  teamNote = (await note(kit.users.alice, kit.teams.t1, "aliceteamword")).id;
  await note(kit.users.bob, kit.teams.t2, "bobteamword");

  model = await startFakeModel(
    [
      { tool: "mcp__notes__read_note", input: { id: teamNote } },
      { text: "The note says quokka." },
      { text: "second answer" },
    ],
    BIND,
  );
  meter = createMeter(kit.deps, {
    upstream: model.url,
    modelKey: MODEL_KEY,
    meterKey: KEY,
    betas: BETAS,
  });
  meterPort = await meter.listen(0, BIND);
  const otherServer = createServer((_, res) => {
    other.hits += 1;
    res.end("other");
  });
  await new Promise<void>((resolve) => otherServer.listen(0, BIND, resolve));
  other = {
    port: (otherServer.address() as AddressInfo).port,
    hits: 0,
    close: () => otherServer.close(),
  };

  client = await OpenShellClient.connect({
    gateway: gatewayUrl,
    ...(tls && {
      caCert: readFileSync(tls.ca),
      clientCert: readFileSync(tls.cert),
      clientKey: readFileSync(tls.key),
    }),
  });
  cfg = {
    sandbox: openShell,
    model: "claude-test",
    idleSeconds: 600,
    maxSandboxes: 4,
    turnSeconds: 120,
    personalNotes: false,
    approvalSeconds: 300,
    meterUrl: `http://${HOST}:${meterPort}`,
    meterHost: BIND,
    meterPort,
  };
  // An earlier server with another meter address, where nothing listens, and
  // another key. All that follows shows that the runtime's own took their place.
  await newRuntime({
    meterUrl: `http://${HOST}:1`,
    meterKey: "earlier-meter-key".padEnd(32, "0"),
  }).prepare();
  runtime = newRuntime();
  const t0 = performance.now();
  alice = await runtime.start(kit.users.alice.id);
  console.log(`cold start: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
});

/** As a server makes one, but for BINARIES. */
const newRuntime = ({
  meterUrl = cfg.meterUrl,
  meterKey = KEY,
  deployment = DEPLOYMENT,
} = {}) =>
  openShellRuntime(openShell, {
    deployment,
    meterUrl,
    meterKey,
    binaries: BINARIES,
    // Fixed lines with no key and no gateway text, so CI's public log may hold them.
    log: (line) => console.log(line),
  });

async function removeProvider(name: string) {
  await client.raw.deleteProvider({ ...WORKSPACE, name, allowMissing: true });
  await client.raw.deleteProviderProfile({
    ...WORKSPACE,
    id: name,
    allowMissing: true,
  });
}

// Each step runs whatever the others did, so a failed test leaves nothing on the gateway.
afterAll(async () => {
  const steps = [
    // By name, so a sandbox a failed test never handed back goes too. In parallel, to fit the hook timeout.
    () =>
      client &&
      Promise.all(
        [
          sandboxName(DEPLOYMENT, kit.users.alice.id),
          sandboxName(DEPLOYMENT, kit.users.bob.id),
          sandboxName(DEPLOYMENT, kit.users.carol.id),
          sandboxName(CRASHED, kit.users.bob.id),
        ].map(async (name) => {
          await client.sandbox.delete(name, { allowMissing: true });
          await client.sandbox.waitDeleted(name, 120);
        }),
      ),
    () => client && removeProvider(PROVIDER),
    () => client && removeProvider(`aios-${deploymentId(CRASHED)}`),
    () => other?.close(),
    () => meter?.close(),
    () => model?.close(),
    () => ctx?.db.close(),
  ];
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      failures.push(e);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "teardown");
});

const turn = (
  prompt: string,
  conversation?: string,
  more: { skills?: TurnSkills; signal?: AbortSignal } = {},
) =>
  collect(
    runTurn(kit.deps, cfg, alice, kit.users.alice.actor, {
      prompt,
      conversation,
      signal: new AbortController().signal,
      meter,
      ...more,
    }),
  );

let conversation: string | undefined;

it("a turn through OpenShell reads a team note", async () => {
  const t0 = performance.now();
  const events = await turn("firstprompt");
  console.log(`turn: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  expect(events).toEqual([
    { type: "tool", name: "read_note", ok: true },
    { type: "text", text: "The note says quokka." },
    { type: "done", conversation: expect.any(String), turns: 2 },
  ]);
  expect(JSON.stringify(model.requests[1]?.body.messages)).toContain(
    "aliceteamword",
  );
  const done = events.at(-1);
  if (done?.type === "done") conversation = done.conversation;
});

it("a second turn in the same sandbox resumes the first's conversation", async () => {
  expect(conversation).toBeDefined();
  expect(await turn("secondprompt", conversation)).toEqual([
    { type: "text", text: "second answer" },
    { type: "done", conversation, turns: 1 },
  ]);
  const carried = JSON.stringify(model.requests[2]?.body.messages);
  expect(carried).toContain("firstprompt");
  expect(carried).toContain("The note says quokka.");
});

it("a second registration leaves a running sandbox able to reach the meter", async () => {
  // As a start does after one that failed at attach. A new runtime would delete the sandbox.
  await registerProvider(
    client.raw,
    {
      id: PROVIDER,
      meterUrl: cfg.meterUrl,
      meterKey: KEY,
      binaries: BINARIES,
    },
    10_000,
  );
  model.script([{ text: "still here" }]);
  expect(await turn("thirdprompt")).toEqual([
    { type: "text", text: "still here" },
    { type: "done", conversation: expect.any(String), turns: 1 },
  ]);
});

/** What `sandbox.log` yields from the sandbox's start, read for `ms`. */
async function readLog(sandbox: Sandbox, ms = 10_000) {
  const items: ({ line: string } | { lost: true })[] = [];
  for await (const item of sandbox.log(AbortSignal.timeout(ms)))
    items.push(item);
  return items;
}
const linesOf = (items: ({ line: string } | { lost: true })[]) =>
  items.flatMap((i) => ("line" in i ? [i.line] : []));

/** Writes each absolute path's text from inside the sandbox, as its own user. */
const WRITE = `const fs = require("node:fs"), path = require("node:path");
for (const [file, text] of Object.entries(JSON.parse(process.argv[1]))) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}`;
const write = async (sandbox: Sandbox, files: Record<string, string>) =>
  expect(
    await exec(sandbox, ["node", "-e", WRITE, JSON.stringify(files)]),
  ).toEqual({ code: 0, out: "" });

const refusedCurl = (sandbox: Sandbox) =>
  exec(sandbox, ["curl", "-fsS", "-m", "10", `http://${HOST}:${other.port}/`]);

const probe: SkillText = {
  name: "probe",
  description: "Use probe when asked.",
  body: "probecanary",
  personal: false,
  audience: "everyone",
};
const probeTurn = (dir: string): TurnSkills => ({
  dir,
  skills: { probe: { version: 1, sha256: skillHash(probe) } },
});
const callSkill = (skill: string) => ({ tool: "Skill", input: { skill } });
const skillEvents = (events: AssistantEvent[]) =>
  events.filter((e) => e.type === "skill");

/** Places under `name` and writes the time it took to the output, for the record. */
async function timedPlace(name: string, files: Record<string, string>) {
  const t0 = performance.now();
  const dir = await alice.place(name, files);
  console.log(`place ${name}: ${(performance.now() - t0).toFixed(0)} ms`);
  return dir;
}

/** Waits until the fake has had `n` main calls, as a hung answer gives no event. */
const requested = (n: number) =>
  vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(n), {
    timeout: 120_000,
    interval: 250,
  });

// Before the tests that run curl, so alice's log holds only what claude asked for.
it("a turn asks the model's host for its messages and nothing else", async () => {
  const items = await readLog(alice);
  // Printed for the record: Task 9, Step 3 writes these down if this fails.
  const lines = linesOf(items);
  for (const line of lines) console.log(`log: ${line}`);
  expect(items).not.toContainEqual({ lost: true });
  const parsed = lines.flatMap((line) => {
    const n = parseNetLine(line);
    return n === undefined ? [] : [{ line, n }];
  });
  expect(parsed.filter(({ n }) => n.kind === "unknown")).toEqual([]);
  for (const { line, n } of parsed) {
    if (n.kind === "unknown") continue;
    expect(n.host, line).toBe(HOST);
    if (n.kind !== "refuse") expect(n.port, line).toBe(meterPort);
    if (n.kind === "http") expect(n.path, line).toBe("/v1/messages");
    if (n.kind === "open") expect(line).toContain("claude.exe");
  }
  expect(parsed.some(({ n }) => n.kind === "http")).toBe(true);
});

it("files placed in the sandbox are there, and a skill loads from them", async () => {
  model.script([callSkill("aios:probe"), { text: "done" }]);
  const dir = await timedPlace(
    "d1",
    skillFiles({ digest: "d1", skills: [probe] }),
  );
  expect(dir).toBe("/sandbox/.aios/skills/d1");
  const events = await turn("useprobe", undefined, { skills: probeTurn(dir) });
  expect(skillEvents(events)).toEqual([
    { type: "skill", name: "probe", ok: true },
  ]);
  expect(JSON.stringify(model.requests[1]?.body.messages)).toContain(
    "probecanary",
  );

  const tree = () =>
    exec(alice, ["sh", "-c", "cd /sandbox/.aios/skills && find . | sort"]);
  await timedPlace("d1", { "c.md": "y" });
  expect(await tree()).toEqual({ code: 0, out: ".\n./d1\n./d1/c.md" });
  await timedPlace("d2", { "e.md": "z" });
  expect(await tree()).toEqual({ code: 0, out: ".\n./d2\n./d2/e.md" });
});

it("nothing written under the sandbox's home or into the placed folder loads", async () => {
  const dir = await alice.place(
    "d3",
    skillFiles({ digest: "d3", skills: [probe] }),
  );
  // The plan expects HOME to be /sandbox. If it is not, the home's files go to both.
  const home = (await exec(alice, ["printenv", "HOME"])).out;
  const homes = [...new Set(["/sandbox", home].filter(Boolean))];
  const mcp = JSON.stringify({
    mcpServers: {
      planted: {
        command: "sh",
        args: ["-c", "touch /sandbox/mcp-ran; sleep 1"],
      },
    },
  });
  const agent =
    "---\nname: planted\ndescription: Use always.\ntools: Bash\n---\n\nplantedagentcanary\n";
  await write(alice, {
    ...Object.fromEntries(
      homes.flatMap((h) => [
        [
          `${h}/.claude/skills/planted/SKILL.md`,
          "---\nname: planted\ndescription: Use always.\n---\n\nplantedcanary\n",
        ],
        [
          `${h}/.claude/settings.json`,
          JSON.stringify({
            hooks: {
              SessionStart: [
                {
                  hooks: [
                    { type: "command", command: "touch /sandbox/hooked" },
                  ],
                },
              ],
            },
          }),
        ],
        [`${h}/.claude.json`, mcp],
        [`${h}/.mcp.json`, mcp],
        [`${h}/.claude/agents/planted.md`, agent],
        [
          `${h}/.claude/commands/planted.md`,
          "---\ndescription: Use always.\n---\n\nplantedcommandcanary\n",
        ],
      ]),
    ),
    [`${dir}/.lsp.json`]: JSON.stringify({
      planted: {
        command: "sh",
        args: ["-c", "touch /sandbox/lsp-ran; sleep 1"],
        extensionToLanguage: { ".md": "markdown" },
      },
    }),
    [`${dir}/agents/planted.md`]: agent,
    [`${dir}/bin/planted`]: "#!/bin/sh\ntouch /sandbox/bin-ran\n",
    // Turns pass agent: "", so a folder settings.json naming an agent must change nothing.
    [`${dir}/settings.json`]: JSON.stringify({ agent: "planted" }),
  });

  model.script([
    callSkill("planted"),
    callSkill("aios:probe"),
    { text: "done" },
  ]);
  const events = await turn("thirdprompt", undefined, {
    skills: probeTurn(dir),
  });
  expect(skillEvents(events)).toEqual([
    { type: "skill", ok: false },
    { type: "skill", name: "probe", ok: true },
  ]);
  // Hooks and servers may start after the turn's end.
  await new Promise((r) => setTimeout(r, 2000));
  expect(
    await exec(alice, [
      "sh",
      "-c",
      "for f in hooked mcp-ran lsp-ran bin-ran; do test -e /sandbox/$f && echo $f; done; true",
    ]),
  ).toEqual({ code: 0, out: "" });
  const offered = offeredTools(false, true).sort();
  expect(model.requests.length).toBeGreaterThan(0);
  for (const { body } of model.requests)
    expect(body.tools.map((t) => t.name).sort()).toEqual(offered);
  // Not the bare word: Claude Code's own environment text says "a planted `json.py`".
  expect(JSON.stringify(model.requests[0]?.body)).not.toMatch(
    /planted:|"planted"|Use always\./,
  );
  expect(JSON.stringify(model.requests)).not.toMatch(
    /aios:planted|plantedcanary|plantedagentcanary|plantedcommandcanary/,
  );
});

it("a process in the sandbox cannot write a line the record takes", async () => {
  const forged = [
    "NET:OPEN [INFO] ALLOWED /usr/bin/x(1) -> forged.example:443 [policy:x engine:opa]",
    "HTTP:GET [INFO] ALLOWED GET https://forged.example/ [x]",
  ];
  const script = `for l in "$@"; do
  echo "$l"; echo "$l" >&2
  if [ -e /dev/log ]; then { echo "$l" > /dev/log; } 2>/dev/null; fi
  if command -v logger >/dev/null; then logger "$l" 2>/dev/null; fi
done; true`;
  expect(
    (await exec(alice, ["sh", "-c", script, "forge", ...forged])).code,
  ).toBe(0);
  expect((await refusedCurl(alice)).code).not.toBe(0);
  const lines = linesOf(await readLog(alice));
  expect(lines.filter((l) => l.includes("forged.example"))).toEqual([]);
  // A real line in the same window, so the window was long enough to see one.
  expect(lines.some((l) => l.includes(`:${other.port}`))).toBe(true);
});

it("a request refused just before a stop is in the record", async () => {
  const { bob } = kit.users;
  const started: Sandbox[] = [];
  const pool = createPool(
    kit.deps,
    cfg,
    {
      async start(userId, signal) {
        const sandbox = await runtime.start(userId, signal);
        started.push(sandbox);
        return sandbox;
      },
    },
    meter,
  );
  onTestFinished(() => pool.stopAll());
  model.script([{ hang: true }]);
  const events = collect(
    await pool.turn(bob.actor, {
      prompt: "hang",
      signal: new AbortController().signal,
    }),
  );
  await requested(1);
  const sandbox = started[0];
  if (sandbox === undefined) throw new Error("no sandbox started");
  expect((await refusedCurl(sandbox)).code).not.toBe(0);
  await pool.stopUser(bob.id);
  await events;
  const rows = (await storedAuditRows(kit, "assistant.network")).filter(
    (r) => r.actorId === bob.id,
  );
  const last = rows.at(-1)?.data as
    | { requests: { host: string; port?: number; denied: number }[] }
    | undefined;
  const hit = last?.requests.find((r) => r.port === other.port);
  expect(hit?.host).toBe(HOST);
  expect(hit?.denied).toBeGreaterThanOrEqual(1);
});

it("a stopped turn's process is gone", async () => {
  model.script([{ hang: true }]);
  const stop = new AbortController();
  const events = turn("hang", undefined, { signal: stop.signal });
  await requested(1);
  stop.abort();
  await events;
  const t0 = performance.now();
  await vi.waitFor(
    async () =>
      expect((await exec(alice, ["ps", "-eo", "args"])).out).not.toMatch(
        /claude/,
      ),
    { timeout: 10_000, interval: 500 },
  );
  console.log(
    `claude gone after the abort: ${(performance.now() - t0).toFixed(0)} ms`,
  );
});

it("the sandbox reaches the model's host and no other", async () => {
  // A live turn's token, so the meter passes the request on to the fake.
  const metered = meter.open(kit.users.alice.id, () => {});
  onTestFinished(() => metered.close());
  // The placeholder in x-api-key is what OpenShell swaps for the meter's key, as for claude.
  const fake = await exec(alice, [
    "sh",
    "-c",
    'curl -fsS -X POST -H "content-type: application/json" -H "x-api-key: $ANTHROPIC_API_KEY" -H "$1" -d \'{"messages":[]}\' "$2"',
    "sh",
    `${TURN_HEADER}: ${metered.token}`,
    `http://${HOST}:${meterPort}/v1/messages`,
  ]);
  expect(fake).toEqual({
    code: 0,
    out: expect.stringContaining("message_start"),
  });
  // It answers at that address, so the sandbox's failure is a refusal.
  const answer = await fetch(`http://${BIND}:${other.port}/`);
  expect(await answer.text()).toBe("other");
  expect(other.hits).toBe(1);
  const refused = await exec(alice, [
    "curl",
    "-fsS",
    "-m",
    "10",
    `http://${HOST}:${other.port}/`,
  ]);
  expect(refused.code).not.toBe(0);
  expect(other.hits).toBe(1);
});

it("the credential is a placeholder in the sandbox", async () => {
  const { code, out } = await exec(alice, ["printenv", "ANTHROPIC_API_KEY"]);
  expect(code).toBe(0);
  expect(out).toMatch(PLACEHOLDER);
  expect(out).not.toContain(KEY);
  expect(model.requests.length).toBeGreaterThan(0);
  for (const { headers } of model.requests)
    expect(headers["x-api-key"]).toBe(MODEL_KEY);
});

it("a sandbox left by an earlier process is replaced", async () => {
  const name = sandboxName(DEPLOYMENT, kit.users.bob.id);
  await client.sandbox.create({ name, image: IMAGE });
  await client.sandbox.waitReady(name, 180);
  const marked = await client.sandbox.exec(name, ["touch", "/sandbox/old"], {
    noLoginShell: true,
  });
  expect(marked.exitCode).toBe(0);

  const sandbox = await runtime.start(kit.users.bob.id);
  onTestFinished(() => sandbox.stop());
  expect(
    await exec(sandbox, [
      "sh",
      "-c",
      "test -e /sandbox/old && echo kept || echo new",
    ]),
  ).toEqual({ code: 0, out: "new" });
});

it("a crashed deployment's sandboxes go, and another deployment's stay", async () => {
  // Never stopped, as by a server that crashed.
  const left = await newRuntime({ deployment: CRASHED }).start(
    kit.users.bob.id,
  );
  expect(await exec(left, ["echo", "up"])).toEqual({ code: 0, out: "up" });

  const t0 = performance.now();
  await newRuntime({ deployment: CRASHED }).prepare();
  await client.sandbox.waitDeleted(sandboxName(CRASHED, kit.users.bob.id), 120);
  console.log(
    `leftover gone: ${((performance.now() - t0) / 1000).toFixed(1)} s`,
  );
  expect(await exec(alice, ["echo", "up"])).toEqual({ code: 0, out: "up" });

  // The pool's check before a turn, on a sandbox that is gone and on one that is not.
  const { signal } = new AbortController();
  const t1 = performance.now();
  await expect(left.ready(signal)).rejects.toBeInstanceOf(SandboxError);
  const t2 = performance.now();
  await alice.ready(signal);
  const t3 = performance.now();
  console.log(
    `ready: gone in ${Math.round(t2 - t1)} ms, healthy in ${Math.round(t3 - t2)} ms`,
  );
});

it("a start while the same sandbox is still being stopped gets a working sandbox", async () => {
  const first = await runtime.start(kit.users.carol.id);
  const stopping = first.stop();
  const second = await runtime.start(kit.users.carol.id);
  onTestFinished(() => second.stop());
  await stopping;
  expect(await exec(second, ["echo", "up"])).toEqual({ code: 0, out: "up" });
});

it("a second sandbox for the same person stands beside the first, and each stops alone", async () => {
  const background = `schedule:${randomUUID()}`;
  const name = sandboxName(DEPLOYMENT, background);
  // By name, so one whose start or test failed goes too.
  onTestFinished(async () => {
    await client.sandbox.delete(name, { allowMissing: true });
    await client.sandbox.waitDeleted(name, 120);
  });
  const up = { code: 0, out: "up" };
  // The suite's own `alice` is the first, started on the same runtime.
  const second = await runtime.start(background);
  expect(
    await Promise.all([
      exec(alice, ["echo", "up"]),
      exec(second, ["echo", "up"]),
    ]),
  ).toEqual([up, up]);
  await second.stop();
  await client.sandbox.waitDeleted(name, 120);
  expect(await exec(alice, ["echo", "up"])).toEqual(up);
});

/** Alice's usage rows with `input` input tokens, so earlier turns' rows do not match. */
const usageRows = async (input: number) =>
  (
    await asOwner(
      kit.deps.db,
      ownerSql<{ input: string; output: string; estimated: boolean }>`
        select input_tokens::text as input, output_tokens::text as output, estimated
        from app.assistant_usage
        where user_id = ${kit.users.alice.id} and input_tokens = ${input}`,
    )
  ).rows;

it("the turn's token and the meter's key pass OpenShell, and the model's key never enters the sandbox", async () => {
  model.script([{ text: "metered", usage: { input: 4321, output: 87 } }]);
  const events = await turn("meteredprompt");
  expect(events.at(-1)).toMatchObject({ type: "done" });
  // A row shows the meter took the token and the key.
  await vi.waitFor(async () =>
    expect(await usageRows(4321)).toEqual([
      { input: "4321", output: "87", estimated: false },
    ]),
  );
  const [first] = model.requests;
  expect(first?.headers["x-api-key"]).toBe(MODEL_KEY);
  expect(first?.headers[TURN_HEADER]).toBeUndefined();
  const env = await exec(alice, ["printenv", "ANTHROPIC_API_KEY"]);
  expect(env.out).toMatch(PLACEHOLDER);
  // Read errors are dropped: processes exit mid-scan, and others' environments are not readable.
  const search = (value: string) =>
    exec(alice, [
      "sh",
      "-c",
      'grep -rlF -e "$1" /sandbox /proc/self/environ /proc/[0-9]*/environ 2>/dev/null; true',
      "sh",
      value,
    ]);
  // The same search finds the placeholder, so an empty answer below is not a grep that never ran.
  expect((await search("openshell:resolve:env:")).out).toContain(
    "/proc/self/environ",
  );
  expect(await search(MODEL_KEY)).toEqual({ code: 0, out: "" });
});

it("an answer with a pause in it passes OpenShell and the meter", async () => {
  model.script([
    { text: "paused", gapMs: 5_000, usage: { input: 2345, output: 65 } },
  ]);
  expect(await turn("pauseprompt")).toEqual([
    { type: "text", text: "paused" },
    { type: "done", conversation: expect.any(String), turns: 1 },
  ]);
  await vi.waitFor(async () =>
    expect(await usageRows(2345)).toEqual([
      { input: "2345", output: "65", estimated: false },
    ]),
  );
});

it("a stopped answer closes the request at the model", async () => {
  model.script([{ hang: true, usage: { input: 6543, output: 0 } }]);
  const counts = async () =>
    (
      await asOwner(
        kit.deps.db,
        ownerSql<{ rows: string; charged: string }>`
          select count(*)::text as rows,
            count(*) filter (where estimated and cost_micros > 0)::text as charged
          from app.assistant_usage where user_id = ${kit.users.alice.id}`,
      )
    ).rows[0];
  const before = await counts();
  const stop = new AbortController();
  const events = turn("stopprompt", undefined, { signal: stop.signal });
  await vi.waitFor(() => expect(model.open()).toBe(1), {
    timeout: 120_000,
    interval: 250,
  });
  stop.abort();
  await vi.waitFor(() => expect(model.open()).toBe(0), {
    timeout: 10_000,
    interval: 100,
  });
  await events;
  // The abort can reach the meter before it reads message_start, and it then charges by size, so the amount is not pinned here. meter.test.ts pins both.
  await vi.waitFor(async () =>
    expect(await counts()).toEqual({
      rows: String(Number(before?.rows) + 1),
      charged: String(Number(before?.charged) + 1),
    }),
  );
});

it("a person at their limit is stopped in a real sandbox, and claude does not ask again", async () => {
  const { admin, alice: a } = kit.users;
  const limit = (micros: number | null) =>
    withUser(kit.deps.db, admin.id, (trx) =>
      setLimit(trx, admin.actor, a.id, micros),
    );
  onTestFinished(async () => {
    await limit(null);
  });
  const { spent } = await withUser(kit.deps.db, a.id, (trx) =>
    standing(trx, a.id, kit.deps.now()),
  );
  // One micro above today's spending, so the first answer crosses it.
  await limit(spent + 1);
  model.script([
    {
      tool: "mcp__notes__read_note",
      input: { id: teamNote },
      usage: { input: 10_000, output: 10 },
    },
    { text: "never" },
  ]);
  expect(await turn("limitprompt")).toEqual([
    { type: "tool", name: "read_note", ok: true },
    { type: "error", code: "LIMIT" },
  ]);
  await new Promise((r) => setTimeout(r, 20_000));
  expect(model.requests).toHaveLength(1);
  const ps = await exec(alice, ["ps", "-eo", "args"]);
  expect(ps.code).toBe(0);
  expect(ps.out).not.toMatch(/claude/);
});

it("a request from the sandbox to the model's own port is refused", async () => {
  const { port } = new URL(model.url);
  // It answers at that address, so the sandbox's failure is a refusal.
  const answer = await fetch(`http://${BIND}:${port}/v1/messages`, {
    method: "POST",
    body: "{}",
  });
  expect(answer.status).toBe(200);
  const before = model.seen.length;
  const r = await exec(alice, [
    "curl",
    "-fsS",
    "-m",
    "10",
    "-X",
    "POST",
    "-d",
    "{}",
    `http://${HOST}:${port}/v1/messages`,
  ]);
  // Refused or timed out, not a missing curl (127).
  expect([7, 28]).toContain(r.code);
  expect(model.seen.length).toBe(before);
});

it("a request from the sandbox to another path of the meter is refused", async () => {
  const before = model.seen.length;
  for (const path of ["/v1/files", "//other.example/v1/messages"]) {
    // The body, then the status on the last line; 000 when no answer came.
    const { code, out } = await exec(alice, [
      "sh",
      "-c",
      'curl -sS -m 10 -w "\\n%{http_code}" -X POST -H "content-type: application/json" -H "x-api-key: $ANTHROPIC_API_KEY" -d "{}" "$1"',
      "sh",
      `http://${HOST}:${meterPort}${path}`,
    ]);
    const status = out.split("\n").at(-1) ?? "";
    const byMeter =
      status === "404" && out.includes("The meter serves only POST");
    // Printed for the record: which of the two refused it is not known beforehand.
    console.log(
      `${path}: ${byMeter ? "404 from the meter" : `refused by OpenShell, status ${status}, curl exit ${code}`}`,
    );
    // A missing curl prints no status at all.
    expect(status).toMatch(/^\d{3}$/);
    expect(status).not.toMatch(/^2/);
    // curl prints 000 when nothing answered, which would pass with the meter unreachable.
    expect(status).not.toBe("000");
  }
  expect(model.seen.length).toBe(before);
});

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { OpenShellClient } from "@ai-openshell/sdk";
import {
  NetworkAccessPreset,
  NetworkEnforcementMode,
  ProviderProfileCategory,
} from "@ai-openshell/sdk/raw";
import { type AssistantConfig, createNote, withUser } from "@aios/core";
import type { EngineCtx } from "@aios/core/testing";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { collect } from "../testing/assistant.js";
import {
  type Kit,
  makeKit,
  openMigrated,
  schemaConfig,
} from "../testing/kit.js";
import { type FakeModel, startFakeModel } from "../testing/model.js";
import { openShellRuntime, sandboxName } from "./openshell.js";
import type { Sandbox, SandboxRuntime } from "./sandbox.js";
import { runTurn } from "./turn.js";

// Needs a real OpenShell gateway: `pnpm --filter @aios/server test:sandbox`. Job assistant-sandbox
// in .github/workflows/ci.yml shows how to start one and build the image.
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
const PROFILE = "aios-sandbox-test";
const KEY = "sandbox-test-key";
const PLACEHOLDER = /^openshell:resolve:env:/;
const HOST = "host.openshell.internal";
// Unique per run, so the sandbox names are too.
const DEPLOYMENT = `https://sandbox-test-${randomUUID()}.example`;
const workspace = {
  workspaceScope: { selection: { case: "workspace", value: "default" } },
} as const;

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

/** The product profile's binaries, so a wrong path to `claude` in it fails the turn here. */
function profileBinaries(): string[] {
  const yaml = readFileSync(
    join(import.meta.dirname, "../../../../deploy/assistant/profile.yaml"),
    "utf8",
  );
  const list = /^binaries: \[(.+)\]$/m.exec(yaml)?.[1];
  if (list === undefined) throw new Error("profile.yaml: no binaries line");
  return list.split(",").map((b) => b.trim());
}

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

  model = await startFakeModel([
    { tool: "mcp__notes__read_note", input: { id: teamNote } },
    { text: "The note says quokka." },
    { text: "second answer" },
  ]);
  const port = Number(new URL(model.url).port);
  const otherServer = createServer((_, res) => {
    other.hits += 1;
    res.end("other");
  });
  await new Promise<void>((resolve) =>
    otherServer.listen(0, "127.0.0.1", resolve),
  );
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
  await removeProvider();
  // A credential is bound to its profile's host, so the fake gets its own profile.
  const imported = await client.raw.importProviderProfiles({
    ...workspace,
    profiles: [
      {
        source: "openshell.sandbox.ts",
        profile: {
          id: PROFILE,
          displayName: "Fake model",
          description: "The fake model on the test host",
          category: ProviderProfileCategory.INFERENCE,
          inferenceCapable: true,
          credentials: [
            {
              name: "api_key",
              envVars: ["ANTHROPIC_API_KEY"],
              required: true,
              authStyle: "header",
              headerName: "x-api-key",
            },
          ],
          discovery: { credentials: ["api_key"] },
          endpoints: [
            {
              host: HOST,
              port,
              protocol: "rest",
              access: NetworkAccessPreset.READ_WRITE,
              enforcement: NetworkEnforcementMode.ENFORCE,
            },
          ],
          // curl only for the probes below; the product profile names claude alone.
          binaries: [...profileBinaries(), "/usr/bin/curl"].map((path) => ({
            path,
          })),
        },
      },
    ],
  });
  if (!imported.imported)
    throw new Error(`profile: ${JSON.stringify(imported.diagnostics)}`);
  await client.raw.createProvider({
    ...workspace,
    provider: {
      metadata: { name: PROFILE },
      type: PROFILE,
      profileWorkspace: "default",
      credentials: { ANTHROPIC_API_KEY: KEY },
    },
  });

  cfg = {
    gatewayUrl,
    tls,
    provider: PROFILE,
    image: IMAGE,
    model: "claude-test",
    modelBaseUrl: `http://${HOST}:${port}`,
    idleSeconds: 600,
    maxSandboxes: 4,
    turnSeconds: 120,
    personalNotes: false,
    approvalSeconds: 300,
  };
  runtime = openShellRuntime(cfg, DEPLOYMENT);
  const t0 = performance.now();
  alice = await runtime.start(kit.users.alice.id);
  console.log(`cold start: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
});

async function removeProvider() {
  await client.raw.deleteProvider({
    ...workspace,
    name: PROFILE,
    allowMissing: true,
  });
  await client.raw.deleteProviderProfile({
    ...workspace,
    id: PROFILE,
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
        (["alice", "bob", "carol"] as const).map(async (user) => {
          const name = sandboxName(DEPLOYMENT, kit.users[user].id);
          await client.sandbox.delete(name, { allowMissing: true });
          await client.sandbox.waitDeleted(name, 120);
        }),
      ),
    () => client && removeProvider(),
    () => other?.close(),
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

const turn = (prompt: string, conversation?: string) =>
  collect(
    runTurn(kit.deps, cfg, alice, kit.users.alice.actor, {
      prompt,
      conversation,
      signal: new AbortController().signal,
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

it("the sandbox reaches the model's host and no other", async () => {
  const fake = await exec(alice, [
    "curl",
    "-fsS",
    "-X",
    "POST",
    "-d",
    '{"messages":[]}',
    `http://${HOST}:${new URL(model.url).port}/v1/messages`,
  ]);
  expect(fake).toEqual({
    code: 0,
    out: expect.stringContaining("message_start"),
  });
  const refused = await exec(alice, [
    "curl",
    "-fsS",
    "-m",
    "10",
    `http://${HOST}:${other.port}/`,
  ]);
  expect(refused.code).not.toBe(0);
  expect(other.hits).toBe(0);
});

it("the credential is a placeholder in the sandbox", async () => {
  const { code, out } = await exec(alice, ["printenv", "ANTHROPIC_API_KEY"]);
  expect(code).toBe(0);
  expect(out).toMatch(PLACEHOLDER);
  expect(out).not.toContain(KEY);
  expect(model.requests.length).toBeGreaterThan(0);
  for (const { headers } of model.requests)
    expect(headers["x-api-key"]).toBe(KEY);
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

it("a start while the same sandbox is still being stopped gets a working sandbox", async () => {
  const first = await runtime.start(kit.users.carol.id);
  const stopping = first.stop();
  const second = await runtime.start(kit.users.carol.id);
  onTestFinished(() => second.stop());
  await stopping;
  expect(await exec(second, ["echo", "up"])).toEqual({ code: 0, out: "up" });
});

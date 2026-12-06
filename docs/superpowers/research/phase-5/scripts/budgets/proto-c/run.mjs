// Throwaway driver for the proto-c gateway on 127.0.0.1:17680. Uses the repo's installed SDK; no CLI, no ~/.config.
const SDK = "/Users/jason/dev/AI-OS-MutliUser/apps/server/node_modules/@ai-openshell/sdk/dist";
const { OpenShellClient } = await import(`${SDK}/index.js`);
const raw = await import(`${SDK}/raw.js`);
const { NetworkAccessPreset, NetworkEnforcementMode, ProviderProfileCategory, ProviderReadinessState } = raw;

const PROFILE = "aios-proto-c", HOST = "host.openshell.internal", FAKE = 17682;
const ws = { workspaceScope: { selection: { case: "workspace", value: "default" } } };
const MW = { "aios-budget": { middleware: "aios-budget", order: 10, onError: "fail_closed", endpoints: { include: [HOST] } } };
const client = await OpenShellClient.connect({ gateway: "http://127.0.0.1:17680" });
const sb = client.sandbox;
const [cmd, name, ...rest] = process.argv.slice(2);
const t = () => performance.now();
const out = (o) => console.log(JSON.stringify(o, (k, v) => (v?.type === "Buffer" ? Buffer.from(v.data).toString() : typeof v === "bigint" ? String(v) : v), 1));

if (cmd === "setup") {
  await client.raw.deleteProvider({ ...ws, name: PROFILE, allowMissing: true });
  await client.raw.deleteProviderProfile({ ...ws, id: PROFILE, allowMissing: true });
  const r = await client.raw.importProviderProfiles({ ...ws, profiles: [{ source: "run.mjs", profile: {
    id: PROFILE, displayName: "Fake", description: "fake", category: ProviderProfileCategory.INFERENCE, inferenceCapable: true,
    credentials: [{ name: "api_key", envVars: ["ANTHROPIC_API_KEY"], required: true, authStyle: "header", headerName: "x-api-key" }],
    discovery: { credentials: ["api_key"] },
    endpoints: [{ host: HOST, port: FAKE, protocol: "rest", access: NetworkAccessPreset.READ_WRITE, enforcement: NetworkEnforcementMode.ENFORCE }],
    binaries: ["/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe", "/usr/bin/curl"].map((path) => ({ path })),
  } }] });
  if (!r.imported) throw new Error(JSON.stringify(r.diagnostics));
  await client.raw.createProvider({ ...ws, provider: { metadata: { name: PROFILE }, type: PROFILE, profileWorkspace: "default", credentials: { ANTHROPIC_API_KEY: "proto-real-key" } } });
  console.log("setup ok");
} else if (cmd === "create") {
  const t0 = t();
  const ref = await sb.create({ name, image: "aios-assistant:sandbox-test", ...(rest[0] === "mw" && { policy: { version: 1, networkMiddlewares: MW } }) });
  console.log("create ref.id", ref.id, "name", ref.name);
  await sb.attachProvider(name, PROFILE);
  const ready = await sb.waitReady(name, 300);
  for (;;) {
    const { status } = await client.raw.getSandboxProviderStatus({ ...ws, sandbox: name, provider: PROFILE });
    if (status?.state === ProviderReadinessState.READY) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log("ready ref.id", ready.id, "secs", ((t() - t0) / 1000).toFixed(1));
} else if (cmd === "config") {
  const c = await sb.getConfig(name);
  out({ version: c.version, policySource: c.policySource, middlewares: c.policy?.networkMiddlewares, keys: Object.keys(c.policy ?? {}), netPolicies: Object.keys(c.policy?.networkPolicies ?? {}) });
} else if (cmd === "setmw") {
  const c = await sb.getConfig(name);
  const { $typeName, ...p } = c.policy; p.networkPolicies = Object.fromEntries(Object.entries(p.networkPolicies ?? {}).filter(([k]) => !k.startsWith("_provider_"))); const policy = { ...p, networkMiddlewares: rest[0] === "on" ? MW : {} };
  const t0 = t();
  try {
    const r = await sb.setPolicy(name, policy, { wait: true, waitTimeoutSecs: 60 });
    out({ setPolicy: r, ms: Math.round(t() - t0) });
  } catch (e) { out({ setPolicyError: String(e), ms: Math.round(t() - t0) }); }
} else if (cmd === "exec") {
  const env = rest[0] === "--env" ? JSON.parse(rest.splice(0, 2)[1]) : {};
  const t0 = t();
  const r = await sb.exec(name, rest, { environment: env, workdir: "/sandbox", noLoginShell: true, timeoutSecs: 300 });
  console.log(`exit=${r.exitCode} ms=${Math.round(t() - t0)}\n--stdout--\n${r.stdout}\n--stderr--\n${r.stderr}`);
} else if (cmd === "del") {
  await sb.delete(name, { allowMissing: true });
  await sb.waitDeleted(name, 120);
  console.log("deleted", name);
} else if (cmd === "teardown") {
  await client.raw.deleteProvider({ ...ws, name: PROFILE, allowMissing: true });
  await client.raw.deleteProviderProfile({ ...ws, id: PROFILE, allowMissing: true });
  console.log("provider removed");
}
process.exit(0);

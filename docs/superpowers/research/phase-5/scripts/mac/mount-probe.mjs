// The gateway of start.sh must run from ~/.p6b. Copy this file to apps/server, where the SDK resolves.
import { readFileSync } from "node:fs";
import { OpenShellClient } from "@ai-openshell/sdk";
const P = `${process.env.HOME}/.p6b`, r = (f) => readFileSync(`${P}/tls/${f}`);
const c = await OpenShellClient.connect({ gateway: "https://127.0.0.1:17699", caCert: r("ca.crt"), clientCert: r("client/tls.crt"), clientKey: r("client/tls.key") });
const N = "p6b-probe", W = { workspaceScope: { selection: { case: "workspace", value: "default" } } };
const target = process.argv[2];
await c.sandbox.delete(N, { allowMissing: true }); await c.sandbox.waitDeleted(N, 60);
const t0 = Date.now();
await c.raw.createSandbox({ ...W, name: N, spec: { template: { image: "aios-base:test", driverConfig: { vm: { mounts: [{ type: "bind", source: `${P}/claude/@anthropic-ai`, target, read_only: true }] } } } } });
await c.sandbox.waitReady(N, 90); console.log("ready", Date.now() - t0, "ms");
const bin = `${target}/claude-code/bin/claude.exe`;
for (const cmd of [`id; grep -E 'virtiofs|${target}' /proc/mounts`, `ls -la ${target} ${target}/claude-code/bin`, `head -c 4 ${bin} | od -c | head -1`, `time ${bin} --version`, `echo x > ${target}/w; echo "write exit $?"`, `ls ${target}/../..; ls /Users 2>&1`, `free -m | head -2; nproc; df -h / | tail -1`]) {
  try { const x = await c.sandbox.exec(N, ["bash", "-c", cmd], { noLoginShell: true, timeoutSeconds: 25 }); console.log(`$ ${cmd}\n[${x.exitCode}] ${x.stdout}${x.stderr}`); } catch (e) { console.log(`$ ${cmd}\nTHREW ${e.message}`); }
}
await c.sandbox.delete(N); await c.sandbox.waitDeleted(N, 60); process.exit(0);

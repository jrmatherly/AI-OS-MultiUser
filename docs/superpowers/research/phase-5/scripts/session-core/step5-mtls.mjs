// Task 1 Step 5: gateway sign-in from a server with mutual TLS, unauthenticated mode off.
// Usage: node step5-mtls.mjs <gateway-url> <tls-dir> <image>
// <tls-dir> is what `openshell-gateway generate-certs --output-dir` wrote.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OpenShellClient } from "@ai-openshell/sdk";

const [gateway = "https://127.0.0.1:17670", tls, image = "p5-session-core:test"] = process.argv.slice(2);
const NAME = "p5-s5";
const t0 = Date.now();
const log = (step, v) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${step}`, v === undefined ? "" : JSON.stringify(v));
const attempt = async (fn) => {
  try {
    return { ok: await fn() };
  } catch (e) {
    return { threw: `${e.name}: ${e.message}`.slice(0, 300) };
  }
};

const caCert = readFileSync(join(tls, "ca.crt"));
const client = await OpenShellClient.connect({
  gateway,
  caCert,
  clientCert: readFileSync(join(tls, "client/tls.crt")),
  clientKey: readFileSync(join(tls, "client/tls.key")),
});

const health = await client.health();
log("mTLS health", health);
await client.sandbox.delete(NAME, { allowMissing: true });
await client.sandbox.waitDeleted(NAME, 60);
const ref = await client.sandbox.create({ name: NAME, image });
log("mTLS create", { name: ref.name, phase: ref.phase });
const ready = await attempt(() => client.sandbox.waitReady(NAME, 120));
log("mTLS waitReady", ready.ok ? { phase: ready.ok.phase } : ready);
const exec = ready.ok ? await attempt(() => client.sandbox.exec(NAME, ["echo", "hi"], { noLoginShell: true })) : null;
log("mTLS exec", exec?.ok ? { code: exec.ok.exitCode, out: exec.ok.stdout.toString() } : exec);

// The CA alone: the server is trusted, the caller presents no certificate.
const anon = await OpenShellClient.connect({ gateway, caCert });
const anonHealth = await attempt(() => anon.health());
log("no-cert health", anonHealth);
const anonList = await attempt(() => anon.sandbox.listAll());
log("no-cert sandbox.listAll", anonList.ok ? { count: anonList.ok.length } : anonList);
const anonCreate = await attempt(() => anon.sandbox.create({ name: "p5-s5-anon", image }));
log("no-cert sandbox.create", anonCreate.ok ? { name: anonCreate.ok.name } : anonCreate);

log("mTLS delete", await client.sandbox.delete(NAME));
await client.sandbox.waitDeleted(NAME, 120);
await client.sandbox.delete("p5-s5-anon", { allowMissing: true });
log("mTLS waitDeleted ok");

assert.equal(health.status, "healthy");
assert.ok(ready.ok, "sandbox did not reach Ready over mTLS");
assert.ok(anonList.threw && anonCreate.threw, "a connection with no certificate was not refused");
console.log("PASS");

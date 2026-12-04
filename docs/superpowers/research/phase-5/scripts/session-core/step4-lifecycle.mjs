// Task 1 Step 4: the sandbox lifecycle through @ai-openshell/sdk 0.1.11, no CLI.
// Usage: node step4-lifecycle.mjs <gateway-url> <image> <provider>
// Needs a provider that already exists on the gateway (any credential, no model is called).
import assert from "node:assert/strict";
import { OpenShellClient } from "@ai-openshell/sdk";

const [gateway = "http://127.0.0.1:17670", image = "p5-session-core:test", provider = "p5-dummy"] =
  process.argv.slice(2);
const NAME = "p5-s4";
const ARG = `it's "a b" ; echo INJECTED`; // a space, both quotes and a ;
const t0 = Date.now();
const log = (step, v) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${step}`, v === undefined ? "" : JSON.stringify(v));

const client = await OpenShellClient.connect({ gateway });
log("health", await client.health());

log("delete(allowMissing) before", await client.sandbox.delete(NAME, { allowMissing: true }));
await client.sandbox.waitDeleted(NAME, 60);
log("waitDeleted ok");

const ref = await client.sandbox.create({ name: NAME, image });
log("create", { name: ref.name, id: ref.id, phase: ref.phase });

const change = await client.sandbox.attachProvider(NAME, provider);
log("attachProvider", change);

const ready = await client.sandbox.waitReady(NAME, 120);
log("waitReady", { phase: ready.phase });

// printf prints each argument it receives on its own bracketed line, so a split shows as extra lines.
async function echo(opts) {
  const s = await client.sandbox.execInteractive(NAME, ["printf", "[%s]\\n", ARG, "second"], {
    tty: false,
    workdir: "/sandbox",
    environment: { A: "1" },
    ...opts,
  });
  s.closeInput();
  let out = "";
  let err = "";
  for await (const ev of s.output) {
    if (ev.type === "exit") break;
    if (ev.stream === "stdout") out += ev.data.toString();
    else err += ev.data.toString();
  }
  const code = await s.done;
  return { code, out, err };
}

const expected = `[${ARG}]\n[second]\n`;
const plain = await echo({ noLoginShell: true });
log("execInteractive noLoginShell=true", plain);
const login = await echo({});
log("execInteractive default (login shell)", login);

log("delete", await client.sandbox.delete(NAME));
await client.sandbox.waitDeleted(NAME, 120);
log("waitDeleted ok");
log("second delete(allowMissing) of a missing sandbox", await client.sandbox.delete(NAME, { allowMissing: true }));

let strict;
try {
  strict = await client.sandbox.delete(NAME);
} catch (e) {
  strict = { threw: `${e.name}: ${e.message}`.slice(0, 200) };
}
log("delete without allowMissing of a missing sandbox", strict);

assert.equal(plain.code, 0);
assert.equal(plain.out, expected, "noLoginShell=true: argument split or run by a shell");
assert.equal(login.out, expected, "login shell: argument split or run by a shell");
console.log("PASS");

// The gateway of start.sh must run from ~/.p6b. Copy this file to apps/server, where the SDK resolves.
import { readFileSync } from "node:fs";
import { OpenShellClient } from "@ai-openshell/sdk";
const P = `${process.env.HOME}/.p6b`, r = (f) => readFileSync(`${P}/tls/${f}`), [,, act] = process.argv;
const o = { gateway: "https://127.0.0.1:17699", caCert: r("ca.crt") };
if (act === "anon") { const a = await OpenShellClient.connect(o); for (const [n, f] of [["health", () => a.health()], ["list", () => a.sandbox.listAll()]]) await f().then((v) => console.log("no cert", n, "OK", JSON.stringify(v).slice(0, 90)), (e) => console.log("no cert", n, "refused", e.code)); process.exit(0); }
const c = await OpenShellClient.connect({ ...o, clientCert: r("client/tls.crt"), clientKey: r("client/tls.key") });
if (act === "start") { await c.sandbox.create({ name: "p6b-life", image: "aios-base:test" }); await c.sandbox.waitReady("p6b-life", 60); console.log("ready"); }
if (act === "list") console.log("sandboxes:", (await c.sandbox.listAll()).map((s) => `${s.name}:${s.phase}`).join() || "none");
if (act === "rm") { await c.sandbox.delete("p6b-life", { allowMissing: true }); await c.sandbox.waitDeleted("p6b-life", 60); }
process.exit(0);

const SDK = "/Users/jason/dev/AI-OS-MutliUser/apps/server/node_modules/@ai-openshell/sdk/dist";
const { OpenShellClient } = await import(`${SDK}/index.js`);
const c = await OpenShellClient.connect({ gateway: "http://127.0.0.1:17680" });
const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === "$typeName" ? undefined : v)));
for (const n of ["pc-a", "pc-b"]) { const p = strip((await c.sandbox.getConfig(n)).policy); delete p.networkPolicies; delete p.networkMiddlewares; console.log(n, JSON.stringify(p)); }
process.exit(0);

import { electron } from "@better-auth/electron";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
const BASE = "http://localhost:3000";
const db = { user: [], session: [], account: [], verification: [] };
const make = (trusted) => betterAuth({ baseURL: BASE, secret: "x".repeat(40), database: memoryAdapter(db), emailAndPassword: { enabled: true }, trustedOrigins: trusted, rateLimit: { enabled: false }, plugins: [electron()] });
const a = make([BASE]), b = make([BASE, "com.example.aios:/"]);
await a.api.signUpEmail({ body: { email: "a@example.com", password: "correct horse battery", name: "A" } });
const signIn = async (x) => { const r = await x.handler(new Request(`${BASE}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: "a@example.com", password: "correct horse battery" }) })); return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "); };
for (const [name, x] of [["schemeNotTrusted", a], ["schemeTrusted", b]]) {
  const cookie = await signIn(x);
  const r = await x.handler(new Request(`${BASE}/api/auth/sign-out`, { method: "POST", headers: { "content-type": "application/json", origin: "com.example.aios:/", cookie }, body: "{}" }));
  console.log(name, "sign-out with cookie and scheme origin:", r.status, (await r.text()).slice(0, 80));
}

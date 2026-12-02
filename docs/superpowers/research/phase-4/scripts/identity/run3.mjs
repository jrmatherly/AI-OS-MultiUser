import { PGlite } from "@electric-sql/pglite";
import { getMigrations } from "better-auth/db/migration";
process.env.PUBLIC_URL="http://localhost:3000"; process.env.BETTER_AUTH_SECRET="y".repeat(40);
const { makeAuth } = await import("./auth.mjs");
const pg = new PGlite(); const auth = makeAuth(pg);
await (await getMigrations(auth.options)).runMigrations();
const u = await auth.api.createUser({ body: { email: "d@example.org", password: "pw-0123456789ab", name: "D", data: { emailVerified: true } } });
console.log("createUser data.emailVerified ->", u.user.emailVerified);
try { const r = await auth.api.requestPasswordReset({ body: { email: "d@example.org", redirectTo: "/reset" } }); console.log("requestPasswordReset no SMTP ->", JSON.stringify(r)); } catch (e) { console.log("requestPasswordReset no SMTP -> ERROR", e.status, e.body?.code, e.message); }
const r = await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", { method:"POST", headers:{ "content-type":"application/json", origin:"http://localhost:3000" }, body: JSON.stringify({ email:"e@example.org", password:"pw-0123456789ab", name:"E" }) }));
console.log("HTTP sign-up ->", r.status, await r.text());

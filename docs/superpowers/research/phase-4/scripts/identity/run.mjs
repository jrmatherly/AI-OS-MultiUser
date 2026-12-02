import http from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { getMigrations } from "better-auth/db/migration";

// ---------- mock OIDC IdP on :4555
const ISS = "http://127.0.0.1:4555";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
const codes = new Map();
let nextUser = { sub: "idp-user-1", email: "alice@example.com", name: "Alice" };
const idp = http.createServer(async (req, res) => {
  const u = new URL(req.url, ISS);
  const json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (u.pathname === "/.well-known/openid-configuration") return json({
    issuer: ISS, authorization_endpoint: `${ISS}/authorize`, token_endpoint: `${ISS}/token`,
    userinfo_endpoint: `${ISS}/userinfo`, jwks_uri: `${ISS}/jwks`, response_types_supported: ["code"],
    subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
  });
  if (u.pathname === "/jwks") return json({ keys: [jwk] });
  if (u.pathname === "/authorize") {
    const code = "c" + Math.random().toString(36).slice(2);
    codes.set(code, { nonce: u.searchParams.get("nonce"), user: nextUser, clientId: u.searchParams.get("client_id") });
    const back = new URL(u.searchParams.get("redirect_uri"));
    back.searchParams.set("code", code); back.searchParams.set("state", u.searchParams.get("state"));
    res.statusCode = 302; res.setHeader("location", back.toString()); return res.end();
  }
  if (u.pathname === "/token") {
    let body = ""; for await (const c of req) body += c;
    const p = new URLSearchParams(body); const c = codes.get(p.get("code"));
    const claims = { ...c.user, email_verified: true, ...(c.nonce ? { nonce: c.nonce } : {}) };
    const idToken = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ISS).setAudience(c.clientId).setSubject(c.user.sub).setIssuedAt().setExpirationTime("5m").sign(privateKey);
    lastUser = c.user;
    return json({ access_token: "at-" + c.user.sub, token_type: "Bearer", expires_in: 300, id_token: idToken });
  }
  if (u.pathname === "/userinfo") return json({ ...lastUser, email_verified: true });
  res.statusCode = 404; res.end();
});
let lastUser;
await new Promise((r) => idp.listen(4555, "127.0.0.1", r));

// ---------- env (as a deployment would set it)
process.env.PUBLIC_URL = "http://localhost:3000";
process.env.BETTER_AUTH_SECRET = "x".repeat(16) + "proto-secret-not-real-0123456789";
process.env.AUTH_OIDC_PROVIDERS = JSON.stringify([
  { id: "corp", issuer: ISS, clientId: "app", clientSecret: "s3cret", domains: ["example.com"], join: "auto", defaultRole: "member" },
  { id: "corp2", issuer: ISS, clientId: "app2", clientSecret: "s3cret2", domains: ["example.net"], join: "invite" },
]);

const { makeAuth, events, state } = await import("./auth.mjs");
const pg = new PGlite();
const auth = makeAuth(pg);
globalThis.__auth = auth;
const log = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v, null, 1));
const tryIt = async (k, fn) => { try { log(k, await fn()); } catch (e) { log(k + " -> ERROR", `${e.status ?? ""} ${e.body?.code ?? ""} ${e.message}`); } };

// ---------- migrations into schema "auth"
const { toBeCreated, runMigrations } = await getMigrations(auth.options);
await runMigrations();
log("tables created", toBeCreated.map((t) => t.table));
log("tables by schema", (await pg.query(`select table_schema, count(*)::int n from information_schema.tables where table_schema not in ('pg_catalog','information_schema') group by 1`)).rows);

// ---------- bootstrap: first admin (server side, no session)
const ADMIN_PW = "deploy-time-password-123";
await tryIt("signUpEmail server-side with disableSignUp", () => auth.api.signUpEmail({ body: { email: "x@example.org", password: ADMIN_PW, name: "x" } }));
const created = await auth.api.createUser({ body: { email: "admin@example.org", password: ADMIN_PW, name: "Admin", role: "admin", data: { mustChangePassword: true } } });
log("createUser (admin plugin, no headers)", { id: created.user.id, role: created.user.role, mustChangePassword: created.user.mustChangePassword });
const signIn = async (email, password) => {
  const r = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  const cookies = r.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.includes("session_data")).join("; ");
  return new Headers({ cookie: cookies });
};
const adminH = await signIn("admin@example.org", ADMIN_PW);
const org = await auth.api.createOrganization({ body: { name: "Acme", slug: "acme" }, headers: adminH });
globalThis.__orgId = org.id;
state.bootstrapped = true;
log("org created", { id: org.id, members: org.members?.map((m) => m.role) });
await tryIt("second org after bootstrap", () => auth.api.createOrganization({ body: { name: "Two", slug: "two" }, headers: adminH }));
await tryIt("server createOrganization with userId after bootstrap", () => auth.api.createOrganization({ body: { name: "Three", slug: "three", userId: created.user.id } }));
await auth.api.setActiveOrganization({ body: { organizationId: org.id }, headers: adminH });

// ---------- invitation without any mail transport
const inv = await auth.api.createInvitation({ body: { email: "bob@example.org", role: "editor", organizationId: org.id }, headers: adminH });
log("invitation (no sendInvitationEmail configured)", { id: inv.id, status: inv.status, role: inv.role, expiresAt: inv.expiresAt });
const link = `${process.env.PUBLIC_URL}/invite/${inv.id}`; // admin copies this by hand
// invite page -> our endpoint: validate pending invite, create the user, set password
const ctx = await auth.$context;
const pending = await ctx.adapter.findOne({ model: "invitation", where: [{ field: "id", value: inv.id }] });
log("our code: invitation lookup", { status: pending.status, email: pending.email });
await auth.api.createUser({ body: { email: pending.email, password: "bob-chosen-password", name: "Bob", role: "user" } });
const bobH = await signIn("bob@example.org", "bob-chosen-password");
await tryIt("acceptInvitation (unverified email)", () => auth.api.acceptInvitation({ body: { invitationId: inv.id }, headers: bobH }));
log("members", (await auth.api.listMembers({ query: { organizationId: org.id }, headers: adminH })).members.map((m) => `${m.user.email}:${m.role}`));
await tryIt("bob hasPermission notes:write-org", () => auth.api.hasPermission({ body: { permissions: { notes: ["write-org"] }, organizationId: org.id }, headers: bobH }));

// ---------- teams, multiple per user
const t1 = await auth.api.createTeam({ body: { name: "Red", organizationId: org.id }, headers: adminH });
const t2 = await auth.api.createTeam({ body: { name: "Blue", organizationId: org.id }, headers: adminH });
const bobId = (await auth.api.getSession({ headers: bobH })).user.id;
for (const t of [t1, t2]) await auth.api.addTeamMember({ body: { teamId: t.id, userId: bobId }, headers: adminH });
log("bob teams", (await auth.api.listUserTeams({ headers: bobH })).map((t) => t.name));

// ---------- impersonation refused
await tryIt("impersonateUser via auth.api (admin role w/o permission)", () => auth.api.impersonateUser({ body: { userId: bobId }, headers: adminH }));
const r = await auth.handler(new Request(`${process.env.PUBLIC_URL}/api/auth/admin/impersonate-user`, {
  method: "POST", headers: { cookie: adminH.get("cookie"), "content-type": "application/json", origin: process.env.PUBLIC_URL }, body: JSON.stringify({ userId: bobId }) }));
log("impersonate via HTTP (disabledPaths)", `${r.status} ${await r.text()}`);
log("session fields", Object.keys((await auth.api.getSession({ headers: bobH })).session));

// ---------- cookie cache vs revocation
const bob2 = await auth.handler(new Request(`${process.env.PUBLIC_URL}/api/auth/get-session`, { headers: { cookie: bobH.get("cookie") } }));
const cachedCookie = [bobH.get("cookie"), ...bob2.headers.getSetCookie().map((c) => c.split(";")[0])].join("; ");
events.length = 0;
await auth.api.revokeUserSessions({ body: { userId: bobId }, headers: adminH });
log("events after revokeUserSessions", events);
const gs = async (q) => (await auth.api.getSession({ headers: new Headers({ cookie: cachedCookie }), query: q }))?.user?.email ?? null;
log("getSession after revoke, cookie cache", await gs({}));
log("getSession after revoke, disableCookieCache", await gs({ disableCookieCache: true }));

// ---------- remove member: does it revoke sessions?
const bobH2 = await signIn("bob@example.org", "bob-chosen-password");
events.length = 0;
await auth.api.removeMember({ body: { memberIdOrEmail: "bob@example.org", organizationId: org.id }, headers: adminH });
log("events after removeMember", events);
log("bob session after removeMember", (await auth.api.getSession({ headers: bobH2, query: { disableCookieCache: true } }))?.user?.email ?? null);

// ---------- ban
events.length = 0;
await auth.api.banUser({ body: { userId: bobId }, headers: adminH });
log("events after banUser", events);

// ---------- password change by admin
events.length = 0;
await auth.api.changePassword({ body: { currentPassword: ADMIN_PW, newPassword: "admin-new-password-456", revokeOtherSessions: true }, headers: adminH });
log("events after changePassword (auth.api)", events);

// ---------- SSO via env-defined provider, join=auto
const start = await auth.api.signInSSO({ body: { providerId: "corp", callbackURL: "/app" }, asResponse: true });
const { url } = await start.json();
const stateCookie = start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const az = await fetch(url, { redirect: "manual" });
const cb = await auth.handler(new Request(az.headers.get("location"), { headers: { cookie: stateCookie } }));
log("SSO callback", `${cb.status} -> ${cb.headers.get("location")}`);
const ssoCookie = cb.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const ssoSess = await auth.api.getSession({ headers: new Headers({ cookie: ssoCookie }) });
log("SSO session user", { email: ssoSess?.user?.email, emailVerified: ssoSess?.user?.emailVerified });
log("events (provision)", events.filter((e) => e.type === "sso.provision"));
log("members after SSO auto-join", (await auth.api.listMembers({ query: { organizationId: org.id }, headers: await signIn("admin@example.org", "admin-new-password-456") })).members.map((m) => `${m.user.email}:${m.role}`));
// ---------- SSO provider #2, join=invite
const ssoLogin = async (providerId, user) => {
  nextUser = user;
  const s = await auth.api.signInSSO({ body: { providerId, callbackURL: "/app", errorCallbackURL: "/login-error" }, asResponse: true });
  const sc = s.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const a = await fetch((await s.json()).url, { redirect: "manual" });
  const c = await auth.handler(new Request(a.headers.get("location"), { headers: { cookie: sc } }));
  return `${c.status} -> ${c.headers.get("location")}`;
};
log("invite-mode SSO, no invitation", await ssoLogin("corp2", { sub: "u-carol", email: "carol@example.net", name: "Carol" }));
log("carol user row exists?", !!(await ctx.adapter.findOne({ model: "user", where: [{ field: "email", value: "carol@example.net" }] })));
const adminH3 = await signIn("admin@example.org", "admin-new-password-456");
await auth.api.createInvitation({ body: { email: "carol@example.net", role: "member", organizationId: org.id }, headers: adminH3 });
log("invite-mode SSO, with invitation", await ssoLogin("corp2", { sub: "u-carol", email: "carol@example.net", name: "Carol" }));
log("members after invite-mode SSO", (await auth.api.listMembers({ query: { organizationId: org.id }, headers: adminH3 })).members.map((m) => `${m.user.email}:${m.role}`));
idp.close();

// Phase 4 identity research: SCIM, passkey tables and provider API on PGlite, Better Auth 1.7.29.
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { organization, admin } from "better-auth/plugins";
import { sso } from "@better-auth/sso";
import { scim } from "@better-auth/scim";
import { passkey } from "@better-auth/passkey";

const BASE = "http://localhost:3000";
const STATIC_TOKEN = "static-scim-token-0123456789abcdef";
const events = [];
const flags = { failReconcile: false };
const pg = new PGlite();

const auth = betterAuth({
  baseURL: BASE,
  secret: "x".repeat(16) + "proto-secret-not-real-0123456789",
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  databaseHooks: {
    session: { delete: { after: async (s) => events.push({ type: "session.delete.after", userId: s.userId }) } },
    user: { create: { after: async (u, ctx) => events.push({ type: "user.create.after", email: u.email, path: ctx?.path }) } },
  },
  plugins: [
    organization({ teams: { enabled: true }, organizationLimit: 1 }),
    admin(),
    sso({
      providersLimit: async (user) => (user.role === "admin" ? 10 : 0),
      defaultSSO: [{
        providerId: "corp", domain: "example.com",
        oidcConfig: { issuer: "https://idp.example.com", discoveryEndpoint: "https://idp.example.com/.well-known/openid-configuration", clientId: "app", clientSecret: "s3cret", pkce: true },
      }],
      organizationProvisioning: { disabled: true },
    }),
    scim({
      connections: [{ id: "deploy", credentials: [{ type: "bearer", id: "c1", token: STATIC_TOKEN }], provisioningDomainId: "org" }],
      managedConnections: { credentialHashSecret: "h".repeat(40) },
      identity: {
        reconcileUser: async (state, { database }) => {
          events.push({ type: "identity.reconcileUser", userId: state.userId, active: state.active, sources: state.sources.length });
          if (flags.failReconcile) throw new Error("our revoke failed");
        },
      },
      projection: {
        roles: { map: async ({ source }) => [`team:${source.displayName}`], exists: async () => true },
        reconcileUser: async (state) => events.push({ type: "projection.reconcileUser", userId: state.userId, active: state.active, grants: state.grants.map((g) => g.role) }),
      },
    }),
    passkey(),
  ],
});

const log = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v, null, 1));
const q = async (sql, p) => (await pg.query(sql, p)).rows;

const { toBeCreated, runMigrations } = await getMigrations(auth.options);
await runMigrations();
log("tables created", toBeCreated.map((t) => t.table));
log("passkey columns", (await q(`select column_name, data_type from information_schema.columns where table_schema='auth' and table_name='passkey' order by ordinal_position`)).map((c) => `${c.column_name}:${c.data_type}`));
log("ssoProvider columns", (await q(`select column_name from information_schema.columns where table_schema='auth' and table_name='ssoProvider' order by ordinal_position`)).map((c) => c.column_name));

// bootstrap
const created = await auth.api.createUser({ body: { email: "admin@example.org", password: "deploy-time-password-123", name: "Admin", role: "admin" } });
const signIn = async (email, password) => {
  const r = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  return new Headers({ cookie: r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
};
const adminH = await signIn("admin@example.org", "deploy-time-password-123");
const org = await auth.api.createOrganization({ body: { name: "Acme", slug: "acme" }, headers: adminH });

const scimReq = async (method, path, body, token = STATIC_TOKEN, contentType = "application/scim+json") => {
  const r = await auth.handler(new Request(`${BASE}/api/auth/scim/v2${path}`, {
    method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": contentType } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }));
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
};
const state = async (userId) => ({
  user: (await q(`select email, banned, "emailVerified" from auth."user" where id=$1`, [userId]))[0] ?? null,
  sessions: (await q(`select count(*)::int n from auth.session where "userId"=$1`, [userId]))[0].n,
  members: (await q(`select role from auth.member where "userId"=$1`, [userId])).map((m) => m.role),
  accounts: (await q(`select "providerId" from auth.account where "userId"=$1`, [userId])).map((a) => a.providerId),
  scimUsers: (await q(`select active, "externalId" from auth."scimUser" where "userId"=$1`, [userId])),
  tombstones: (await q(`select "externalId" from auth."scimIdentityTombstone" where "userId"=$1`, [userId])).length,
});
const USER = { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: "carol@example.com", externalId: "ext-carol", name: { givenName: "Carol", familyName: "Jones" }, emails: [{ value: "carol@example.com", primary: true, type: "work" }], active: true };

log("SCIM no token", await scimReq("GET", "/Users", null, null));
log("SCIM ServiceProviderConfig", (await scimReq("GET", "/ServiceProviderConfig")).json);

// 1. create
events.length = 0;
const c1 = await scimReq("POST", "/Users", USER);
log("1. SCIM create", { status: c1.status, id: c1.json.id, active: c1.json.active, events });
const scimId = c1.json.id;
const userId = (await q(`select "userId" from auth."scimUser" where id=$1`, [scimId]))[0].userId;
log("1. after create", await state(userId));

// 2. make the person a real member with a password, two sessions
await auth.api.addMember({ body: { userId, role: "member", organizationId: org.id } });
const ctx = await auth.$context;
await ctx.internalAdapter.linkAccount({ userId, providerId: "credential", accountId: userId, password: await ctx.password.hash("carol-password-123") });
const carolH = await signIn("carol@example.com", "carol-password-123");
await signIn("carol@example.com", "carol-password-123");
log("2. member with two sessions", await state(userId));

// 3. deactivate, the way Entra sends it (capital op, string value)
events.length = 0;
const d1 = await scimReq("PATCH", `/Users/${scimId}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "Replace", path: "active", value: "False" }] });
log("3. PATCH active=False (Entra shape)", { status: d1.status, active: d1.json.active, detail: d1.json.detail, events });
log("3. after deactivate", await state(userId));
log("3. old cookie getSession (cookie cache off)", (await auth.api.getSession({ headers: carolH, query: { disableCookieCache: true } }))?.user?.email ?? null);
let again; try { again = (await auth.api.signInEmail({ body: { email: "carol@example.com", password: "carol-password-123" } }))?.user?.email; } catch (e) { again = `ERROR ${e.body?.code}`; }
log("3. password sign-in after deactivate", again);

// 3b. Okta shape: op replace with value object, no path
const d2 = await scimReq("PATCH", `/Users/${scimId}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", value: { active: true } }] });
log("3b. PATCH {active:true} no path (Okta shape)", { status: d2.status, active: d2.json.active, detail: d2.json.detail });
const d3 = await scimReq("PUT", `/Users/${scimId}`, { ...USER, active: false }, STATIC_TOKEN, "application/json");
log("3c. PUT active=false, content-type application/json", { status: d3.status, active: d3.json.active, detail: d3.json.detail });
await scimReq("PATCH", `/Users/${scimId}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: true }] });

// 4. our hook throws: does the deactivation roll back?
flags.failReconcile = true;
const f1 = await scimReq("PATCH", `/Users/${scimId}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: false }] });
flags.failReconcile = false;
log("4. reconcileUser throws", { status: f1.status, detail: f1.json.detail, scimActiveAfter: (await state(userId)).scimUsers });

// 5. groups
events.length = 0;
const g1 = await scimReq("POST", "/Groups", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"], displayName: "Engineering", members: [{ value: scimId }] });
log("5. group create", { status: g1.status, id: g1.json.id, members: g1.json.members, events });
events.length = 0;
const g2 = await scimReq("PATCH", `/Groups/${g1.json.id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "Remove", path: `members[value eq "${scimId}"]` }] });
log("5. group PATCH remove member", { status: g2.status, detail: g2.json?.detail, events });
log("5. filter userName eq", (await scimReq("GET", `/Users?filter=${encodeURIComponent('userName eq "carol@example.com"')}`)).json.totalResults);
log("5. filter externalId eq", (await scimReq("GET", `/Users?filter=${encodeURIComponent('externalId eq "ext-carol"')}`)).json.totalResults);

// 6. delete
await signIn("carol@example.com", "carol-password-123");
events.length = 0;
const del = await scimReq("DELETE", `/Users/${scimId}`);
log("6. DELETE", { status: del.status, events });
log("6. after delete", await state(userId));
log("6. GET after delete", (await scimReq("GET", `/Users/${scimId}`)).status);

// 7. re-create: same externalId, then an email that already belongs to someone
const c2 = await scimReq("POST", "/Users", USER);
const relinked = (await q(`select "userId" from auth."scimUser" where id=$1`, [c2.json.id]))[0]?.userId;
log("7. re-create same externalId", { status: c2.status, sameUser: relinked === userId, newScimId: c2.json.id !== scimId });
const c3 = await scimReq("POST", "/Users", { ...USER, userName: "admin@example.org", externalId: "ext-admin", emails: [{ value: "admin@example.org", primary: true }] });
log("7. create with an existing user's email, no resolveUser link", { status: c3.status, detail: c3.json.detail, scimType: c3.json.scimType });

// 8. managed connection: token issue, storage, revoke
const m = await auth.api.createSCIMManagedConnection({ body: { creationRequestId: "req-0000000000000001", provisioningDomainId: "org", scopes: ["scim.users.read", "scim.users.write"], expiresAt: new Date(Date.now() + 86400e3), actorId: created.user.id } }).catch((e) => ({ error: e.message, body: e.body }));
log("8. managed connection create", m.error ? m : { connectionId: m.connection.connectionId, credentialId: m.credential.credentialId, tokenShape: m.token.replace(/[A-Za-z0-9_-]{6,}/g, (s) => `<${s.length}>`), expiresAt: m.credential.expiresAt });
if (!m.error) {
  log("8. stored credential row", (await q(`select * from auth."scimManagedCredential"`)).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === "tokenDigest" ? `<digest ${String(v).length} chars, token inside: ${String(v).includes(m.token.split(".")[1])}>` : v]))));
  log("8. managed token works", (await scimReq("GET", "/Users", null, m.token)).status);
  log("8. managed token on Groups (no groups scope)", (await scimReq("GET", "/Groups", null, m.token)).status);
  const rev = await auth.api.revokeSCIMManagedCredential({ body: { connectionId: m.connection.connectionId, provisioningDomainId: "org", credentialId: m.credential.credentialId, actorId: created.user.id } }).catch((e) => ({ error: e.message, body: e.body }));
  log("8. revoke", rev.error ? rev : rev.credentials?.map((c) => c.status));
  log("8. revoked token", (await scimReq("GET", "/Users", null, m.token)).status);
  const http = await auth.handler(new Request(`${BASE}/api/auth/scim/create-managed-connection`, { method: "POST", headers: adminH }));
  log("8. is there an HTTP route for it", http.status);
}

// 9. provider API against a deploy-time provider
const tryIt = async (k, fn) => { try { log(k, await fn()); } catch (e) { log(k + " -> ERROR", `${e.status ?? ""} ${e.statusCode ?? ""} ${e.body?.code ?? ""} ${e.body?.message ?? e.message}`); } };
await tryIt("9. listSSOProviders (deploy-time only)", () => auth.api.listSSOProviders({ headers: adminH }));
await tryIt("9. getSSOProvider corp", () => auth.api.getSSOProvider({ query: { providerId: "corp" }, headers: adminH }));
await tryIt("9. updateSSOProvider corp", () => auth.api.updateSSOProvider({ body: { providerId: "corp", domain: "evil.com" }, headers: adminH }));
await tryIt("9. deleteSSOProvider corp", () => auth.api.deleteSSOProvider({ body: { providerId: "corp" }, headers: adminH }));
const CERT = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
const samlBody = (providerId) => ({ providerId, issuer: `${BASE}/saml/${providerId}`, domain: "example.net", organizationId: org.id,
  samlConfig: { entryPoint: "https://idp.example.net/sso", cert: CERT, callbackUrl: "/app", wantAssertionsSigned: true, idpMetadata: { entityID: "https://idp.example.net/entity" }, spMetadata: {} } });
await tryIt("9. register runtime provider with a deploy-time id", () => auth.api.registerSSOProvider({ body: samlBody("corp"), headers: adminH }));
await tryIt("9. register runtime SAML provider", async () => { const r = await auth.api.registerSSOProvider({ body: samlBody("runtime-saml"), headers: adminH }); return { providerId: r.providerId, keys: Object.keys(r) }; });
log("9. stored row", (await q(`select "providerId", "userId", "organizationId", domain, left("samlConfig", 120) saml from auth."ssoProvider"`)));
await tryIt("9. update runtime provider", async () => (await auth.api.updateSSOProvider({ body: { providerId: "runtime-saml", domain: "example.org" }, headers: adminH })).domain);
// a plain member tries
const m2 = await auth.api.createUser({ body: { email: "dave@example.org", password: "dave-password-1234", name: "Dave", role: "user" } });
await auth.api.addMember({ body: { userId: m2.user.id, role: "member", organizationId: org.id } });
const daveH = await signIn("dave@example.org", "dave-password-1234");
await tryIt("9. member registers a provider", () => auth.api.registerSSOProvider({ body: samlBody("dave-saml"), headers: daveH }));
await tryIt("9. member updates the runtime provider", () => auth.api.updateSSOProvider({ body: { providerId: "runtime-saml", domain: "dave.com" }, headers: daveH }));
await tryIt("9. member lists providers", async () => (await auth.api.listSSOProviders({ headers: daveH })).providers.length);
await tryIt("9. delete runtime provider", () => auth.api.deleteSSOProvider({ body: { providerId: "runtime-saml" }, headers: adminH }));
await pg.close();

// Identity plan (2026-12-02): what the plan's SCIM design rests on, on a bare Better Auth 1.7.29 with PGlite.
// Needs idp.key beside idp.crt: make both again as ../../identity.md says. Run: node p4-plan-deprovision.mjs
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { organization, admin } from "better-auth/plugins";
import { sso } from "@better-auth/sso";
import { acquireActiveSCIMUserLink, scim } from "@better-auth/scim";
import * as samlifyNs from "samlify";

const samlify = samlifyNs.default ?? samlifyNs;
const BASE = "http://localhost:3000";
const AUTH = `${BASE}/api/auth`;
const TOKEN = "static-scim-token-0123456789abcdef";
const OURS = "Deactivated by the identity provider";
const key = readFileSync("idp.key", "utf8"), cert = readFileSync("idp.crt", "utf8");
const pg = new PGlite();
const pending = new AsyncLocalStorage();
const order = [];
let self, orgId;

const idp = samlify.IdentityProvider({
  entityID: "https://idp.example.test/entity", privateKey: key, signingCert: cert, isAssertionEncrypted: false,
  singleSignOnService: [{ Binding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect", Location: "https://idp.example.test/sso" }],
});

const auth = betterAuth({
  baseURL: BASE,
  secret: "x".repeat(16) + "proto-secret-not-real-0123456789",
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  emailAndPassword: { enabled: true, disableSignUp: true },
  logger: { level: "error", log: () => {} },
  databaseHooks: {
    session: { delete: { after: async () => order.push("session.delete.after") } },
    user: { update: { after: async (u) => order.push(`user.update.after email=${u.email}`) } },
  },
  plugins: [
    organization({ teams: { enabled: true } }), admin(),
    sso({
      providersLimit: 0,
      defaultSSO: [{ providerId: "saml", domain: "example.com", samlConfig: {
        issuer: `${BASE}/sp/saml`, entryPoint: "https://idp.example.test/sso", callbackUrl: "/app",
        wantAssertionsSigned: true, idpMetadata: { metadata: idp.getMetadata() }, spMetadata: {},
      } }],
      organizationProvisioning: { disabled: true },
      saml: { requireTimestamps: true, algorithms: { onDeprecated: "reject" } },
      // The planned rule for the provider the directory is paired with: find the person as today
      // (by this provider's account, else by email), then let the plugin vouch for their SCIM row.
      resolveUser: async (input, { database }) => {
        const email = input.providerUser.email.toLowerCase();
        const account = await database.findOne({ model: "account", where: [{ field: "providerId", value: input.providerId }, { field: "accountId", value: input.accountKey.accountId }] });
        const user = await database.findOne({ model: "user", where: account === null ? [{ field: "email", value: email }] : [{ field: "id", value: account.userId }] });
        if (user === null) { order.push("resolveUser: nobody, the join rule decides"); return { action: "reject", code: "JOIN_RULE" }; }
        const row = await database.findOne({ model: "scimUser", where: [{ field: "userId", value: user.id }, { field: "connectionId", value: "directory" }] });
        if (row === null) { order.push("resolveUser: not pushed, the join rule decides"); return { action: "reject", code: "JOIN_RULE" }; }
        const link = row.externalId ? await acquireActiveSCIMUserLink({ connectionId: "directory", externalId: row.externalId }, { database }) : null;
        order.push(`resolveUser: pushed, externalId=${row.externalId}, link=${link === null ? "none" : link.userId === user.id ? "this user" : "another user"}`);
        if (link === null || link.userId !== user.id) return { action: "reject", code: "ACCOUNT_DISABLED" };
        return account === null ? { action: "link", userId: user.id, profile: "preserve" } : { action: "continue" };
      },
    }),
    scim({
      connections: [{ id: "directory", credentials: [{ type: "bearer", id: "t1", token: TOKEN, scopes: ["scim.users.read", "scim.users.write"] }] }],
      identity: {
        // An existing person is taken over only for an address in the paired provider's domains.
        resolveUser: async ({ resource }, { database }) => {
          const email = (resource.emails?.find((e) => e.primary) ?? resource.emails?.[0])?.value?.toLowerCase() ?? resource.userName.toLowerCase();
          const user = await database.findOne({ model: "user", where: [{ field: "email", value: email }] });
          order.push(`scim resolveUser email=${email} existing=${user !== null}`);
          return user !== null && email.endsWith("@example.com") ? { action: "link", userId: user.id, profile: "manage" } : { action: "create" };
        },
        reconcileUser: async (state, { database }) => {
          const ctx = await self.$context;
          const user = await database.findOne({ model: "user", where: [{ field: "id", value: state.userId }] });
          const member = await database.findOne({ model: "member", where: [{ field: "userId", value: state.userId }] });
          order.push(`reconcile active=${state.active} sources=${state.sources.length} store=${pending.getStore() !== undefined}`);
          if (state.active) {
            if (user.banned && user.banReason === OURS) await ctx.internalAdapter.updateUser(state.userId, { banned: false, banReason: null });
            if (member === null && !(user.banned && user.banReason !== OURS)) {
              await database.create({ model: "member", data: { organizationId: orgId, userId: state.userId, role: "member", createdAt: new Date() } });
              pending.getStore()?.push({ type: "scim.provisioned", subjectId: state.userId });
            }
            return;
          }
          if (user.banned) return;
          await ctx.internalAdapter.updateUser(state.userId, { banned: true, banReason: OURS, banExpires: null });
          await database.deleteMany({ model: "teamMember", where: [{ field: "userId", value: state.userId }] });
          await database.deleteMany({ model: "member", where: [{ field: "userId", value: state.userId }] });
          pending.getStore()?.push({ type: "scim.deprovisioned", subjectId: state.userId });
        },
      },
    }),
  ],
});
self = auth;
await (await getMigrations(auth.options)).runMigrations();
const log = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v, null, 1));
const q = async (sql, p) => (await pg.query(sql, p)).rows;

await auth.api.createUser({ body: { email: "admin@example.org", password: "deploy-time-password-123", name: "Admin", role: "admin" } });
const r0 = await auth.api.signInEmail({ body: { email: "admin@example.org", password: "deploy-time-password-123" }, asResponse: true });
const adminH = new Headers({ cookie: r0.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
orgId = (await auth.api.createOrganization({ body: { name: "Acme", slug: "acme" }, headers: adminH })).id;

// What the server's route would do: run the handler inside a store, then act on what the callback left, after the commit.
async function scimReq(method, path, body, token = TOKEN) {
  order.length = 0;
  const events = [];
  const r = await pending.run(events, () => auth.handler(new Request(`${AUTH}/scim/v2${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/scim+json" } : {}) }, body: body ? JSON.stringify(body) : undefined })));
  const ownHandle = await Promise.race([pg.query("select 1").then(() => "answered"), new Promise((res) => setTimeout(() => res("no answer in 3 s"), 3000))]);
  return { status: r.status, json: await r.json().catch(() => null), events, order: [...order], ownHandleAfterTheHandler: ownHandle };
}
const patch = (id, Operations) => scimReq("PATCH", `/Users/${id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations });
const state = async (userId) => ({
  ...(await q(`select email, banned, "banReason", "emailVerified" from auth."user" where id=$1`, [userId]))[0],
  sessions: (await q(`select count(*)::int n from auth.session where "userId"=$1`, [userId]))[0].n,
  member: (await q(`select role from auth.member where "userId"=$1`, [userId])).map((m) => m.role),
  accounts: (await q(`select "providerId", "accountId" from auth.account where "userId"=$1`, [userId])),
  scimActive: (await q(`select active from auth."scimUser" where "userId"=$1`, [userId])).map((s) => s.active),
});
async function samlSignIn(nameId) {
  order.length = 0;
  const started = await auth.api.signInSSO({ body: { providerId: "saml", callbackURL: "/app" }, asResponse: true });
  const u = new URL((await started.json()).url);
  const requestId = /ID="([^"]+)"/.exec(inflateRawSync(Buffer.from(u.searchParams.get("SAMLRequest"), "base64")).toString())[1];
  const meta = await (await auth.handler(new Request(`${AUTH}/sso/saml2/sp/metadata?providerId=saml`))).text();
  const res = await idp.createLoginResponse(samlify.ServiceProvider({ metadata: meta }), { extract: { request: { id: requestId } } }, "post", { email: nameId });
  const r = await auth.handler(new Request(`${AUTH}/sso/saml2/sp/acs/saml`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ SAMLResponse: res.context, RelayState: u.searchParams.get("RelayState") }) }));
  return { status: r.status, location: r.headers.get("location"), session: r.headers.getSetCookie().some((c) => c.includes("session_token=") && !c.includes("Max-Age=0")), order: [...order] };
}

// 1. A pushed person is a member in the same request.
const c = await scimReq("POST", "/Users", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: "carol@example.com", externalId: "entra-object-id-1", emails: [{ value: "carol@example.com", primary: true }], active: true });
const scimId = c.json.id;
const userId = (await q(`select "userId" from auth."scimUser" where id=$1`, [scimId]))[0].userId;
log("1. create", { status: c.status, events: c.events, order: c.order, ownHandleAfterTheHandler: c.ownHandleAfterTheHandler });
log("1. after create", await state(userId));

// 2. The SCIM-made user signs in through the paired SAML provider.
log("2. SAML sign-in of the pushed user", await samlSignIn("carol@example.com"));
log("2. after sign-in", await state(userId));
log("2. SAML sign-in of someone the directory never pushed", await samlSignIn("mallory@example.com"));
log("2. SAML sign-in of the pushed user again", await samlSignIn("carol@example.com"));

// 3. Deactivation, with a session open.
const d = await patch(scimId, [{ op: "replace", path: "active", value: false }]);
log("3. deactivate", { status: d.status, events: d.events, order: d.order, ownHandleAfterTheHandler: d.ownHandleAfterTheHandler });
log("3. after deactivate", await state(userId));
log("3. SAML sign-in while deactivated", await samlSignIn("carol@example.com"));
const d2 = await patch(scimId, [{ op: "replace", path: "active", value: false }]);
log("3. the same deactivation again", { status: d2.status, events: d2.events, order: d2.order });

// 4. Reactivation.
const a = await patch(scimId, [{ op: "replace", path: "active", value: true }]);
log("4. reactivate", { status: a.status, events: a.events, order: a.order });
log("4. after reactivate", await state(userId));
log("4. SAML sign-in after reactivation", await samlSignIn("carol@example.com"));

// 5. The directory changes the email.
const e = await patch(scimId, [{ op: "replace", path: "userName", value: "carol.new@example.com" }, { op: "replace", path: "emails", value: [{ value: "carol.new@example.com", primary: true }] }]);
log("5. email change", { status: e.status, events: e.events, order: e.order });
log("5. after email change", await state(userId));

// 6. A token without the group scopes, and a wrong token.
log("6. groups with a users-only token", (await scimReq("GET", "/Groups")).status);
log("6. a wrong token", (await scimReq("GET", "/Users", undefined, "not-the-token-0123456789abcdef000")).status);

// 7. Delete, with a session open.
await (await auth.$context).internalAdapter.createSession(userId);
const x = await scimReq("DELETE", `/Users/${scimId}`);
log("7. delete", { status: x.status, events: x.events, order: x.order });
log("7. after delete", await state(userId));

// 8. The directory creates the same person again.
const c2 = await scimReq("POST", "/Users", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: "carol.new@example.com", externalId: "entra-object-id-1", emails: [{ value: "carol.new@example.com", primary: true }], active: true });
log("8. create again with the same externalId", { status: c2.status, sameUser: (await q(`select "userId" from auth."scimUser" where id=$1`, [c2.json?.id]))[0]?.userId === userId, events: c2.events, order: c2.order });
log("8. after create again", await state(userId));

// 9. People who were here before the directory was connected.
const mk = async (email, role) => {
  const u = await auth.api.createUser({ body: { email, password: "deploy-time-password-123", name: email, role: "user" } });
  await auth.api.addMember({ body: { userId: u.user.id, role, organizationId: orgId } });
  return u.user.id;
};
const daveId = await mk("dave@example.com", "editor");
const eveId = await mk("eve@other.test", "member");
const push = (email, externalId) => scimReq("POST", "/Users", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: email, externalId, emails: [{ value: email, primary: true }], active: true });
const pd = await push("dave@example.com", "entra-object-id-2");
log("9. push an existing member inside the domain", { status: pd.status, linked: (await q(`select "userId" from auth."scimUser" where id=$1`, [pd.json?.id]))[0]?.userId === daveId, events: pd.events, order: pd.order });
log("9. the existing member afterwards", await state(daveId));
const pe = await push("eve@other.test", "entra-object-id-3");
log("9. push an existing member outside the domain", { status: pe.status, scimType: pe.json?.scimType, order: pe.order });
const dd = await patch(pd.json.id, [{ op: "replace", path: "active", value: false }]);
log("9. deactivate the linked member", { status: dd.status, events: dd.events });
log("9. the linked member afterwards", await state(daveId));
process.exit(0);

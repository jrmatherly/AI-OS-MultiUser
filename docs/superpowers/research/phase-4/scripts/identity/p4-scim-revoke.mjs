// Phase 4 identity research: can our own revocation run inside the SCIM plugin's transaction on PGlite?
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth, getCurrentAdapter } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { organization, admin } from "better-auth/plugins";
import { scim } from "@better-auth/scim";

const BASE = "http://localhost:3000";
const TOKEN = "static-scim-token-0123456789abcdef";
const pg = new PGlite();
const mode = { throwAfter: false, outsideQuery: false };
const notes = [];
let self;

const auth = betterAuth({
  baseURL: BASE,
  secret: "x".repeat(16) + "proto-secret-not-real-0123456789",
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  emailAndPassword: { enabled: true, disableSignUp: true },
  logger: { level: "error", log: () => {} },
  databaseHooks: { session: { delete: { after: async () => notes.push("session.delete.after") } } },
  plugins: [
    organization({ teams: { enabled: true } }), admin(),
    scim({
      connections: [{ id: "deploy", credentials: [{ type: "bearer", id: "c1", token: TOKEN }] }],
      identity: {
        reconcileUser: async (state, { database }) => {
          if (state.active) return;
          const ctx = await self.$context;
          notes.push(`ambient adapter is the transaction: ${(await getCurrentAdapter(ctx.adapter)) !== ctx.adapter}`);
          // what removeMember does, without a caller: ban, then the member and team rows
          await ctx.internalAdapter.updateUser(state.userId, { banned: true, banReason: "Deactivated by the identity provider", banExpires: null });
          await database.deleteMany({ model: "teamMember", where: [{ field: "userId", value: state.userId }] });
          await database.deleteMany({ model: "member", where: [{ field: "userId", value: state.userId }] });
          if (mode.outsideQuery) {
            // a write on the app's own handle, as the audit log would make
            const r = await Promise.race([pg.query("select 1 as ok").then(() => "answered"), new Promise((res) => setTimeout(() => res("no answer in 3 s"), 3000))]);
            notes.push(`query on the database's own handle inside the transaction: ${r}`);
          }
          if (mode.throwAfter) throw new Error("boom");
        },
      },
    }),
  ],
});
self = auth;
await (await getMigrations(auth.options)).runMigrations();
const log = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v, null, 1));
const q = async (sql, p) => (await pg.query(sql, p)).rows;

const adminUser = await auth.api.createUser({ body: { email: "admin@example.org", password: "deploy-time-password-123", name: "Admin", role: "admin" } });
const r0 = await auth.api.signInEmail({ body: { email: "admin@example.org", password: "deploy-time-password-123" }, asResponse: true });
const adminH = new Headers({ cookie: r0.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
const org = await auth.api.createOrganization({ body: { name: "Acme", slug: "acme" }, headers: adminH });
const team = await auth.api.createTeam({ body: { name: "Red", organizationId: org.id }, headers: adminH });

const scimReq = async (method, path, body) => {
  const r = await auth.handler(new Request(`${BASE}/api/auth/scim/v2${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/scim+json" } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: r.status, json: await r.json().catch(() => null) };
};
const patchActive = (id, value) => scimReq("PATCH", `/Users/${id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value }] });
const state = async (userId) => ({
  banned: (await q(`select banned from auth."user" where id=$1`, [userId]))[0]?.banned,
  sessions: (await q(`select count(*)::int n from auth.session where "userId"=$1`, [userId]))[0].n,
  member: (await q(`select count(*)::int n from auth.member where "userId"=$1`, [userId]))[0].n,
  teams: (await q(`select count(*)::int n from auth."teamMember" where "userId"=$1`, [userId]))[0].n,
  scimActive: (await q(`select active from auth."scimUser" where "userId"=$1`, [userId]))[0]?.active,
});

const c = await scimReq("POST", "/Users", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: "carol@example.com", externalId: "ext-carol", emails: [{ value: "carol@example.com", primary: true }], active: true });
const userId = (await q(`select "userId" from auth."scimUser" where id=$1`, [c.json.id]))[0].userId;
await auth.api.addMember({ body: { userId, role: "member", organizationId: org.id, teamId: team.id } });
const ctx = await auth.$context;
await ctx.internalAdapter.createSession(userId);
log("before", await state(userId));

mode.throwAfter = true;
notes.length = 0;
log("deactivate, our code throws at the end", { status: (await patchActive(c.json.id, false)).status, notes });
log("after the failed request (all rolled back?)", await state(userId));

mode.throwAfter = false;
notes.length = 0;
const t0 = Date.now();
log("deactivate, our code succeeds", { status: (await patchActive(c.json.id, false)).status, ms: Date.now() - t0, notes });
log("after one request", await state(userId));

// reactivation: the plugin does not undo our ban
log("reactivate", { status: (await patchActive(c.json.id, true)).status });
log("after reactivation", await state(userId));

// the app's own handle inside the transaction
await ctx.internalAdapter.updateUser(userId, { banned: false });
mode.outsideQuery = true;
notes.length = 0;
const done = await Promise.race([patchActive(c.json.id, false).then((r) => r.status), new Promise((res) => setTimeout(() => res("request did not finish in 8 s"), 8000))]);
log("deactivate with a query on the database's own handle inside the callback", { result: done, notes });
process.exit(0);

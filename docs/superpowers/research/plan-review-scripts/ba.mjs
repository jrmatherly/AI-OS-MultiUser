// Checks 2 (columns), 3, 8, 9: Better Auth 1.7.28 with the plan's Task 5 options on PGlite.
import { PGlite } from "@electric-sql/pglite";
import { Kysely, PGliteDialect, sql } from "kysely";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { organization, admin } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements as orgDefaults, ownerAc, adminAc as orgAdminAc, memberAc } from "better-auth/plugins/organization/access";
import { defaultStatements as adminDefaults } from "better-auth/plugins/admin/access";
import { getMigrations } from "better-auth/db/migration";

const MODE = process.argv[2] ?? "noschema"; // noschema | precreated
const pg = new PGlite();
if (MODE === "precreated") await pg.exec("create role aios_owner; create role aios_auth; create schema auth authorization aios_auth;");
const PUBLIC_URL = "http://localhost:8787";
const events = [];
const orgAc = createAccessControl({ ...orgDefaults, notes: ["read", "write-org"], skill: ["approve"] });
const roles = {
  owner: orgAc.newRole({ ...ownerAc.statements, notes: ["read", "write-org"], skill: ["approve"] }),
  admin: orgAc.newRole({ ...orgAdminAc.statements, notes: ["read", "write-org"] }),
  editor: orgAc.newRole({ ...memberAc.statements, notes: ["read", "write-org"] }),
  member: orgAc.newRole({ ...memberAc.statements, notes: ["read"] }),
};
const adminAcl = createAccessControl(adminDefaults);
const adminRoles = {
  admin: adminAcl.newRole({ user: adminDefaults.user.filter(p => !p.startsWith("impersonate")), session: [...adminDefaults.session] }),
  user: adminAcl.newRole({ user: [], session: [] }),
};
let bootstrapped = false;
const auth = betterAuth({
  baseURL: PUBLIC_URL,
  secrets: [{ version: 1, value: "a".repeat(8) + "0123456789abcdefghijklmnopqrstuvwxyz" }],
  trustedOrigins: [PUBLIC_URL],
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, revokeSessionsOnPasswordReset: true },
  user: { additionalFields: { mustChangePassword: { type: "boolean", defaultValue: false, input: false } } },
  session: { expiresIn: 604800, updateAge: 86400, cookieCache: { enabled: true, maxAge: 60 } },
  rateLimit: { enabled: true, storage: "database" },
  advanced: { ipAddress: { ipAddressHeaders: ["x-real-ip"] }, useSecureCookies: false },
  disabledPaths: ["/admin/impersonate-user", "/admin/stop-impersonating"],
  databaseHooks: {
    session: { delete: { after: async (s, ctx) => events.push({ hook: "session.delete.after", path: ctx?.path, keys: Object.keys(s), userId: s.userId, id: s.id }) } },
  },
  hooks: { after: createAuthMiddleware(async (ctx) => { events.push({ hook: "after", path: ctx.path }); }) },
  plugins: [
    organization({
      ac: orgAc, roles, teams: { enabled: true }, organizationLimit: 1, disableOrganizationDeletion: true,
      invitationExpiresIn: 604800, allowUserToCreateOrganization: async () => !bootstrapped,
      organizationHooks: {
        afterAddTeamMember: async (d) => events.push({ hook: "afterAddTeamMember", keys: Object.keys(d) }),
        afterRemoveTeamMember: async (d) => events.push({ hook: "afterRemoveTeamMember", keys: Object.keys(d) }),
        afterUpdateMemberRole: async (d) => events.push({ hook: "afterUpdateMemberRole", keys: Object.keys(d), prev: d.previousRole, role: d.member?.role }),
        afterRemoveMember: async (d) => events.push({ hook: "afterRemoveMember", keys: Object.keys(d) }),
      },
    }),
    admin({ ac: adminAcl, roles: adminRoles, adminRoles: ["admin"] }),
  ],
});
const show = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v));
const err = (e) => ({ name: e?.constructor?.name, status: e?.status, statusCode: e?.statusCode, body: e?.body, message: e?.message });
const tryIt = async (k, fn) => { try { show(k, await fn()); } catch (e) { show(k + " -> THREW", err(e)); } };

// ---- 3: migrations and schema
const m = await getMigrations(auth.options).catch(e => { show("getMigrations THREW", err(e)); process.exit(1); });
await tryIt("runMigrations (" + MODE + ")", async () => { await m.runMigrations(); return m.toBeCreated.map(t => t.table); });
show("tables by schema", (await pg.query(`select table_schema s, string_agg(table_name, ',' order by table_name) t from information_schema.tables where table_schema not in ('pg_catalog','information_schema') group by 1`)).rows);
show("table owners", (await pg.query(`select schemaname, tableowner, count(*)::int from pg_tables where schemaname='auth' group by 1,2`)).rows);
show("schema owner", (await pg.query(`select nspname, nspowner::regrole::text from pg_namespace where nspname in ('auth','app','public')`)).rows);
show("search_path", (await pg.query("show search_path")).rows);
for (const t of ["member", "team", "teamMember", "session", "user", "invitation", "rateLimit", "account"]) {
  const r = await pg.query(`select string_agg(column_name || ':' || data_type, ', ' order by ordinal_position) c from information_schema.columns where table_schema='auth' and table_name=$1`, [t]);
  console.log(`  auth."${t}": ${r.rows[0].c}`);
}

// ---- 8: sign-up refused
await tryIt("signUpEmail with disableSignUp", () => auth.api.signUpEmail({ body: { email: "x@example.com", password: "long-enough-pw", name: "X" } }));

// ---- 9: createUser without a session
await tryIt("createUser no headers", async () => (await auth.api.createUser({ body: { email: "ops@example.com", password: "a-long-password", name: "Ops", role: "admin", data: { mustChangePassword: true } } })).user);
const signIn = async (email, password) => {
  const r = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
  if (!r.ok) throw new Error("sign-in " + r.status + " " + await r.text());
  return new Headers({ cookie: r.headers.getSetCookie().map(c => c.split(";")[0]).filter(c => !c.includes("session_data")).join("; ") });
};
const adminH = await signIn("ops@example.com", "a-long-password");
show("sign-in as mustChangePassword user (Better Auth itself does not block)", "ok");
const org = await auth.api.createOrganization({ body: { name: "Example", slug: "example" }, headers: adminH });
bootstrapped = true;
await tryIt("second org after bootstrap (user already in one org)", () => auth.api.createOrganization({ body: { name: "Two", slug: "two" }, headers: adminH }));
await tryIt("createOrganization server-side with userId, no headers", async () => auth.api.createOrganization({ body: { name: "Three", slug: "three", userId: (await auth.api.getSession({ headers: adminH })).user.id } }));

// impersonate
await tryIt("impersonateUser via api", () => auth.api.impersonateUser({ body: { userId: "nobody" }, headers: adminH }));
const r = await auth.handler(new Request(`${PUBLIC_URL}/api/auth/admin/impersonate-user`, { method: "POST", headers: { cookie: adminH.get("cookie"), "content-type": "application/json", origin: PUBLIC_URL }, body: "{}" }));
show("impersonate via handler", r.status);

// invitations + acceptance
await auth.api.setActiveOrganization({ body: { organizationId: org.id }, headers: adminH });
const inv = await auth.api.createInvitation({ body: { email: "bob@example.com", role: "editor", organizationId: org.id }, headers: adminH });
show("invitation", { status: inv.status, role: inv.role });
await tryIt("createInvitation with role 'admin' (plan allows admin role)", () => auth.api.createInvitation({ body: { email: "adm@example.com", role: "admin", organizationId: org.id }, headers: adminH }).then(i => i.role));
await tryIt("createInvitation with two roles", () => auth.api.createInvitation({ body: { email: "two@example.com", role: ["editor", "admin"], organizationId: org.id }, headers: adminH }).then(i => i.role));
const bob = (await auth.api.createUser({ body: { email: "bob@example.com", password: "bob-long-password", name: "Bob" } })).user;
show("bob emailVerified after createUser", bob.emailVerified);
const bobH = await signIn("bob@example.com", "bob-long-password");
await tryIt("acceptInvitation unverified email", () => auth.api.acceptInvitation({ body: { invitationId: inv.id }, headers: bobH }).then(x => ({ role: x.member.role })));
// mismatched email
const inv2 = await auth.api.createInvitation({ body: { email: "carol@example.com", role: "member", organizationId: org.id }, headers: adminH });
const mal = (await auth.api.createUser({ body: { email: "mallory@example.com", password: "mallory-long-pw", name: "M" } })).user;
await tryIt("acceptInvitation with a different email", async () => auth.api.acceptInvitation({ body: { invitationId: inv2.id }, headers: await signIn("mallory@example.com", "mallory-long-pw") }));
await tryIt("acceptInvitation a second time", () => auth.api.acceptInvitation({ body: { invitationId: inv.id }, headers: bobH }));
await tryIt("getInvitation server-side without session", () => auth.api.getInvitation({ query: { id: inv2.id } }));

// hasPermission shapes
await tryIt("hasPermission (plan shape, no organizationId, active org unset for bob)", () => auth.api.hasPermission({ headers: bobH, body: { permissions: { notes: ["write-org"] } } }));
await tryIt("hasPermission with organizationId", () => auth.api.hasPermission({ headers: bobH, body: { permissions: { notes: ["write-org"] }, organizationId: org.id } }));
await tryIt("member roles: comma role column", async () => (await pg.query(`select role from auth.member`)).rows);

// teams
const t1 = await auth.api.createTeam({ body: { name: "t1", organizationId: org.id }, headers: adminH });
const t2 = await auth.api.createTeam({ body: { name: "t2", organizationId: org.id }, headers: adminH });
events.length = 0;
for (const t of [t1, t2]) await auth.api.addTeamMember({ body: { teamId: t.id, userId: bob.id }, headers: adminH });
await tryIt("listUserTeams for bob", async () => (await auth.api.listUserTeams({ headers: bobH })).map(t => t.name));
await tryIt("bob (editor) adds himself to a team", () => auth.api.addTeamMember({ body: { teamId: t1.id, userId: bob.id }, headers: bobH }));
await auth.api.updateMemberRole({ body: { memberId: (await pg.query(`select id from auth.member where "userId"=$1`, [bob.id])).rows[0].id, role: "member", organizationId: org.id }, headers: adminH });
show("org hooks events", events.filter(e => e.hook !== "after"));

// rate limit table
show("rateLimit rows", (await pg.query(`select count(*)::int n from auth."rateLimit"`).catch(e => ({ rows: e.message }))).rows);

// ---- 8: session.delete.after on revokeUserSessions, banUser, setUserPassword, changePassword, signOut, removeMember
const evs = async (label, fn) => { events.length = 0; try { await fn(); } catch (e) { show(label + " THREW", err(e)); } show("events after " + label, events); };
await evs("revokeUserSessions", () => auth.api.revokeUserSessions({ body: { userId: bob.id }, headers: adminH }));
let bH = await signIn("bob@example.com", "bob-long-password");
await evs("setUserPassword", () => auth.api.setUserPassword({ body: { userId: bob.id, newPassword: "bob-new-password-1" }, headers: adminH }));
show("bob session after setUserPassword", (await auth.api.getSession({ headers: bH, query: { disableCookieCache: true } }))?.user?.email ?? null);
bH = await signIn("bob@example.com", "bob-new-password-1");
await evs("changePassword revokeOtherSessions:false", () => auth.api.changePassword({ body: { currentPassword: "bob-new-password-1", newPassword: "bob-new-password-2" }, headers: bH }));
await evs("changePassword revokeOtherSessions:true", () => auth.api.changePassword({ body: { currentPassword: "bob-new-password-2", newPassword: "bob-new-password-3", revokeOtherSessions: true }, headers: bH }));
bH = await signIn("bob@example.com", "bob-new-password-3");
await evs("changeEmail (default config)", () => auth.api.changeEmail({ body: { newEmail: "bob2@example.com" }, headers: bH }));
const ce = await auth.handler(new Request(`${PUBLIC_URL}/api/auth/change-email`, { method: "POST", headers: { cookie: bH.get("cookie"), "content-type": "application/json", origin: PUBLIC_URL }, body: JSON.stringify({ newEmail: "bob3@example.com" }) }));
show("HTTP /change-email default", `${ce.status} ${await ce.text()}`);
await evs("admin updateUser email (set-email perm)", () => auth.api.adminUpdateUser({ body: { userId: bob.id, data: { email: "bob4@example.com" } }, headers: adminH }));
const sUA = await auth.handler(new Request(`${PUBLIC_URL}/api/auth/admin/set-user-email`, { method: "POST", headers: { cookie: adminH.get("cookie"), "content-type": "application/json", origin: PUBLIC_URL }, body: JSON.stringify({ userId: bob.id, email: "bob5@example.com" }) }));
show("HTTP /admin/set-user-email", sUA.status);
show("bob email now", (await pg.query(`select email from auth."user" where id=$1`, [bob.id])).rows);
const bobEmail = (await pg.query(`select email from auth."user" where id=$1`, [bob.id])).rows[0].email;
bH = await signIn(bobEmail, "bob-new-password-3");
await evs("removeMember", () => auth.api.removeMember({ body: { memberIdOrEmail: bobEmail, organizationId: org.id }, headers: adminH }));
show("bob teamMember rows after removeMember", (await pg.query(`select count(*)::int n from auth."teamMember" where "userId"=$1`, [bob.id])).rows); show("bob session after removeMember", (await auth.api.getSession({ headers: bH, query: { disableCookieCache: true } }))?.user?.email ?? null);
await evs("banUser", () => auth.api.banUser({ body: { userId: bob.id }, headers: adminH }));
show("bob session after ban", (await auth.api.getSession({ headers: bH, query: { disableCookieCache: true } }))?.user?.email ?? null);
const oH = await signIn("mallory@example.com", "mallory-long-pw");
await evs("signOut", () => auth.api.signOut({ headers: oH }));
await evs("revokeSession (own)", async () => { const h = await signIn("mallory@example.com", "mallory-long-pw"); const s = await auth.api.getSession({ headers: h }); await auth.api.revokeSession({ body: { token: s.session.token }, headers: h }); });

// ---- 3: interference. App transaction with SET LOCAL ROLE while Better Auth queries.
await pg.exec("do $$ begin if not exists (select 1 from pg_roles where rolname='aios_app') then create role aios_app; end if; end $$; grant usage on schema auth to aios_app; grant select on auth.member to aios_app;");
const app = new Kysely({ dialect: new PGliteDialect({ pglite: pg }) });
const timeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT " + label + " after " + ms + "ms")), ms))]);
// a) concurrent: app tx holds role, Better Auth getSession runs concurrently
const seen = [];
const appTx = app.transaction().execute(async (trx) => {
  await sql`set local role aios_app`.execute(trx);
  seen.push("app: role set");
  await new Promise(r => setTimeout(r, 100));
  seen.push("app: still " + (await sql`select current_user u`.execute(trx)).rows[0].u);
});
const baQ = (async () => { await new Promise(r => setTimeout(r, 10)); seen.push("BA: start"); const s = await auth.api.getSession({ headers: adminH, query: { disableCookieCache: true } }); seen.push("BA: done " + s?.user?.email); })();
await Promise.all([appTx, baQ]).catch(e => seen.push("ERR " + e.message));
show("concurrent app tx + Better Auth query order", seen);
// b) nested: Better Auth call inside an app transaction (as bootstrap 'all in one transaction' implies)
await tryIt("Better Auth createUser inside an open app transaction", () => timeout(app.transaction().execute(async (trx) => {
  await sql`select 1`.execute(trx);
  return (await auth.api.createUser({ body: { email: "nested@example.com", password: "nested-long-pw", name: "N" } })).user.email;
}), 3000, "nested"));
process.exit(0);

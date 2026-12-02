// Phase 4 identity research: request shapes Microsoft Entra documents, against @better-auth/scim 1.7.29 on PGlite.
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { scim } from "@better-auth/scim";
const BASE = "http://localhost:3000", TOKEN = "static-scim-token-0123456789abcdef";
const pg = new PGlite();
const mk = (compat) => betterAuth({ baseURL: BASE, secret: "x".repeat(48), logger: { level: "error", log: () => {} },
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  rateLimit: { enabled: true, window: 10, max: 100 },
  plugins: [scim({ connections: [{ id: "deploy", credentials: [{ type: "bearer", id: "c1", token: TOKEN }] }], ...(compat ? { compatibility: { microsoftEntra: { acceptLegacyGroupSchema: true } } } : {}) })] });
const auth = mk(false);
await (await getMigrations(auth.options)).runMigrations();
const req = async (a, method, path, body, headers = {}) => {
  const r = await a.handler(new Request(`${BASE}/api/auth/scim/v2${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/scim+json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }));
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, type: r.headers.get("content-type"), json: j };
};
const log = (k, v) => console.log(`\n## ${k}\n`, JSON.stringify(v, null, 1));
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
// Entra's documented create body: enterprise extension, externalId = mailNickname, userName = UPN
const u = await req(auth, "POST", "/Users", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User", "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"], externalId: "jyoung", userName: "jyoung@contoso.example", active: true, displayName: "J Young", emails: [{ primary: true, type: "work", value: "jyoung@contoso.example" }], meta: { resourceType: "User" }, name: { formatted: "J Young", familyName: "Young", givenName: "J" }, "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { department: "Eng" } });
log("create user, Entra body", { status: u.status, type: u.type, id: u.json.id, detail: u.json.detail });
log("query externalId eq (Entra's match)", { total: (await req(auth, "GET", `/Users?filter=${encodeURIComponent('externalId eq "jyoung"')}`)).json.totalResults, none: (await req(auth, "GET", `/Users?filter=${encodeURIComponent('externalId eq "nobody"')}`)).json });
const g = await req(auth, "POST", "/Groups", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group", "http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group"], externalId: "8aa1a0c0-c4c3-4bc0-b4a5-2ef676900159", displayName: "Eng", meta: { resourceType: "Group" } });
log("create group, Entra legacy schema marker, default options", { status: g.status, detail: g.json.detail });
const compat = mk(true);
const g2 = await req(compat, "POST", "/Groups", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group", "http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group"], externalId: "8aa1a0c0-c4c3-4bc0-b4a5-2ef676900159", displayName: "Eng", meta: { resourceType: "Group" } });
log("same, with compatibility.microsoftEntra.acceptLegacyGroupSchema", { status: g2.status, id: g2.json.id, detail: g2.json.detail });
const gid = g2.json.id;
const add = await req(compat, "PATCH", `/Groups/${gid}`, { schemas: [PATCH], Operations: [{ op: "Add", path: "members", value: [{ $ref: null, value: u.json.id }] }] });
log("add member, Entra shape", { status: add.status, body: add.json === "" ? "(empty)" : add.json?.detail ?? Object.keys(add.json ?? {}) });
const rm = await req(compat, "PATCH", `/Groups/${gid}`, { schemas: [PATCH], Operations: [{ op: "Remove", path: "members", value: [{ $ref: null, value: u.json.id }] }] });
log("remove member, Entra shape without the feature flag", { status: rm.status, detail: rm.json?.detail });
log("group query, excludedAttributes=members", { r: (await req(compat, "GET", `/Groups?excludedAttributes=members&filter=${encodeURIComponent('displayName eq "Eng"')}`)).json?.Resources?.map((x) => Object.keys(x)) });
const multi = await req(auth, "PATCH", `/Users/${u.json.id}`, { schemas: [PATCH], Operations: [{ op: "Replace", path: "displayName", value: "Jo Young" }, { op: "Add", path: "name.givenName", value: "Jo" }, { op: "Replace", path: 'emails[type eq "work"].value', value: "jo@contoso.example" }] });
log("multi-op PATCH, Entra shape", { status: multi.status, detail: multi.json?.detail, displayName: multi.json?.displayName });
log("user email after the directory changed it", (await pg.query(`select email, "emailVerified" from auth."user"`)).rows);
// the default request ceiling from one address
let first429 = null;
for (let i = 1; i <= 130 && first429 === null; i++) { const r = await req(auth, "GET", `/Users/${u.json.id}`, null, { "x-forwarded-for": "203.0.113.9" }); if (r.status === 429) first429 = i; }
log("first 429 from one address with Better Auth's default limit (100 per 10 s)", { requestNumber: first429 });
process.exit(0);

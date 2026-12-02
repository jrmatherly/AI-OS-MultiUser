// Phase 4 identity research: SAML sign-in against a mock IdP (samlify), Better Auth 1.7.29 on PGlite.
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { organization, admin } from "better-auth/plugins";
import { sso } from "@better-auth/sso";
import * as samlifyNs from "samlify";

const samlify = samlifyNs.default ?? samlifyNs;
const BASE = "http://localhost:3000";
const AUTH = `${BASE}/api/auth`;
const IDP_ENTITY = "https://idp.example.test/entity";
const key = readFileSync("idp.key", "utf8"), cert = readFileSync("idp.crt", "utf8");
const otherKey = readFileSync("other.key", "utf8");
const resolved = [];
const provisioned = [];
const pg = new PGlite();

const mkIdp = (privateKey) => samlify.IdentityProvider({
  entityID: IDP_ENTITY, privateKey, signingCert: cert, isAssertionEncrypted: false,
  singleSignOnService: [{ Binding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect", Location: "https://idp.example.test/sso" }],
});
const idp = mkIdp(key);
const samlProvider = (providerId, wantAssertionsSigned) => ({
  providerId, domain: "example.com",
  samlConfig: {
    issuer: `${BASE}/sp/${providerId}`, entryPoint: "https://idp.example.test/sso", callbackUrl: "/app",
    wantAssertionsSigned, idpMetadata: { metadata: idp.getMetadata() }, spMetadata: {},
  },
});

const auth = betterAuth({
  baseURL: BASE,
  secret: "x".repeat(16) + "proto-secret-not-real-0123456789",
  database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
  emailAndPassword: { enabled: true, disableSignUp: true },
  logger: { level: "error", log: (level, msg, ...a) => console.log(`   [ba ${level}] ${msg} ${a.map((x) => (x instanceof Error ? x.message : JSON.stringify(x))).join(" ")}`) },
  plugins: [
    organization(), admin(),
    sso({
      providersLimit: 0,
      defaultSSO: [samlProvider("saml-strict", true), samlProvider("saml-loose", false)],
      organizationProvisioning: { disabled: true },
      provisionUserOnEveryLogin: true,
      resolveUser: async (input) => { resolved.push(input); return { action: "continue" }; },
      provisionUser: async ({ user, provider }) => { provisioned.push({ email: user.email, providerId: provider.providerId }); },
    }),
  ],
});
await (await getMigrations(auth.options)).runMigrations();
const log = (k, v) => console.log(`\n## ${k}\n`, typeof v === "string" ? v : JSON.stringify(v, null, 1));

const spMetaRes = await auth.handler(new Request(`${AUTH}/sso/saml2/sp/metadata?providerId=saml-strict`));
const spMeta = await spMetaRes.text();
log("SP metadata (strict)", spMeta);

async function start(providerId) {
  const r = await auth.api.signInSSO({ body: { providerId, callbackURL: "/app" }, asResponse: true });
  const { url } = await r.json();
  const u = new URL(url);
  const xml = inflateRawSync(Buffer.from(u.searchParams.get("SAMLRequest"), "base64")).toString();
  return { id: /ID="([^"]+)"/.exec(xml)[1], relayState: u.searchParams.get("RelayState"), xml, hasSignature: u.searchParams.has("Signature") };
}
async function respond(providerId, email, { signer = idp, requestId, mutate } = {}) {
  const meta = await (await auth.handler(new Request(`${AUTH}/sso/saml2/sp/metadata?providerId=${providerId}`))).text();
  const sp = samlify.ServiceProvider({ metadata: meta });
  const res = await signer.createLoginResponse(sp, requestId ? { extract: { request: { id: requestId } } } : {}, "post", { email });
  let xml = Buffer.from(res.context, "base64").toString();
  if (mutate) xml = mutate(xml);
  return Buffer.from(xml).toString("base64");
}
async function acs(providerId, SAMLResponse, RelayState) {
  const r = await auth.handler(new Request(`${AUTH}/sso/saml2/sp/acs/${providerId}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ SAMLResponse, ...(RelayState ? { RelayState } : {}) }),
  }));
  const cookies = r.headers.getSetCookie().map((c) => c.split(";")[0].split("=")[0]);
  return { status: r.status, location: r.headers.get("location"), sessionCookie: cookies.some((c) => c.includes("session_token")) };
}
const users = async () => (await pg.query(`select u.email, u."emailVerified", a."providerId", a."accountId" from auth."user" u left join auth.account a on a."userId"=u.id order by u."createdAt"`)).rows;

// a. valid, SP-initiated
const s1 = await start("saml-strict");
log("a. AuthnRequest", { id: s1.id, signed: s1.hasSignature, xml: s1.xml.slice(0, 400) });
const good = await respond("saml-strict", "alice@example.com", { requestId: s1.id });
const goodXml = Buffer.from(good, "base64").toString();
log("a. response signatures", { count: (goodXml.match(/<ds:Signature|<Signature/g) ?? []).length, assertionSigned: /<saml:Assertion[^>]*>[\s\S]*<ds:Signature/.test(goodXml) });
log("a. valid response", await acs("saml-strict", good, s1.relayState));
log("a. resolveUser input", resolved.at(-1));
log("a. provisionUser calls", provisioned);
log("a. users and accounts", await users());

// b. the same response again
log("b. replay of the same response", await acs("saml-strict", good, s1.relayState));

// c. no signature at all: sign with nothing by stripping every Signature element
const s2 = await start("saml-strict");
const stripped = await respond("saml-strict", "bob@example.com", { requestId: s2.id, mutate: (x) => x.replace(/<ds:Signature[\s\S]*?<\/ds:Signature>/g, "") });
log("c. unsigned response (strict)", await acs("saml-strict", stripped, s2.relayState));
const s2b = await start("saml-loose");
const strippedLoose = await respond("saml-loose", "bob@example.com", { requestId: s2b.id, mutate: (x) => x.replace(/<ds:Signature[\s\S]*?<\/ds:Signature>/g, "") });
log("c. unsigned response (wantAssertionsSigned false)", await acs("saml-loose", strippedLoose, s2b.relayState));

// d. signed by another key
const s3 = await start("saml-strict");
log("d. signed with a different key", await acs("saml-strict", await respond("saml-strict", "bob@example.com", { signer: mkIdp(otherKey), requestId: s3.id }), s3.relayState));

// e. comment injected into the signed NameID
const s4 = await start("saml-strict");
const victim = "mallory@example.com.evil.test";
const injected = await respond("saml-strict", victim, { requestId: s4.id, mutate: (x) => x.replaceAll("mallory@example.com.evil.test", "mallory@example.com<!---->.evil.test") });
const before = resolved.length;
log("e. comment injection", await acs("saml-strict", injected, s4.relayState));
log("e. email the server saw", resolved.length > before ? resolved.at(-1).providerUser.email : "(rejected before resolveUser)");

// f. tampered NameID after signing
const s5 = await start("saml-strict");
log("f. NameID changed after signing", await acs("saml-strict", await respond("saml-strict", "carol@example.com", { requestId: s5.id, mutate: (x) => x.replaceAll("carol@example.com", "admin@example.com") }), s5.relayState));

// g. a second, forged assertion placed beside the signed one
const s6 = await start("saml-strict");
const wrapped = await respond("saml-strict", "dave@example.com", { requestId: s6.id, mutate: (x) => {
  const a = /<saml:Assertion[\s\S]*<\/saml:Assertion>/.exec(x)[0];
  const forged = a.replace(/<ds:Signature[\s\S]*?<\/ds:Signature>/, "").replaceAll("dave@example.com", "admin@example.com").replace(/ID="[^"]+"/, 'ID="_forged"');
  return x.replace(a, forged + a);
} });
log("g. forged assertion beside the signed one", await acs("saml-strict", wrapped, s6.relayState));

// h. IdP-initiated: no InResponseTo, no RelayState
log("h. IdP-initiated response", await acs("saml-strict", await respond("saml-strict", "erin@example.com")));

// i. response for one provider posted to the other provider's ACS
const s7 = await start("saml-strict");
log("i. strict response posted to loose ACS", await acs("saml-loose", await respond("saml-strict", "frank@example.com", { requestId: s7.id }), s7.relayState));

// j. loose provider: assertion not signed, response signed? what samlify emits and whether it is accepted
const s8 = await start("saml-loose");
const loose = await respond("saml-loose", "gina@example.com", { requestId: s8.id });
log("j. loose provider response signatures", (Buffer.from(loose, "base64").toString().match(/<ds:Signature /g) ?? []).length);
log("j. loose provider accepted", await acs("saml-loose", loose, s8.relayState));

log("final users and accounts", await users());
log("verification rows by kind", (await pg.query(`select split_part(identifier, ':', 1) kind, count(*)::int n from auth.verification group by 1`)).rows);
await pg.close();

// Identity plan (2026-12-02): when does the SSO plugin notice a deploy-time SAML provider whose metadata or
// certificate is wrong? Better Auth 1.7.29 on PGlite. Needs idp.crt. Run: node p4-plan-saml-config.mjs
import { PGlite } from "@electric-sql/pglite";
import { PGliteDialect } from "kysely";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { sso } from "@better-auth/sso";
import { readFileSync } from "node:fs";
const cert = readFileSync("idp.crt", "utf8");
const mk = (samlConfig) => {
  const pg = new PGlite();
  return betterAuth({ baseURL: "http://localhost:3000", secret: "x".repeat(48),
    database: { dialect: new PGliteDialect({ pglite: pg }), type: "postgres", schemaName: "auth", transaction: true },
    logger: { level: "error", log: (l, m) => console.log("  [ba]", l, String(m).slice(0, 160)) },
    plugins: [sso({ providersLimit: 0, defaultSSO: [{ providerId: "saml", domain: "example.com", samlConfig }] })] });
};
const base = { issuer: "http://localhost:3000/saml/saml", entryPoint: "https://idp.example.test/sso", callbackUrl: "/", wantAssertionsSigned: true, spMetadata: {} };
for (const [name, idpMetadata, extra] of [
  ["metadata that is not XML", { metadata: "this is not xml" }, {}],
  ["metadata with no certificate", { metadata: '<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://idp.example.test/entity"><IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.example.test/sso"/></IDPSSODescriptor></EntityDescriptor>' }, {}],
  ["three fields, a certificate that is not one", { entityID: "https://idp.example.test/entity", cert: "not a certificate" }, {}],
  ["three fields, a real certificate", { entityID: "https://idp.example.test/entity", cert }, {}],
]) {
  console.log(`\n## ${name}`);
  let auth;
  try { auth = mk({ ...base, ...extra, idpMetadata }); await (await getMigrations(auth.options)).runMigrations(); console.log("  start: no error"); } catch (e) { console.log("  start: threw", e.message.slice(0, 200)); continue; }
  try { const r = await auth.api.signInSSO({ body: { providerId: "saml", callbackURL: "/" }, asResponse: true }); const t = await r.text(); console.log("  sign-in start:", r.status, t.slice(0, 200)); } catch (e) { console.log("  sign-in start: threw", e.message?.slice(0, 200)); }
  try { const r = await auth.handler(new Request("http://localhost:3000/api/auth/sso/saml2/sp/metadata?providerId=saml")); console.log("  our metadata:", r.status, (await r.text()).slice(0, 300)); } catch (e) { console.log("  our metadata: threw", e.message?.slice(0, 200)); }
}
process.exit(0);

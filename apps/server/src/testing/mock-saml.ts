import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { IdentityProvider, ServiceProvider } from "samlify";
import type { Kit } from "./kit.js";

export type MockSaml = {
  entityId: string;
  ssoUrl: string;
  certificate: string;
  otherCertificate: string;
};

type KeyPair = { key: string; certificate: string };

// Kept out of MockSaml, which is what a provider's configuration is built from.
const keysOf = new WeakMap<MockSaml, { key: string; otherKey: string }>();

function keyPair(dir: string, name: string): KeyPair {
  const key = join(dir, `${name}.key`);
  const certificate = join(dir, `${name}.crt`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      certificate,
      "-days",
      "2",
      "-subj",
      "/CN=idp.example.com",
    ],
    { stdio: "ignore" },
  );
  return {
    key: readFileSync(key, "utf8"),
    certificate: readFileSync(certificate, "utf8"),
  };
}

/** A SAML identity provider for tests: two key pairs, and nothing listening. */
export function startMockSaml(): MockSaml {
  const dir = mkdtempSync(join(tmpdir(), "aios-mock-saml-"));
  try {
    const main = keyPair(dir, "idp");
    const other = keyPair(dir, "other");
    const saml: MockSaml = {
      entityId: "https://idp.example.com/saml",
      ssoUrl: "https://idp.example.com/saml/sso",
      certificate: main.certificate,
      otherCertificate: other.certificate,
    };
    keysOf.set(saml, { key: main.key, otherKey: other.key });
    return saml;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type SamlUser = {
  nameId: string;
  attributes?: Record<string, string>;
};

export type SamlLoginOpts = {
  signedBy?: "other";
  sign?: "assertion" | "response-only";
  algorithm?: "sha256" | "sha1";
  omitConditionTimes?: boolean;
  mutate?(xml: string): string;
  unsolicited?: boolean;
  replay?: boolean;
  expiredAgoMs?: number;
  callbackURL?: string;
  oauthQuery?: string;
};

const ALGORITHMS = {
  sha256: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  sha1: "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
};

const escapeXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The browser cookie each start set, by its RelayState, so a post carries its own browser's. */
const startCookies = new Map<string, string>();

const randomIp = () => `10.${[0, 0, 0].map(() => randomBytes(1)[0]).join(".")}`;

/**
 * Starts at /sign-in/sso as the sign-in page does. Returns the AuthnRequest's
 * ID, the RelayState the provider is to send back, and the cookie the
 * starting browser now holds.
 */
export async function startSamlSignIn(
  kit: Pick<Kit, "deps">,
  providerId: string,
  opts: {
    callbackURL?: string;
    errorCallbackURL?: string | null;
    oauthQuery?: string;
  } = {},
): Promise<{
  requestId: string;
  relayState: string | null;
  cookie: string | undefined;
}> {
  const { auth, config } = kit.deps;
  const start = await auth.handler(
    new Request(`${config.publicUrl}/api/auth/sign-in/sso`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: config.publicUrl,
        [config.clientIpHeader]: randomIp(),
      },
      body: JSON.stringify({
        providerId,
        callbackURL: opts.callbackURL ?? "/",
        ...(opts.errorCallbackURL !== null && {
          errorCallbackURL: opts.errorCallbackURL ?? "/sign-in",
        }),
        ...(opts.oauthQuery !== undefined && { oauth_query: opts.oauthQuery }),
      }),
    }),
  );
  if (start.status !== 200) {
    throw new Error(`saml: sign-in returned ${start.status}`);
  }
  const url = new URL(((await start.json()) as { url: string }).url);
  const request = inflateRawSync(
    Buffer.from(url.searchParams.get("SAMLRequest") ?? "", "base64"),
  ).toString();
  const requestId = /\bID="([^"]+)"/.exec(request)?.[1];
  if (requestId === undefined) throw new Error("saml: no request ID");
  const relayState = url.searchParams.get("RelayState");
  const cookie = start.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith("aios.saml_start="));
  if (relayState !== null && cookie !== undefined) {
    startCookies.set(relayState, cookie);
  }
  return { requestId, relayState, cookie };
}

/** Our metadata for one provider, as the identity provider would download it. */
export async function spMetadata(
  kit: Pick<Kit, "deps">,
  providerId: string,
): Promise<Response> {
  const { auth, config } = kit.deps;
  return auth.handler(
    new Request(
      `${config.publicUrl}/api/auth/sso/saml2/sp/metadata?providerId=${encodeURIComponent(providerId)}`,
    ),
  );
}

/** The provider's signed answer for `providerId`, base64 as the form posts it. */
export async function signSamlResponse(
  kit: Pick<Kit, "deps">,
  saml: MockSaml,
  providerId: string,
  user: SamlUser,
  opts: SamlLoginOpts & { inResponseTo?: string } = {},
): Promise<string> {
  const keys = keysOf.get(saml);
  if (keys === undefined) throw new Error("saml: not a started mock");
  let metadata = await (await spMetadata(kit, providerId)).text();
  // samlify signs the Response alone when the SP does not ask for signed assertions.
  if (opts.sign === "response-only") {
    metadata = metadata.replace(
      'WantAssertionsSigned="true"',
      'WantAssertionsSigned="false"',
    );
  }
  const sp = ServiceProvider({ metadata });
  const other = opts.signedBy === "other";
  const idp = IdentityProvider({
    entityID: saml.entityId,
    privateKey: other ? keys.otherKey : keys.key,
    signingCert: other ? saml.otherCertificate : saml.certificate,
    requestSignatureAlgorithm: ALGORITHMS[opts.algorithm ?? "sha256"],
    isAssertionEncrypted: false,
    singleSignOnService: [
      {
        Binding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
        Location: saml.ssoUrl,
      },
    ],
    singleLogoutService: [
      {
        Binding: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
        Location: `${saml.ssoUrl}/logout`,
      },
    ],
  });
  const acs = `${kit.deps.config.publicUrl}/api/auth/sso/saml2/sp/acs/${providerId}`;
  const audience = sp.entityMeta.getEntityID();
  // An assertion that expired `expiredAgoMs` ago was issued five minutes before that.
  const issued = new Date(
    Date.now() -
      (opts.expiredAgoMs === undefined ? 0 : opts.expiredAgoMs + 300_000),
  );
  const expires = new Date(issued.getTime() + 300_000).toISOString();
  const instant = issued.toISOString();
  const inResponseTo =
    opts.inResponseTo === undefined
      ? ""
      : ` InResponseTo="${escapeXml(opts.inResponseTo)}"`;
  const attributes = Object.entries(user.attributes ?? {})
    .map(
      ([name, value]) =>
        `<saml:Attribute Name="${escapeXml(name)}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:unspecified"><saml:AttributeValue xsi:type="xs:string">${escapeXml(value)}</saml:AttributeValue></saml:Attribute>`,
    )
    .join("");
  const conditionTimes = opts.omitConditionTimes
    ? ""
    : ` NotBefore="${instant}" NotOnOrAfter="${expires}"`;
  const xml =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${randomUUID()}" Version="2.0" IssueInstant="${instant}" Destination="${acs}"${inResponseTo}>` +
    `<saml:Issuer>${escapeXml(saml.entityId)}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    `<saml:Assertion xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xs="http://www.w3.org/2001/XMLSchema" ID="_${randomUUID()}" Version="2.0" IssueInstant="${instant}">` +
    `<saml:Issuer>${escapeXml(saml.entityId)}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">${escapeXml(user.nameId)}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${expires}" Recipient="${acs}"${inResponseTo}/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions${conditionTimes}><saml:AudienceRestriction><saml:Audience>${escapeXml(audience)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${instant}" SessionIndex="_${randomUUID()}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    (attributes === ""
      ? ""
      : `<saml:AttributeStatement>${attributes}</saml:AttributeStatement>`) +
    `</saml:Assertion></samlp:Response>`;
  // The XML above replaces samlify's template, which then only signs it.
  const { context } = await idp.createLoginResponse(
    sp,
    { extract: {} },
    "post",
    {},
    () => ({ id: "", context: xml }),
  );
  const signed = Buffer.from(context, "base64").toString();
  return Buffer.from(opts.mutate ? opts.mutate(signed) : signed).toString(
    "base64",
  );
}

/**
 * Posts an answer to our ACS for `providerId` as the browser's form does: no
 * Origin of ours, and only the cookie the browser that started `relayState`
 * holds, unless `cookie` names another (or null for none).
 */
export function postSamlResponse(
  kit: Pick<Kit, "deps">,
  providerId: string,
  samlResponse: string,
  relayState: string | null,
  cookie: string | null = relayState === null
    ? null
    : (startCookies.get(relayState) ?? null),
): Promise<Response> {
  const { auth, config } = kit.deps;
  return auth.handler(
    new Request(`${config.publicUrl}/api/auth/sso/saml2/sp/acs/${providerId}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        [config.clientIpHeader]: randomIp(),
        // A browser's form post is a navigation, which some hooks look at.
        "sec-fetch-mode": "navigate",
        accept: "text/html",
        ...(cookie !== null && { cookie }),
      },
      body: new URLSearchParams({
        SAMLResponse: samlResponse,
        ...(relayState !== null && { RelayState: relayState }),
      }),
    }),
  );
}

/** Starts at /sign-in/sso as the page does (`errorCallbackURL: "/sign-in"`) and posts the provider's answer to our ACS. Returns the ACS response. */
export async function runSamlLogin(
  kit: Kit,
  saml: MockSaml,
  providerId: string,
  user: SamlUser,
  opts: SamlLoginOpts = {},
): Promise<Response> {
  const started = opts.unsolicited
    ? { requestId: undefined, relayState: null }
    : await startSamlSignIn(kit, providerId, opts);
  const answer = await signSamlResponse(kit, saml, providerId, user, {
    ...opts,
    inResponseTo: started.requestId,
  });
  const first = await postSamlResponse(
    kit,
    providerId,
    answer,
    started.relayState,
  );
  return opts.replay
    ? postSamlResponse(kit, providerId, answer, started.relayState)
    : first;
}

import { expect, test } from "vitest";
import { TEST_CERTIFICATE } from "../testing/saml-certificate.js";
import { ConfigError } from "./env.js";
import { parseProviders, parseSamlProviders } from "./providers.js";

const ISSUER = "https://idp.example.com/realms/main";

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: "entra",
    issuer: ISSUER,
    clientId: "app",
    clientSecret: "s3cret",
    domains: ["example.com"],
    join: "auto",
    ...overrides,
  };
}

test("parses two providers", () => {
  const json = JSON.stringify([
    provider({ defaultRole: "member" }),
    provider({
      id: "kc",
      clientId: "app2",
      domains: ["example.net"],
      join: "invite",
    }),
  ]);
  expect(
    parseProviders(json).map((p) => [p.id, p.join, p.defaultRole, p.trusted]),
  ).toEqual([
    ["entra", "auto", "member", false],
    ["kc", "invite", "member", false],
  ]);
});

test("rejects a duplicate provider id", () => {
  expect(() =>
    parseProviders(JSON.stringify([provider(), provider()])),
  ).toThrow(ConfigError);
});

test("rejects an empty domains list", () => {
  expect(() =>
    parseProviders(JSON.stringify([provider({ domains: [] })])),
  ).toThrow(ConfigError);
});

test("rejects a non-https issuer unless its host is localhost", () => {
  expect(() =>
    parseProviders(
      JSON.stringify([provider({ issuer: "http://idp.example.com" })]),
    ),
  ).toThrow(ConfigError);
  expect(() =>
    parseProviders(
      JSON.stringify([provider({ issuer: "http://localhost:4555" })]),
    ),
  ).not.toThrow();
});

function samlProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: "okta",
    domains: ["example.com"],
    join: "auto",
    trusted: true,
    entityId: "https://idp.example.com/entity",
    ssoUrl: "https://idp.example.com/sso",
    certificate: TEST_CERTIFICATE,
    ...overrides,
  };
}

const parseSaml = (overrides: Record<string, unknown> = {}) =>
  parseSamlProviders(JSON.stringify([samlProvider(overrides)]));

test("a SAML provider needs trusted true", () => {
  expect(() => parseSaml({ trusted: false })).toThrow(
    "Invalid AUTH_SAML_PROVIDERS[0][trusted]",
  );
  expect(() => parseSaml({ trusted: undefined })).toThrow(
    "Invalid AUTH_SAML_PROVIDERS[0][trusted]",
  );
});

test("a certificate that is not one is refused", () => {
  let error: unknown;
  try {
    parseSaml({ certificate: "not a certificate" });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(ConfigError);
  expect((error as ConfigError).message).toContain(
    "Invalid AUTH_SAML_PROVIDERS[0][certificate]",
  );
  expect((error as ConfigError).fields).toEqual(["certificate"]);
});

test("an http sign-in URL is refused off localhost", () => {
  expect(() => parseSaml({ ssoUrl: "http://idp.example.com/sso" })).toThrow(
    "Invalid AUTH_SAML_PROVIDERS[0][ssoUrl]",
  );
  expect(() =>
    parseSaml({ ssoUrl: "http://localhost:4555/sso" }),
  ).not.toThrow();
});

test("one certificate or a list", () => {
  expect(parseSaml()[0]?.certificates).toHaveLength(1);
  expect(
    parseSaml({ certificate: [TEST_CERTIFICATE, TEST_CERTIFICATE] })[0]
      ?.certificates,
  ).toHaveLength(2);
});

test("the label defaults to the id", () => {
  const [p] = parseSaml();
  expect([
    p?.label,
    p?.defaultRole,
    p?.emailAttribute,
    p?.nameAttribute,
  ]).toEqual(["okta", "member", "email", "displayName"]);
});

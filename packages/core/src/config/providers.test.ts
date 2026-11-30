import { expect, test } from "vitest";
import { ConfigError } from "./env.js";
import { parseProviders } from "./providers.js";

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

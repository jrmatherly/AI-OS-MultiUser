import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { TEST_CERTIFICATE } from "../testing/saml-certificate.js";
import { TRUSTED_PROXY_ENTRIES } from "../testing/trusted-proxies.js";
import { loadConfig, loadMigrationConfig } from "./config.js";
import { ConfigError } from "./env.js";

const base = {
  PUBLIC_URL: "https://notes.example.com",
  DATABASE_URL: "postgres://aios_app@db.example.com/aios",
  BETTER_AUTH_SECRETS: "1:0123456789abcdef0123456789abcdef",
  PERSONAL_KEY_PEPPER: Buffer.alloc(32, 7).toString("base64"),
};

test("rejects a pepper that is not 32 bytes", () => {
  expect(() => loadConfig({ ...base, PERSONAL_KEY_PEPPER: "AAAA" })).toThrow(
    ConfigError,
  );
});

test("rejects idle seconds outside 60..3600", () => {
  expect(() => loadConfig({ ...base, PERSONAL_IDLE_SECONDS: "30" })).toThrow(
    ConfigError,
  );
  expect(() =>
    loadConfig({ ...base, PERSONAL_IDLE_SECONDS: "60" }),
  ).not.toThrow();
  expect(() =>
    loadConfig({ ...base, PERSONAL_IDLE_SECONDS: "3600" }),
  ).not.toThrow();
});

test("rejects a non-https PUBLIC_URL unless it is localhost", () => {
  expect(() =>
    loadConfig({ ...base, PUBLIC_URL: "http://notes.example.com" }),
  ).toThrow(ConfigError);
  expect(() =>
    loadConfig({ ...base, PUBLIC_URL: "http://localhost:8787" }),
  ).not.toThrow();
});

test("no sign-in method is an error", () => {
  expect(() => loadConfig({ ...base, AUTH_PASSWORD_LOGIN: "false" })).toThrow(
    /no sign-in method/,
  );
});

const SAML_PROVIDERS = JSON.stringify([
  {
    id: "okta",
    domains: ["example.com"],
    join: "auto",
    trusted: true,
    entityId: "https://idp.example.com/entity",
    ssoUrl: "https://idp.example.com/sso",
    certificate: TEST_CERTIFICATE,
  },
]);

test("an id in both provider lists is refused", () => {
  const oidc = JSON.stringify([
    {
      id: "okta",
      issuer: "https://idp.example.com",
      clientId: "app",
      clientSecret: "s3cret",
      domains: ["example.com"],
      join: "auto",
    },
  ]);
  expect(() =>
    loadConfig({
      ...base,
      AUTH_OIDC_PROVIDERS: oidc,
      AUTH_SAML_PROVIDERS: SAML_PROVIDERS,
    }),
  ).toThrow(
    'Provider id "okta" is in both AUTH_OIDC_PROVIDERS and AUTH_SAML_PROVIDERS',
  );
});

test("a SAML provider alone is a sign-in method", () => {
  const config = loadConfig({
    ...base,
    AUTH_PASSWORD_LOGIN: "false",
    AUTH_SAML_PROVIDERS: SAML_PROVIDERS,
  });
  expect(config.samlProviders.map((p) => p.id)).toEqual(["okta"]);
});

test("an error message names the variable and never its value", () => {
  let message = "";
  try {
    loadConfig({ ...base, PERSONAL_KEY_PEPPER: "AAAA" });
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toContain("PERSONAL_KEY_PEPPER");
  expect(message).not.toContain("AAAA");
});

test("an empty AUTH_OAUTH_CLIENT_HOSTS keeps the default, and none lists no host", () => {
  expect(
    loadConfig({ ...base, AUTH_OAUTH_CLIENT_HOSTS: "" }).oauthClientHosts,
  ).toEqual(["claude.ai"]);
  expect(
    loadConfig({ ...base, AUTH_OAUTH_CLIENT_HOSTS: "none" }).oauthClientHosts,
  ).toEqual([]);
});

test("AUTH_OAUTH_CLIENTS is read, and unset lists no client", () => {
  expect(loadConfig(base).oauthClients).toEqual([]);
  const clients = [
    { id: "cursor", name: "Cursor", redirectUris: ["http://localhost/cb"] },
  ];
  expect(
    loadConfig({ ...base, AUTH_OAUTH_CLIENTS: JSON.stringify(clients) })
      .oauthClients,
  ).toEqual(clients);
});

test("AUTH_DESKTOP_SIGN_IN is true unset, false when false, and refused otherwise", () => {
  expect(loadConfig(base).desktopSignIn).toBe(true);
  expect(
    loadConfig({ ...base, AUTH_DESKTOP_SIGN_IN: "false" }).desktopSignIn,
  ).toBe(false);
  expect(() => loadConfig({ ...base, AUTH_DESKTOP_SIGN_IN: "no" })).toThrow(
    ConfigError,
  );
  expect(() => loadConfig({ ...base, AUTH_DESKTOP_SIGN_IN: "no" })).toThrow(
    /AUTH_DESKTOP_SIGN_IN/,
  );
});

test("AUTH_PASSKEYS is false unset, true when true, and refused otherwise", () => {
  expect(loadConfig(base).passkeys).toBe(false);
  expect(loadConfig({ ...base, AUTH_PASSKEYS: "true" }).passkeys).toBe(true);
  expect(loadConfig({ ...base, AUTH_PASSKEYS: "false" }).passkeys).toBe(false);
  expect(() => loadConfig({ ...base, AUTH_PASSKEYS: "yes" })).toThrow(
    /AUTH_PASSKEYS/,
  );
});

const migrationEnv = {
  PUBLIC_URL: "https://notes.example.com",
  DATABASE_URL: "postgres://aios_app@db.example.com/aios",
  AUTH_DATABASE_URL: "postgres://aios_auth@db.example.com/aios",
  MIGRATE_DATABASE_URL: "postgres://aios_owner@db.example.com/aios",
  BETTER_AUTH_SECRETS: "1:0123456789abcdef0123456789abcdef",
};

test("loadMigrationConfig accepts an environment with no pepper", () => {
  const config = loadMigrationConfig(migrationEnv);
  expect(config.migrateDatabaseUrl).toBe(migrationEnv.MIGRATE_DATABASE_URL);
  expect(config).not.toHaveProperty("personalKeyPepper");
});

test("loadMigrationConfig does not read the pepper's file", () => {
  expect(() =>
    loadMigrationConfig({
      ...migrationEnv,
      PERSONAL_KEY_PEPPER_FILE: "/nonexistent/aios/personal_key_pepper",
    }),
  ).not.toThrow();
});

test("loadMigrationConfig still refuses a missing auth secret", () => {
  const { BETTER_AUTH_SECRETS: _, ...env } = migrationEnv;
  expect(() => loadMigrationConfig(env)).toThrow(ConfigError);
  expect(() => loadMigrationConfig(env)).toThrow(/BETTER_AUTH_SECRETS/);
});

const assistantOn = {
  ASSISTANT_OPENSHELL_URL: "https://openshell.example.com:8080",
  ASSISTANT_IMAGE: "ghcr.io/example/sandbox:1.2.3",
  ASSISTANT_MODEL: "claude-sonnet-4-5",
  ASSISTANT_METER_URL: "http://127.0.0.1:8788",
};
const MODEL_KEY = "sk-model-key-value";
const METER_KEY = "meter-key-value-".padEnd(32, "x");
const keys = { ASSISTANT_MODEL_KEY: MODEL_KEY, ASSISTANT_METER_KEY: METER_KEY };

const failure = (env: Record<string, string>) => {
  try {
    loadConfig(env);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("loadConfig accepted it");
};

test("with the assistant on, both keys are required, and a meter key under 32 characters is refused", () => {
  const on = { ...base, ...assistantOn };
  expect(loadConfig({ ...on, ...keys }).assistantKeys).toEqual({
    model: MODEL_KEY,
    meter: METER_KEY,
  });
  const noModel = failure({ ...on, ASSISTANT_METER_KEY: METER_KEY });
  expect(noModel).toContain("ASSISTANT_MODEL_KEY");
  expect(noModel).not.toContain(METER_KEY);
  const noMeter = failure({ ...on, ASSISTANT_MODEL_KEY: MODEL_KEY });
  expect(noMeter).toContain("ASSISTANT_METER_KEY");
  expect(noMeter).not.toContain(MODEL_KEY);
  const short = METER_KEY.slice(0, 31);
  const tooShort = failure({ ...on, ...keys, ASSISTANT_METER_KEY: short });
  expect(tooShort).toContain("ASSISTANT_METER_KEY");
  expect(tooShort).not.toContain(short);
  expect(tooShort).not.toContain(MODEL_KEY);
});

test("a key is read from its file", () => {
  const dir = mkdtempSync(join(tmpdir(), "aios-keys-"));
  writeFileSync(join(dir, "model"), `${MODEL_KEY}\n`);
  writeFileSync(join(dir, "meter"), `${METER_KEY}\n`);
  expect(
    loadConfig({
      ...base,
      ...assistantOn,
      ASSISTANT_MODEL_KEY_FILE: join(dir, "model"),
      ASSISTANT_METER_KEY_FILE: join(dir, "meter"),
    }).assistantKeys,
  ).toEqual({ model: MODEL_KEY, meter: METER_KEY });
});

test("with the assistant off, no key is read", () => {
  const config = loadConfig({
    ...base,
    ASSISTANT_MODEL_KEY_FILE: "/nonexistent/aios/model_key",
    ASSISTANT_METER_KEY: "short",
  });
  expect(config.assistant).toBeUndefined();
  expect(config.assistantKeys).toBeUndefined();
});

test("a migration reads neither key nor its file", () => {
  const config = loadMigrationConfig({
    ...migrationEnv,
    ...assistantOn,
    ASSISTANT_MODEL_KEY_FILE: "/nonexistent/aios/model_key",
  });
  expect(config).not.toHaveProperty("assistantKeys");
});

test("loadConfig still refuses a missing pepper", () => {
  expect(() => loadConfig(migrationEnv)).toThrow(ConfigError);
  expect(() => loadConfig(migrationEnv)).toThrow(/PERSONAL_KEY_PEPPER/);
});

test("no trusted proxies by default", () => {
  expect(loadConfig(base).clientIpTrustedProxies).toEqual([]);
});

test("trusted proxies split on commas and spaces", () => {
  expect(
    loadConfig({
      ...base,
      CLIENT_IP_TRUSTED_PROXIES: "10.42.0.0/16, 192.0.2.7 2001:db8::/32",
    }).clientIpTrustedProxies,
  ).toEqual(["10.42.0.0/16", "192.0.2.7", "2001:db8::/32"]);
});

test("a trusted proxy that is an address or a range is accepted", () => {
  for (const value of TRUSTED_PROXY_ENTRIES.accepted) {
    expect(
      loadConfig({ ...base, CLIENT_IP_TRUSTED_PROXIES: value })
        .clientIpTrustedProxies,
      value,
    ).toEqual([value]);
  }
});

test("a trusted proxy that is not an address or a range is refused", () => {
  for (const value of TRUSTED_PROXY_ENTRIES.refused) {
    const load = () =>
      loadConfig({ ...base, CLIENT_IP_TRUSTED_PROXIES: value });
    expect(load, value).toThrow(ConfigError);
    expect(load, value).toThrow(/CLIENT_IP_TRUSTED_PROXIES/);
  }
});

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(32);
const OIDC_UNTRUSTED = JSON.stringify([
  {
    id: "entra",
    issuer: "https://idp.example.com",
    clientId: "app",
    clientSecret: "s3cret",
    domains: ["example.com"],
    join: "auto",
  },
]);

test("a SCIM token needs its provider", () => {
  expect(() => loadConfig({ ...base, AUTH_SCIM_TOKENS: TOKEN_A })).toThrow(
    "Set both AUTH_SCIM_TOKENS and AUTH_SCIM_PROVIDER, or neither",
  );
  expect(() =>
    loadMigrationConfig({ ...base, AUTH_SCIM_PROVIDER: "okta" }),
  ).toThrow("Set both AUTH_SCIM_TOKENS and AUTH_SCIM_PROVIDER, or neither");
});

const scimEnv = (tokens: string, provider = "okta") => ({
  ...base,
  AUTH_SAML_PROVIDERS: SAML_PROVIDERS,
  AUTH_SCIM_TOKENS: tokens,
  AUTH_SCIM_PROVIDER: provider,
});

test("a short token is refused", () => {
  const short = "c".repeat(31);
  expect(() => loadConfig(scimEnv(short))).toThrow(
    "Missing or invalid: AUTH_SCIM_TOKENS",
  );
  let message = "";
  try {
    loadConfig(scimEnv(short));
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).not.toContain(short);
  expect(loadConfig(scimEnv("c".repeat(32))).scim?.tokens).toEqual([
    "c".repeat(32),
  ]);
});

test("two equal tokens are refused", () => {
  expect(() => loadConfig(scimEnv(`${TOKEN_A},${TOKEN_A}`))).toThrow(
    "Missing or invalid: AUTH_SCIM_TOKENS",
  );
});

test("more than five tokens are refused", () => {
  const six = Array.from({ length: 6 }, (_, i) => String(i).repeat(32));
  expect(() => loadConfig(scimEnv(six.join(",")))).toThrow(
    "Missing or invalid: AUTH_SCIM_TOKENS",
  );
  expect(loadConfig(scimEnv(six.slice(0, 5).join(","))).scim?.tokens).toEqual(
    six.slice(0, 5),
  );
});

test("the paired provider must exist and be trusted", () => {
  expect(() => loadConfig(scimEnv(TOKEN_A, "nobody"))).toThrow(
    "Missing or invalid: AUTH_SCIM_PROVIDER",
  );
  expect(() =>
    loadConfig({
      ...scimEnv(TOKEN_A, "entra"),
      AUTH_OIDC_PROVIDERS: OIDC_UNTRUSTED,
    }),
  ).toThrow("Missing or invalid: AUTH_SCIM_PROVIDER");
  const trusted = JSON.stringify([
    { ...JSON.parse(OIDC_UNTRUSTED)[0], trusted: true },
  ]);
  expect(
    loadMigrationConfig({
      ...scimEnv(TOKEN_A, "entra"),
      AUTH_OIDC_PROVIDERS: trusted,
    }).scim,
  ).toEqual({ tokens: [TOKEN_A], providerId: "entra" });
});

test("tokens split on commas and spaces", () => {
  expect(loadConfig(scimEnv(` ${TOKEN_A}, ${TOKEN_B}\n`)).scim).toEqual({
    tokens: [TOKEN_A, TOKEN_B],
    providerId: "okta",
  });
  expect(loadConfig(base).scim).toBeUndefined();
});

const FP = "CC6WTAB6RGSPD48JAH4BQCJV9Z";

/** The ConfigError `env` raises: its message names `name` and holds none of `values`. */
function refusal(env: Record<string, string>, name: string, values: string[]) {
  let e: unknown;
  try {
    loadConfig({ ...base, ...env });
  } catch (x) {
    e = x;
  }
  expect(e).toBeInstanceOf(ConfigError);
  const message = (e as Error).message;
  expect(message).toContain(name);
  for (const v of values) expect(message).not.toContain(v);
}

test("recovery defaults to codes with a threshold of 2", () => {
  expect(loadConfig(base).recovery).toEqual({
    mode: "codes",
    modeSet: false,
    threshold: 2,
    custodians: [],
  });
  expect(
    loadConfig({
      ...base,
      RECOVERY_MODE: "escrow",
      RECOVERY_CUSTODIANS: `cal:${FP}, dee:${FP}`,
    }).recovery,
  ).toEqual({
    mode: "escrow",
    modeSet: true,
    threshold: 2,
    custodians: [
      { userId: "cal", fingerprint: FP },
      { userId: "dee", fingerprint: FP },
    ],
  });
});

test("escrow needs as many custodians as the threshold", () => {
  refusal(
    {
      RECOVERY_MODE: "escrow",
      RECOVERY_THRESHOLD: "3",
      RECOVERY_CUSTODIANS: `cal:${FP} dee:${FP}`,
    },
    "RECOVERY_CUSTODIANS",
    ["cal", FP],
  );
  refusal(
    {
      RECOVERY_MODE: "escrow",
      RECOVERY_CUSTODIANS: Array.from(
        { length: 11 },
        (_, i) => `u${i}:${FP}`,
      ).join(" "),
    },
    "RECOVERY_CUSTODIANS",
    ["u1", FP],
  );
});

test("a custodian named twice is refused", () => {
  refusal(
    { RECOVERY_MODE: "escrow", RECOVERY_CUSTODIANS: `cal:${FP} cal:${FP}` },
    "RECOVERY_CUSTODIANS",
    ["cal", FP],
  );
});

test("a fingerprint of the wrong length is refused", () => {
  for (const bad of [
    FP.slice(1),
    `${FP}0`,
    `${FP.slice(1)}I`,
    "cal",
    `x:${FP}:y`,
  ]) {
    refusal(
      {
        RECOVERY_MODE: "escrow",
        RECOVERY_CUSTODIANS: `dee:${FP} ${bad.includes(":") ? bad : `cal:${bad}`}`,
      },
      "RECOVERY_CUSTODIANS",
      ["cal", "dee", FP.slice(1, 20)],
    );
  }
  // With codes the shape is still checked.
  refusal(
    { RECOVERY_CUSTODIANS: `cal:${FP.slice(1)}` },
    "RECOVERY_CUSTODIANS",
    ["cal"],
  );
});

test("a threshold of 1 is refused", () => {
  refusal(
    {
      RECOVERY_MODE: "escrow",
      RECOVERY_THRESHOLD: "1",
      RECOVERY_CUSTODIANS: `cal:${FP} dee:${FP}`,
    },
    "RECOVERY_THRESHOLD",
    ["cal", FP],
  );
  refusal({ RECOVERY_MODE: "escrows" }, "RECOVERY_MODE", ["escrows"]);
});

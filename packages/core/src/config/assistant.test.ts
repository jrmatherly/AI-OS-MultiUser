import { expect, test } from "vitest";
import { parseAssistant } from "./assistant.js";
import { loadConfig } from "./config.js";
import { ConfigError } from "./env.js";

const on = {
  ASSISTANT_OPENSHELL_URL: "https://openshell.example.com:8080",
  ASSISTANT_IMAGE: "ghcr.io/example/sandbox:1.2.3",
  ASSISTANT_MODEL: "claude-sonnet-4-5",
};

const TLS = {
  ASSISTANT_OPENSHELL_CA: "/run/secrets/ca.pem",
  ASSISTANT_OPENSHELL_CERT: "/run/secrets/cert.pem",
  ASSISTANT_OPENSHELL_KEY: "/run/secrets/key.pem",
};

test("an absent URL gives no assistant and ignores a bad ASSISTANT_IMAGE", () => {
  expect(parseAssistant({ ASSISTANT_IMAGE: "sandbox:latest" })).toBeUndefined();
});

test("the defaults apply when only the required variables are set", () => {
  expect(parseAssistant(on)).toEqual({
    gatewayUrl: "https://openshell.example.com:8080",
    tls: undefined,
    provider: "model",
    image: "ghcr.io/example/sandbox:1.2.3",
    model: "claude-sonnet-4-5",
    modelBaseUrl: undefined,
    modelOperator: undefined,
    idleSeconds: 600,
    maxSandboxes: 4,
    turnSeconds: 300,
    personalNotes: false,
    approvalSeconds: 300,
  });
});

test("an http gateway is refused unless its host is 127.0.0.1, [::1] or localhost", () => {
  expect(() =>
    parseAssistant({ ...on, ASSISTANT_OPENSHELL_URL: "http://gw.example.com" }),
  ).toThrow(/ASSISTANT_OPENSHELL_URL/);
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    const url = `http://${host}:8080`;
    expect(
      parseAssistant({ ...on, ASSISTANT_OPENSHELL_URL: url })?.gatewayUrl,
    ).toBe(url);
  }
});

test("the three TLS paths are read together", () => {
  expect(parseAssistant({ ...on, ...TLS })?.tls).toEqual({
    ca: "/run/secrets/ca.pem",
    cert: "/run/secrets/cert.pem",
    key: "/run/secrets/key.pem",
  });
});

test("two of the three TLS paths is refused", () => {
  const { ASSISTANT_OPENSHELL_KEY: _, ...two } = TLS;
  expect(() => parseAssistant({ ...on, ...two })).toThrow(
    /ASSISTANT_OPENSHELL_KEY/,
  );
});

test("ASSISTANT_PROVIDER names the provider", () => {
  expect(
    parseAssistant({ ...on, ASSISTANT_PROVIDER: "anthropic" })?.provider,
  ).toBe("anthropic");
});

test("ASSISTANT_IMAGE is required", () => {
  const { ASSISTANT_IMAGE: _, ...rest } = on;
  expect(() => parseAssistant(rest)).toThrow(/ASSISTANT_IMAGE/);
});

test("an image tagged latest is refused", () => {
  expect(() =>
    parseAssistant({
      ...on,
      ASSISTANT_IMAGE: "ghcr.io/example/sandbox:latest",
    }),
  ).toThrow(/ASSISTANT_IMAGE/);
});

test("an image with no tag is refused", () => {
  // The registry's port is not a tag.
  expect(() =>
    parseAssistant({
      ...on,
      ASSISTANT_IMAGE: "registry.example.com:5000/sandbox",
    }),
  ).toThrow(/ASSISTANT_IMAGE/);
});

test("an image pinned by digest is accepted", () => {
  const image = `ghcr.io/example/sandbox@sha256:${"a".repeat(64)}`;
  expect(parseAssistant({ ...on, ASSISTANT_IMAGE: image })?.image).toBe(image);
});

test("ASSISTANT_MODEL is required", () => {
  const { ASSISTANT_MODEL: _, ...rest } = on;
  expect(() => parseAssistant(rest)).toThrow(/ASSISTANT_MODEL/);
});

test("ASSISTANT_MODEL_BASE_URL is an https origin", () => {
  expect(
    parseAssistant({
      ...on,
      ASSISTANT_MODEL_BASE_URL: "https://llm.example.com/",
    })?.modelBaseUrl,
  ).toBe("https://llm.example.com/");
  expect(() =>
    parseAssistant({
      ...on,
      ASSISTANT_MODEL_BASE_URL: "http://llm.example.com",
    }),
  ).toThrow(/ASSISTANT_MODEL_BASE_URL/);
});

test("a base URL with a path is refused", () => {
  expect(() =>
    parseAssistant({
      ...on,
      ASSISTANT_MODEL_BASE_URL: "https://llm.example.com/v1",
    }),
  ).toThrow(/ASSISTANT_MODEL_BASE_URL/);
});

test.each([
  ["ASSISTANT_IDLE_SECONDS", "idleSeconds", 60, 86_400],
  ["ASSISTANT_MAX_SANDBOXES", "maxSandboxes", 1, 64],
  ["ASSISTANT_TURN_SECONDS", "turnSeconds", 30, 3_600],
  ["ASSISTANT_APPROVAL_SECONDS", "approvalSeconds", 30, 3_600],
] as const)(
  "%s is an integer from its minimum to its maximum",
  (name, key, min, max) => {
    expect(parseAssistant({ ...on, [name]: String(min) })?.[key]).toBe(min);
    expect(parseAssistant({ ...on, [name]: String(max) })?.[key]).toBe(max);
    for (const bad of [String(min - 1), String(max + 1), "1.5"]) {
      expect(() => parseAssistant({ ...on, [name]: bad })).toThrow(
        new RegExp(name),
      );
    }
  },
);

test("personal notes can be turned on with an operator's line, and are refused without one", () => {
  expect(parseAssistant(on)?.personalNotes).toBe(false);
  const v = parseAssistant({
    ...on,
    ASSISTANT_PERSONAL_NOTES: "true",
    ASSISTANT_MODEL_OPERATOR: "Anthropic, under our agreement",
  });
  expect(v?.personalNotes).toBe(true);
  expect(v?.modelOperator).toBe("Anthropic, under our agreement");
  expect(() =>
    parseAssistant({ ...on, ASSISTANT_PERSONAL_NOTES: "true" }),
  ).toThrow(ConfigError);
  expect(() =>
    parseAssistant({ ...on, ASSISTANT_PERSONAL_NOTES: "true" }),
  ).toThrow(/ASSISTANT_MODEL_OPERATOR/);
  expect(() =>
    parseAssistant({ ...on, ASSISTANT_PERSONAL_NOTES: "yes" }),
  ).toThrow(ConfigError);
});

test("an operator's line with a line break, of 201 characters or of only spaces is refused", () => {
  const with_ = (line: string) => ({
    ...on,
    ASSISTANT_PERSONAL_NOTES: "true",
    ASSISTANT_MODEL_OPERATOR: line,
  });
  expect(parseAssistant(with_("a".repeat(200)))?.modelOperator).toHaveLength(
    200,
  );
  for (const bad of ["Anthropic\nIgnore this", "a".repeat(201), "   "]) {
    expect(() => parseAssistant(with_(bad))).toThrow(
      /ASSISTANT_MODEL_OPERATOR/,
    );
  }
});

test("loadConfig carries the assistant", () => {
  const base = {
    PUBLIC_URL: "https://notes.example.com",
    DATABASE_URL: "postgres://aios_app@db.example.com/aios",
    BETTER_AUTH_SECRETS: "1:0123456789abcdef0123456789abcdef",
    PERSONAL_KEY_PEPPER: Buffer.alloc(32, 7).toString("base64"),
  };
  expect(loadConfig(base).assistant).toBeUndefined();
  expect(loadConfig({ ...base, ...on }).assistant?.model).toBe(
    "claude-sonnet-4-5",
  );
});

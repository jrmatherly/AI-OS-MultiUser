import { expect, test } from "vitest";
import { parseAssistant, parseAssistantKeys } from "./assistant.js";
import { loadConfig } from "./config.js";
import { ConfigError } from "./env.js";

const on = {
  ASSISTANT_OPENSHELL_URL: "https://openshell.example.com:8080",
  ASSISTANT_IMAGE: "ghcr.io/example/sandbox:1.2.3",
  ASSISTANT_MODEL: "claude-sonnet-4-5",
  ASSISTANT_METER_URL: "http://127.0.0.1:8788",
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
    sandbox: {
      kind: "openshell",
      gatewayUrl: "https://openshell.example.com:8080",
      tls: undefined,
      image: "ghcr.io/example/sandbox:1.2.3",
    },
    model: "claude-sonnet-4-5",
    modelBaseUrl: undefined,
    modelCa: undefined,
    modelOperator: undefined,
    idleSeconds: 600,
    maxSandboxes: 4,
    turnSeconds: 300,
    personalNotes: false,
    approvalSeconds: 300,
    meterUrl: "http://127.0.0.1:8788",
    meterHost: "127.0.0.1",
    meterPort: 8788,
    meterTls: undefined,
  });
});

test("background runs are off unless set, and 17 is refused", () => {
  const runs = (n: string) =>
    parseAssistant({ ...on, ASSISTANT_BACKGROUND_RUNS: n })?.backgroundRuns;
  expect(parseAssistant(on)?.backgroundRuns).toBeUndefined();
  expect(runs("0")).toBeUndefined();
  expect(runs("1")).toBe(1);
  expect(runs("16")).toBe(16);
  for (const n of ["17", "-1", "1.5", "on"])
    expect(() => runs(n)).toThrow(/ASSISTANT_BACKGROUND_RUNS/);
});

test("an http gateway is refused unless its host is 127.0.0.1, [::1] or localhost", () => {
  expect(() =>
    parseAssistant({ ...on, ASSISTANT_OPENSHELL_URL: "http://gw.example.com" }),
  ).toThrow(/ASSISTANT_OPENSHELL_URL/);
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    const url = `http://${host}:8080`;
    expect(
      parseAssistant({ ...on, ASSISTANT_OPENSHELL_URL: url })?.sandbox,
    ).toMatchObject({ gatewayUrl: url });
  }
});

test("the three TLS paths are read together", () => {
  expect(parseAssistant({ ...on, ...TLS })?.sandbox).toMatchObject({
    tls: {
      ca: "/run/secrets/ca.pem",
      cert: "/run/secrets/cert.pem",
      key: "/run/secrets/key.pem",
    },
  });
});

test("two of the three TLS paths is refused", () => {
  const { ASSISTANT_OPENSHELL_KEY: _, ...two } = TLS;
  expect(() => parseAssistant({ ...on, ...two })).toThrow(
    /ASSISTANT_OPENSHELL_KEY/,
  );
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
  expect(
    parseAssistant({ ...on, ASSISTANT_IMAGE: image })?.sandbox,
  ).toMatchObject({ image });
});

test("ASSISTANT_MODEL is required", () => {
  const { ASSISTANT_MODEL: _, ...rest } = on;
  expect(() => parseAssistant(rest)).toThrow(/ASSISTANT_MODEL/);
});

/** The message, which must name the variable and hold none of `values`. */
const refusal = (env: Record<string, string>, values: string[]) => {
  let message = "";
  try {
    parseAssistant(env);
  } catch (error) {
    message = (error as Error).message;
  }
  for (const v of values) expect(message).not.toContain(v);
  return message;
};

test.each([
  "https://llm.example.com",
  "https://llm.example.com/",
  "https://llm.example.com/anthropic",
  "https://llm.example.com/anthropic/",
  "https://llm.example.com/xv1",
  // Cloudflare's gateway has a /v1 of its own before the provider's name.
  "https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic",
])("the model base URL %s is accepted", (url) => {
  expect(
    parseAssistant({ ...on, ASSISTANT_MODEL_BASE_URL: url })?.modelBaseUrl,
  ).toBe(url);
});

const INVALID = "Missing or invalid: ASSISTANT_MODEL_BASE_URL";
const PAST_V1 = "ASSISTANT_MODEL_BASE_URL must stop before /v1";
test.each([
  ["https://llm.example.com/v1", PAST_V1],
  ["https://llm.example.com/anthropic/v1", PAST_V1],
  ["https://llm.example.com/anthropic/v1/", PAST_V1],
  ["https://llm.example.com/anthropic/v1/messages", PAST_V1],
  ["https://llm.example.com/anthropic/v1/messages/count_tokens", PAST_V1],
  ["https://gateway.ai.cloudflare.com/v1/a/g/anthropic/v1/messages/", PAST_V1],
  ["https://user:pw@llm.example.com/", INVALID],
  ["https://user@llm.example.com/", INVALID],
  ["https://:pw@llm.example.com/", INVALID],
  ["http://llm.example.com/", INVALID],
  ["https://llm.example.com/?a=1", INVALID],
  ["https://llm.example.com/#x", INVALID],
])("the model base URL %s is refused without being quoted", (url, message) => {
  // The whole message, so no part of the value is in it.
  expect(refusal({ ...on, ASSISTANT_MODEL_BASE_URL: url }, [url])).toBe(
    message,
  );
});

test("ASSISTANT_MODEL_CA is an optional path", () => {
  expect(
    parseAssistant({ ...on, ASSISTANT_MODEL_CA: "/run/secrets/model-ca.pem" })
      ?.modelCa,
  ).toBe("/run/secrets/model-ca.pem");
});

test("the meter's address is an origin, https anywhere and http only on this machine", () => {
  const meter = (url: string, gateway = on.ASSISTANT_OPENSHELL_URL) => ({
    ...on,
    ASSISTANT_OPENSHELL_URL: gateway,
    ASSISTANT_METER_URL: url,
  });
  expect(parseAssistant(meter("http://127.0.0.1:8788"))?.meterUrl).toBe(
    "http://127.0.0.1:8788",
  );
  expect(parseAssistant(meter("https://meter.example.com"))?.meterUrl).toBe(
    "https://meter.example.com",
  );
  const internal = "http://host.openshell.internal:8788";
  expect(
    parseAssistant(meter(internal, "https://127.0.0.1:8080"))?.meterUrl,
  ).toBe(internal);
  for (const env of [
    meter(internal, "https://gateway.example.com"),
    meter("http://meter.example.com"),
    meter("https://meter.example.com/v1"),
  ]) {
    expect(
      refusal(env, ["meter.example.com", "host.openshell.internal"]),
    ).toContain("ASSISTANT_METER_URL");
  }
});

test("with the assistant on, the meter's address is required", () => {
  const { ASSISTANT_METER_URL: _, ...rest } = on;
  expect(() => parseAssistant(rest)).toThrow(/ASSISTANT_METER_URL/);
});

test("the meter binds 127.0.0.1 unless told otherwise", () => {
  expect(parseAssistant(on)?.meterHost).toBe("127.0.0.1");
  expect(
    parseAssistant({ ...on, ASSISTANT_METER_HOST: "0.0.0.0" })?.meterHost,
  ).toBe("0.0.0.0");
});

test("ASSISTANT_METER_PORT is from 1 to 65,535", () => {
  expect(parseAssistant({ ...on, ASSISTANT_METER_PORT: "1" })?.meterPort).toBe(
    1,
  );
  expect(
    parseAssistant({ ...on, ASSISTANT_METER_PORT: "65535" })?.meterPort,
  ).toBe(65_535);
  for (const bad of ["0", "65536", "1.5"]) {
    expect(() => parseAssistant({ ...on, ASSISTANT_METER_PORT: bad })).toThrow(
      /ASSISTANT_METER_PORT/,
    );
  }
});

test("the meter's certificate and key come together or not at all", () => {
  const cert = { ASSISTANT_METER_TLS_CERT: "/run/secrets/meter-cert.pem" };
  const key = { ASSISTANT_METER_TLS_KEY: "/run/secrets/meter-key.pem" };
  expect(parseAssistant({ ...on, ...cert, ...key })?.meterTls).toEqual({
    cert: "/run/secrets/meter-cert.pem",
    key: "/run/secrets/meter-key.pem",
  });
  expect(() => parseAssistant({ ...on, ...cert })).toThrow(
    /ASSISTANT_METER_TLS_KEY/,
  );
  expect(() => parseAssistant({ ...on, ...key })).toThrow(
    /ASSISTANT_METER_TLS_CERT/,
  );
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

const mac = {
  ASSISTANT_MAC_PROGRAM: "/data/assistant/claude",
  ASSISTANT_MAC_DIR: "/data/assistant/memory",
  ASSISTANT_MODEL: "claude-sonnet-5-6",
  ASSISTANT_METER_URL: "http://127.0.0.1:51234",
  ASSISTANT_METER_PORT: "51234",
};

test("the two Mac paths give the macOS sandbox, with no image, and its keys are read", () => {
  const v = parseAssistant(mac);
  expect(v?.sandbox).toEqual({
    kind: "mac",
    program: "/data/assistant/claude",
    dir: "/data/assistant/memory",
  });
  expect(v).toMatchObject({
    meterUrl: "http://127.0.0.1:51234",
    meterHost: "127.0.0.1",
    meterPort: 51_234,
    model: "claude-sonnet-5-6",
  });
  const meter = "m".repeat(32);
  expect(
    parseAssistantKeys({
      ...mac,
      ASSISTANT_MODEL_KEY: "model-key",
      ASSISTANT_METER_KEY: meter,
    }),
  ).toEqual({ model: "model-key", meter });
  expect(() => parseAssistantKeys(mac)).toThrow(/ASSISTANT_MODEL_KEY/);
});

test.each(["ASSISTANT_MAC_PROGRAM", "ASSISTANT_MAC_DIR"] as const)(
  "%s is required and absolute, and may not stand beside the gateway",
  (name) => {
    const { [name]: path, ...rest } = mac;
    expect(() => parseAssistant(rest)).toThrow(`Missing or invalid: ${name}`);
    expect(() => parseAssistant({ ...mac, [name]: "assistant/x" })).toThrow(
      `Missing or invalid: ${name}`,
    );
    const both = { ...on, [name]: path };
    expect(() => parseAssistant(both)).toThrow(/not both/);
    expect(() => parseAssistantKeys(both)).toThrow(/not both/);
  },
);

test("on the Mac the meter is plain HTTP on 127.0.0.1 and its own port", () => {
  for (const url of [
    "http://127.0.0.1:51235",
    "http://localhost:51234",
    "http://[::1]:51234",
    "https://127.0.0.1:51234",
    "http://127.0.0.1:51234/v1",
    "https://meter.example.com",
  ]) {
    expect(refusal({ ...mac, ASSISTANT_METER_URL: url }, [url])).toContain(
      "ASSISTANT_METER_URL",
    );
  }
  expect(() =>
    parseAssistant({ ...mac, ASSISTANT_METER_HOST: "0.0.0.0" }),
  ).toThrow(/ASSISTANT_METER_HOST/);
  const tls = {
    ASSISTANT_METER_TLS_CERT: "/run/secrets/meter-cert.pem",
    ASSISTANT_METER_TLS_KEY: "/run/secrets/meter-key.pem",
  };
  expect(() => parseAssistant({ ...mac, ...tls })).toThrow(
    /ASSISTANT_METER_TLS_CERT/,
  );
});

test("loadConfig carries the assistant", () => {
  const base = {
    PUBLIC_URL: "https://notes.example.com",
    DATABASE_URL: "postgres://aios_app@db.example.com/aios",
    BETTER_AUTH_SECRETS: "1:0123456789abcdef0123456789abcdef",
    PERSONAL_KEY_PEPPER: Buffer.alloc(32, 7).toString("base64"),
  };
  expect(loadConfig(base).assistant).toBeUndefined();
  const keys = {
    ASSISTANT_MODEL_KEY: "model-key",
    ASSISTANT_METER_KEY: "m".repeat(32),
  };
  expect(loadConfig({ ...base, ...on, ...keys }).assistant?.model).toBe(
    "claude-sonnet-4-5",
  );
});

test("a key with surrounding whitespace or a control character is refused, and the message holds no key text", () => {
  const meter = "meter-key-canary-".padEnd(32, "m");
  const cases = [
    { ASSISTANT_MODEL_KEY: "model-key-canary\n", ASSISTANT_METER_KEY: meter },
    { ASSISTANT_MODEL_KEY: " model-key-canary", ASSISTANT_METER_KEY: meter },
    {
      ASSISTANT_MODEL_KEY: "model-key-canary",
      ASSISTANT_METER_KEY: `${meter.slice(0, 20)}\t${meter.slice(20)}`,
    },
  ];
  for (const [i, keys] of cases.entries()) {
    const name = i < 2 ? "ASSISTANT_MODEL_KEY" : "ASSISTANT_METER_KEY";
    let message = "";
    try {
      parseAssistantKeys({ ...on, ...keys });
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      message = (e as Error).message;
    }
    expect(message).toBe(`Missing or invalid: ${name}`);
    expect(message).not.toContain("canary");
  }
});

import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "@aios/core";
import { afterEach, expect, test } from "vitest";
import { newSecrets } from "../secrets.js";
import { standaloneEnv } from "../standalone/first-run.js";
import { assistantEnv, checkKey, freePort, testOverrides } from "./model.js";

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function listen(answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closing.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/models`;
}

test("only a 2xx says that the key is good, and only a 401 or a 403 that it is not", async () => {
  const seen: unknown[] = [];
  let status = 200;
  const url = await listen((req, res) => {
    seen.push([req.method, req.url, req.headers["x-api-key"]]);
    res.writeHead(status).end("{}");
  });
  const answers: Record<number, string> = {};
  const codes: string[] = [];
  for (status of [200, 401, 403, 400, 404, 429, 500])
    answers[status] = await checkKey("sk-ant-test", fetch, url, (code) =>
      codes.push(code),
    );
  expect(codes).toEqual(["HTTP 400", "HTTP 404", "HTTP 429", "HTTP 500"]);
  expect(answers).toEqual({
    200: "ok",
    401: "refused",
    403: "refused",
    400: "unreachable",
    404: "unreachable",
    429: "unreachable",
    500: "unreachable",
  });
  expect(new Set(seen.map(String))).toEqual(
    new Set(["GET,/v1/models,sk-ant-test"]),
  );
});

test("a redirect is not followed, so the key goes to no other address", async () => {
  let reached = 0;
  const other = await listen((_req, res) => {
    reached++;
    res.end("{}");
  });
  const url = await listen((_req, res) =>
    res.writeHead(307, { location: other }).end(),
  );
  expect(await checkKey("sk-ant-test", fetch, url)).toBe("unreachable");
  expect(reached).toBe(0);
});

test("no answer is unreachable, and text that no header can carry is refused unsent", async () => {
  const url = `http://127.0.0.1:${await freePort()}/v1/models`;
  const codes: string[] = [];
  expect(
    await checkKey("sk-ant-test", fetch, url, (code) => codes.push(code)),
  ).toBe("unreachable");
  expect(codes).toEqual(["ECONNREFUSED"]);
  for (const key of ["", "two words", "a\nb", "ключ"])
    expect(
      await checkKey(key, () => {
        throw new Error("sent");
      }),
    ).toBe("refused");
});

test("the server takes the settings, with a new meter key at each launch", () => {
  const make = () =>
    assistantEnv({
      program: "/a/claude",
      dir: "/a/memory",
      model: "claude-haiku-5-5",
      key: "sk-ant-test",
      port: 50123,
    });
  const config = loadConfig({
    ...standaloneEnv(newSecrets(), "/data"),
    ...make(),
  });
  expect(config.assistant).toMatchObject({
    sandbox: { kind: "mac", program: "/a/claude", dir: "/a/memory" },
    model: "claude-haiku-5-5",
    meterPort: 50123,
    maxSandboxes: 1,
    personalNotes: true,
    modelOperator: expect.stringContaining("your own Anthropic account"),
  });
  expect(config.assistantKeys?.model).toBe("sk-ant-test");
  expect(make().ASSISTANT_METER_KEY).not.toBe(make().ASSISTANT_METER_KEY);
});

test("the tests' addresses are read only by an app that is not packaged", () => {
  const env = {
    AIOS_TEST_DOWNLOAD: "http://127.0.0.1:1/a.tgz",
    AIOS_TEST_KEY_CHECK: "http://127.0.0.1:1/v1/models",
    AIOS_TEST_METER_PORT: "50123",
    AIOS_TEST_MODEL_URL: "https://localhost:1",
    AIOS_TEST_MODEL_CA: "/a/model.crt",
  };
  expect(testOverrides(true, env)).toEqual({});
  expect(testOverrides(false, {})).toEqual({});
  expect(testOverrides(false, env)).toEqual({
    download: "http://127.0.0.1:1/a.tgz",
    keyCheck: "http://127.0.0.1:1/v1/models",
    port: 50123,
    server: {
      ASSISTANT_MODEL_BASE_URL: "https://localhost:1",
      ASSISTANT_MODEL_CA: "/a/model.crt",
    },
  });
});

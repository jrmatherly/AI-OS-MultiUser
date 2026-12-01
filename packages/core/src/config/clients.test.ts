import { expect, test } from "vitest";
import { parseClientHosts, parseClients } from "./clients.js";
import { ConfigError } from "./env.js";

test("unset lists claude.ai only", () => {
  expect(parseClientHosts(undefined)).toEqual(["claude.ai"]);
});

test("lists each host, trimmed and lower-cased", () => {
  expect(parseClientHosts("a.example.com, B.Example.com")).toEqual([
    "a.example.com",
    "b.example.com",
  ]);
});

test.each(["none", " None "])("%j lists none", (value) => {
  expect(parseClientHosts(value)).toEqual([]);
});

test.each([
  "https://a.example.com",
  "a.example.com/metadata.json",
  "a.example.com, b.example.com/x",
  "none, a.example.com",
  "",
  " , ",
])("%j is refused, naming the variable", (value) => {
  expect(() => parseClientHosts(value)).toThrow(ConfigError);
  expect(() => parseClientHosts(value)).toThrow(/AUTH_OAUTH_CLIENT_HOSTS/);
});

const CURSOR = {
  id: "cursor",
  name: "Cursor",
  redirectUris: ["http://localhost:8787/callback"],
};

test("parses one client", () => {
  expect(parseClients(JSON.stringify([CURSOR]))).toEqual([CURSOR]);
});

test("accepts an https redirect on a private host", () => {
  const client = { ...CURSOR, redirectUris: ["https://192.168.0.1/cb"] };
  expect(parseClients(JSON.stringify([client]))).toEqual([client]);
});

test.each([
  ["an id that is a URL", [{ ...CURSOR, id: "https://example.com/c.json" }]],
  ["a duplicate id", [CURSOR, { ...CURSOR, name: "Other" }]],
  [
    "a plain-http redirect on another host",
    [{ ...CURSOR, redirectUris: ["http://example.com/callback"] }],
  ],
  [
    "six redirects",
    [
      {
        ...CURSOR,
        redirectUris: [1, 2, 3, 4, 5, 6].map(
          (n) => `http://127.0.0.1:${n}/callback`,
        ),
      },
    ],
  ],
  ["an empty redirect list", [{ ...CURSOR, redirectUris: [] }]],
])("rejects %s", (_, clients) => {
  const json = JSON.stringify(clients);
  expect(() => parseClients(json)).toThrow(ConfigError);
  expect(() => parseClients(json)).toThrow(/AUTH_OAUTH_CLIENTS/);
});

test("parseClients refuses the id electron", () => {
  const json = JSON.stringify([{ ...CURSOR, id: "electron" }]);
  expect(() => parseClients(json)).toThrow(ConfigError);
  expect(() => parseClients(json)).toThrow(/AUTH_OAUTH_CLIENTS/);
});

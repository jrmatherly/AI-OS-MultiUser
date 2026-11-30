import { expect, test } from "vitest";
import { parseClientHosts } from "./clients.js";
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

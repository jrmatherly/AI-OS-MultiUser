import { expect, test } from "vitest";
import { parseAddress, probe } from "./address.js";

test("a bare host gets https", () => {
  expect(parseAddress("notes.example.com")).toEqual({
    origin: "https://notes.example.com",
  });
});

test("only the origin is kept", () => {
  expect(parseAddress("https://notes.example.com/sign-in?x=1")).toEqual({
    origin: "https://notes.example.com",
  });
});

test("http to another host is NOT_HTTPS", () => {
  expect(parseAddress("http://notes.example.com")).toEqual({
    error: "NOT_HTTPS",
  });
});

test("http to this computer is accepted", () => {
  expect(parseAddress("http://localhost:8787")).toEqual({
    origin: "http://localhost:8787",
  });
  expect(parseAddress("http://127.0.0.1:8787")).toEqual({
    origin: "http://127.0.0.1:8787",
  });
  expect(parseAddress("http://[::1]:8787")).toEqual({
    origin: "http://[::1]:8787",
  });
});

test("not a url is NOT_A_URL", () => {
  expect(parseAddress("not a url")).toEqual({ error: "NOT_A_URL" });
  expect(parseAddress("")).toEqual({ error: "NOT_A_URL" });
});

const answer = (status: number, body: string) => new Response(body, { status });

test("probe: both paths answer as AIOS does", async () => {
  const asked: string[] = [];
  const fetchFn = (async (url: string) => {
    asked.push(url);
    return url.endsWith("/readyz")
      ? answer(200, '{"ok":true}')
      : answer(200, '{"password":true,"providers":[]}');
  }) as typeof fetch;
  expect(await probe("https://notes.example.com", fetchFn)).toBe("ok");
  expect(asked.sort()).toEqual([
    "https://notes.example.com/api/sign-in-options",
    "https://notes.example.com/readyz",
  ]);
});

test("probe: a rejected fetch is unreachable", async () => {
  const fetchFn = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  expect(await probe("https://notes.example.com", fetchFn)).toBe("unreachable");
});

test("probe: an HTML page on both paths is not AIOS", async () => {
  const fetchFn = (async () =>
    answer(200, "<!doctype html><title>Hello</title>")) as typeof fetch;
  expect(await probe("https://notes.example.com", fetchFn)).toBe("not-aios");
});

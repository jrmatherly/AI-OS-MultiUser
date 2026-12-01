import { expect, it } from "vitest";
import { CookieJar } from "./jar.js";

it("stores a cookie and returns it as a header", () => {
  const jar = new CookieJar();
  jar.store(["sid=abc; Path=/; HttpOnly; SameSite=Lax"]);
  expect(jar.header()).toBe("sid=abc");
});

it("a second value for one name replaces the first", () => {
  const jar = new CookieJar();
  jar.store(["sid=abc"]);
  jar.store(["sid=def; Domain=other.example.com; Path=/x"]);
  expect(jar.header()).toBe("sid=def");
});

it("Max-Age=0 removes it", () => {
  const jar = new CookieJar();
  jar.store(["sid=abc", "keep=1"]);
  jar.store(["sid=; Max-Age=0"]);
  expect(jar.header()).toBe("keep=1");
});

it("an Expires in the past removes it", () => {
  const jar = new CookieJar();
  jar.store(["sid=abc", "keep=1"]);
  jar.store(["sid=; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]);
  expect(jar.header()).toBe("keep=1");
});

it('two cookies join with "; "', () => {
  const jar = new CookieJar();
  jar.store(["a=1", "__Secure-b=2; Secure"]);
  expect(jar.header()).toBe("a=1; __Secure-b=2");
});

it("an empty jar gives undefined", () => {
  const jar = new CookieJar();
  expect(jar.header()).toBeUndefined();
  jar.store(["a=1"]);
  jar.clear();
  expect(jar.header()).toBeUndefined();
});

it("toJSON and from round-trip", () => {
  const jar = new CookieJar();
  jar.store(["a=1", "__Secure-b=x=y"]);
  const copy = CookieJar.from(JSON.parse(JSON.stringify(jar)));
  expect(copy.toJSON()).toEqual({ a: "1", "__Secure-b": "x=y" });
  expect(copy.header()).toBe(jar.header());
});

import type { Session } from "electron";
import { expect, test } from "vitest";
import type { Upstream } from "./forward.js";
import { registerHandler, type SendHttps } from "./handler.js";
import { CookieJar } from "./jar.js";

const A: Upstream = { kind: "https", origin: "https://a.example.com" };
const B: Upstream = { kind: "https", origin: "https://b.example.com" };

/** The handler on a stand-in session, its upstream switchable, its server answering `status` with a cookie once `release` runs. */
function setUp(status = 200) {
  let handle: (r: Request) => Promise<Response> = async () => {
    throw new Error("no handler");
  };
  const ses = {
    protocol: {
      handle: (_scheme: string, fn: typeof handle) => {
        handle = fn;
      },
    },
  } as unknown as Session;
  let current: Upstream | undefined = A;
  let release = () => {};
  const answered = new Promise<void>((r) => {
    release = r;
  });
  const sent: string[] = [];
  const send: SendHttps = async (url) => {
    sent.push(url);
    await answered;
    return {
      status,
      headers: { "set-cookie": ["planted=1; Path=/"] },
      body: null,
    };
  };
  const jar = new CookieJar();
  const signedOut: string[] = [];
  registerHandler(
    ses,
    () => current,
    jar,
    send,
    undefined,
    () => signedOut.push("signed out"),
  );
  return {
    jar,
    sent,
    signedOut,
    release,
    request: (path: string, method = "GET") =>
      handle(new Request(`app://aios${path}`, { method })),
    switchTo: (u: Upstream | undefined) => {
      current = u;
    },
  };
}

test("a reply from the current upstream stores its cookie", async () => {
  const t = setUp();
  t.release();
  expect((await t.request("/x")).status).toBe(200);
  expect(t.jar.header()).toBe("planted=1");
});

test("a reply that arrives after the upstream changed adds no cookie", async () => {
  const t = setUp();
  const reply = t.request("/x");
  await expect.poll(() => t.sent).toEqual(["https://a.example.com/x"]);
  t.switchTo(B);
  t.release();
  await reply;
  expect(t.jar.header()).toBeUndefined();
});

test("a 401 on GET /api/me from the server signs the app out, and no other 401 does", async () => {
  const t = setUp(401);
  t.release();
  await t.request("/api/personal/unlock", "POST");
  expect(t.signedOut).toEqual([]);
  await t.request("/api/me");
  expect(t.signedOut).toEqual(["signed out"]);
});

test("a 401 on /api/me from a previous upstream does not sign the app out", async () => {
  const t = setUp(401);
  const reply = t.request("/api/me");
  await expect.poll(() => t.sent).toEqual(["https://a.example.com/api/me"]);
  t.switchTo(B);
  t.release();
  expect((await reply).status).toBe(401);
  expect(t.signedOut).toEqual([]);
});

test("requestUpstream sends JSON as a page's request goes, and refuses an answer past maxBytes before it is parsed", async () => {
  const ses = { protocol: { handle: () => {} } } as unknown as Session;
  const sent: { url: string; headers: Record<string, string>; body: string }[] =
    [];
  let answer = '{"ok":true}';
  const send: SendHttps = async (url, init) => {
    sent.push({
      url,
      headers: init.headers,
      body: init.body ? await new Response(init.body).text() : "",
    });
    return {
      status: 200,
      headers: {},
      body: new Response(answer).body,
    };
  };
  const jar = new CookieJar();
  jar.store(["s=1; Path=/"]);
  const request = registerHandler(ses, () => A, jar, send);
  expect(await request("POST", "/api/vault", { a: 1 })).toEqual({
    status: 200,
    json: { ok: true },
  });
  expect(sent[0]).toMatchObject({
    url: "https://a.example.com/api/vault",
    headers: { cookie: "s=1", origin: "https://a.example.com" },
    body: '{"a":1}',
  });
  answer = `"${"x".repeat(100)}"`;
  await expect(request("GET", "/api/vault", undefined, 50)).rejects.toThrow(
    RangeError,
  );
  answer = "not json";
  expect((await request("GET", "/api/vault")).json).toBeUndefined();
  await expect(
    registerHandler(ses, () => undefined, jar, send)("GET", "/api/vault"),
  ).rejects.toThrow();
});

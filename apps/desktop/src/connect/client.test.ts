import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DESKTOP_CALLBACK } from "@aios/core/desktop";
import { expect, test } from "vitest";
import type { Keychain } from "../secrets.js";
import type { SendHttps } from "../transport/handler.js";
import { CookieJar } from "../transport/jar.js";
import {
  BROWSER_DID_NOT_RETURN,
  createConnect,
  createFileStorage,
  launchLock,
  linkFromArgs,
  linkShape,
  loadSession,
  openWhenReady,
  registerLinkScheme,
  type Storage,
  saveSession,
  sealed,
  signedOutState,
  WAIT_MS,
} from "./client.js";

const ORIGIN = "https://notes.example.com";
const fresh = () =>
  join(mkdtempSync(join(tmpdir(), "aios-connect-")), "connect.json");

type Sent = { url: string; headers: Record<string, string>; body: string };

/** A connect client whose browser and network are recorded. */
function setUp(
  answer = 200,
  {
    storage = createFileStorage(fresh()),
    gate = Promise.resolve(),
  }: { storage?: Storage; gate?: Promise<void> } = {},
) {
  const opened: string[] = [];
  const sent: Sent[] = [];
  let clock = 1_000_000;
  const jar = new CookieJar();
  const send: SendHttps = async (url, init) => {
    sent.push({
      url,
      headers: init.headers,
      body: init.body ? await new Response(init.body).text() : "",
    });
    await gate;
    return {
      status: answer,
      headers: (answer === 200
        ? {
            "set-cookie": [
              "better-auth.session_token=abc.def; Max-Age=604800; Path=/; HttpOnly",
            ],
          }
        : {}) as Record<string, string[]>,
      body: null,
    };
  };
  const connect = createConnect({
    origin: ORIGIN,
    storage,
    openExternal: async (url) => {
      opened.push(url);
    },
    jar,
    now: () => clock,
    send,
  });
  return {
    connect,
    storage,
    jar,
    opened,
    sent,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const opened = (url: string) => new URL(url).searchParams;

const link = (body: unknown) =>
  `${DESKTOP_CALLBACK}#token=${Buffer.from(JSON.stringify(body)).toString("base64url")}`;

test("the storage reads back what it wrote, at once and after a reopen", () => {
  const path = fresh();
  const storage = createFileStorage(path);
  storage.setItem("a", "one");
  storage.setItem("b", "two");
  expect(storage.getItem("a")).toBe("one");
  const reopened = createFileStorage(path);
  expect(reopened.getItem("a")).toBe("one");
  expect(reopened.getItem("b")).toBe("two");
  expect(reopened.getItem("c")).toBeNull();
  reopened.removeItem("a");
  expect(createFileStorage(path).getItem("a")).toBeNull();
});

// Windows has no POSIX mode bits.
test.skipIf(process.platform === "win32")(
  "the storage file is mode 0600",
  () => {
    const path = fresh();
    createFileStorage(path).setItem("a", "one");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  },
);

test("sealed storage writes only what the keychain sealed", () => {
  const path = fresh();
  const keychain: Keychain = {
    available: () => true,
    seal: (t) => Buffer.from(t).reverse(),
    open: (b) => Buffer.from(b).reverse().toString(),
  };
  const storage = sealed(createFileStorage(path), keychain);
  storage.setItem("session", "the-cookie");
  expect(readFileSync(path, "utf8")).not.toContain("the-cookie");
  expect(storage.getItem("session")).toBe("the-cookie");
});

test("signIn opens the server's sign-in page with a challenge and a state", async () => {
  const { connect, opened: urls } = setUp();
  await connect.signIn();
  expect(urls).toHaveLength(1);
  const url = new URL(urls[0] ?? "");
  expect(url.origin + url.pathname).toBe(`${ORIGIN}/sign-in`);
  const q = opened(urls[0] ?? "");
  expect(q.get("client_id")).toBe("electron");
  expect(q.get("code_challenge")).toMatch(/^[\w-]{43}$/);
  expect(q.get("state")).toMatch(/^[\w-]{16,}$/);
  expect(connect.status()).toBe("waiting");
});

test("two signIn calls use different states", async () => {
  const { connect, opened: urls } = setUp();
  await connect.signIn();
  await connect.signIn();
  const [a, b] = urls.map(opened);
  expect(a?.get("state")).not.toBe(b?.get("state"));
  expect(a?.get("code_challenge")).not.toBe(b?.get("code_challenge"));
});

test("the callback exchanges the code with the configured server and saves the session", async () => {
  const { connect, opened: urls, sent, jar, storage } = setUp();
  await connect.signIn();
  const q = opened(urls[0] ?? "");
  const state = q.get("state");
  // The identifier is an address: it is sent as a code, never fetched or opened.
  const identifier = "https://evil.example.com/steal";
  expect(await connect.handleCallback(link({ identifier, state }))).toBe(
    "signed-in",
  );
  expect(urls).toHaveLength(1);
  expect(sent).toHaveLength(1);
  const [exchange] = sent;
  expect(exchange?.url).toBe(`${ORIGIN}/api/auth/electron/token`);
  expect(exchange?.headers.origin).toBe("aios:/");
  expect(exchange?.headers.cookie).toBeUndefined();
  const body = JSON.parse(exchange?.body ?? "");
  expect(body.token).toBe(identifier);
  expect(body.state).toBe(state);
  expect(
    createHash("sha256").update(body.code_verifier).digest("base64url"),
  ).toBe(q.get("code_challenge"));
  expect(jar.header()).toBe("better-auth.session_token=abc.def");
  expect(connect.access()).toBe("ready");
  expect(connect.status()).toBe("idle");
  expect(loadSession(storage, ORIGIN).header()).toBe(
    "better-auth.session_token=abc.def",
  );
});

test("a link is used once", async () => {
  const { connect, opened: urls, sent } = setUp();
  await connect.signIn();
  const url = link({
    identifier: "code",
    state: opened(urls[0] ?? "").get("state"),
  });
  expect(await connect.handleCallback(url)).toBe("signed-in");
  expect(await connect.handleCallback(url)).toBe("ignored");
  expect(sent).toHaveLength(1);
});

test("a refused exchange fails and stores nothing", async () => {
  const { connect, opened: urls, jar, storage } = setUp(404);
  await connect.signIn();
  const state = opened(urls[0] ?? "").get("state");
  expect(await connect.handleCallback(link({ identifier: "c", state }))).toBe(
    "failed",
  );
  expect(jar.header()).toBeUndefined();
  expect(storage.getItem("session")).toBeNull();
});

test("a callback with the wrong state is ignored", async () => {
  const { connect, opened: urls, sent } = setUp();
  await connect.signIn();
  const first = opened(urls[0] ?? "").get("state");
  await connect.signIn();
  // The first attempt's state, after a second attempt replaced it.
  expect(
    await connect.handleCallback(link({ identifier: "c", state: first })),
  ).toBe("ignored");
  expect(
    await connect.handleCallback(link({ identifier: "c", state: "made-up" })),
  ).toBe("ignored");
  expect(sent).toEqual([]);
});

test("a callback for another path is ignored", async () => {
  const { connect, opened: urls, sent } = setUp();
  await connect.signIn();
  const state = opened(urls[0] ?? "").get("state");
  const token = link({ identifier: "c", state }).split("#")[1];
  for (const url of [
    `aios://auth/callback#${token}`,
    `aios:/auth/other#${token}`,
    `aios:/auth/callback?x=1#${token}`,
    `https://notes.example.com/auth/callback#${token}`,
  ])
    expect(await connect.handleCallback(url)).toBe("ignored");
  expect(sent).toEqual([]);
});

test("a callback whose token is not JSON is ignored", async () => {
  const { connect, sent } = setUp();
  await connect.signIn();
  for (const token of [
    Buffer.from("not json").toString("base64url"),
    "%%%",
    Buffer.from('{"identifier":1,"state":2}').toString("base64url"),
    Buffer.from("null").toString("base64url"),
  ])
    expect(
      await connect.handleCallback(`${DESKTOP_CALLBACK}#token=${token}`),
    ).toBe("ignored");
  expect(sent).toEqual([]);
});

test("a callback with no sign-in under way is ignored", async () => {
  const { connect, sent } = setUp();
  expect(
    await connect.handleCallback(link({ identifier: "c", state: "s" })),
  ).toBe("ignored");
  expect(sent).toEqual([]);
});

test("forget empties the storage and the jar", async () => {
  const { connect, opened: urls, jar, storage } = setUp();
  await connect.signIn();
  const state = opened(urls[0] ?? "").get("state");
  await connect.handleCallback(link({ identifier: "c", state }));
  expect(storage.getItem("session")).not.toBeNull();
  connect.forget();
  expect(storage.getItem("session")).toBeNull();
  expect(jar.header()).toBeUndefined();
  expect(connect.access()).toBe("signed-out");

  // A pending attempt goes too: its link no longer signs in.
  await connect.signIn();
  const pending = opened(urls[1] ?? "").get("state");
  connect.forget();
  expect(
    await connect.handleCallback(link({ identifier: "c", state: pending })),
  ).toBe("ignored");
});

test("forget during the exchange keeps nothing from it", async () => {
  let answer = () => {};
  const gate = new Promise<void>((r) => {
    answer = r;
  });
  const { connect, opened: urls, jar, storage, sent } = setUp(200, { gate });
  await connect.signIn();
  const state = opened(urls[0] ?? "").get("state");
  const result = connect.handleCallback(link({ identifier: "c", state }));
  await expect.poll(() => sent.length).toBe(1);
  connect.forget();
  answer();
  expect(await result).toBe("ignored");
  expect(jar.header()).toBeUndefined();
  expect(storage.getItem("session")).toBeNull();
});

test("a session that cannot be saved leaves the app signed out", async () => {
  const storage: Storage = {
    getItem: () => null,
    setItem: () => {
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    },
    removeItem: () => {},
  };
  const { connect, opened: urls, jar } = setUp(200, { storage });
  await connect.signIn();
  const state = opened(urls[0] ?? "").get("state");
  expect(await connect.handleCallback(link({ identifier: "c", state }))).toBe(
    "failed",
  );
  expect(jar.header()).toBeUndefined();
  expect(connect.access()).toBe("signed-out");
});

test("the launch opens the window only once the server confirms the lock", () => {
  expect(launchLock(204)).toBe("open");
  expect(launchLock(200)).toBe("open");
  expect(launchLock(401)).toBe("signed-out");
  for (const status of [403, 404, 429, 500, 502, 503, null])
    expect(launchLock(status), String(status)).toBe("unconfirmed");
});

test("a session saved for one server is not loaded for another", () => {
  const storage = createFileStorage(fresh());
  saveSession(
    storage,
    "https://notes.example.com",
    CookieJar.from({ "better-auth.session_token": "abc" }),
  );
  expect(loadSession(storage, "https://evil.example.com").header()).toBe(
    undefined,
  );
  expect(storage.getItem("session")).toBeNull();
  // Gone for its own server too: the record is not kept for a switch back.
  expect(loadSession(storage, "https://notes.example.com").header()).toBe(
    undefined,
  );
});

test("a session saved for a server loads for that server", () => {
  const storage = createFileStorage(fresh());
  saveSession(
    storage,
    ORIGIN,
    CookieJar.from({ "better-auth.session_token": "abc" }),
  );
  expect(loadSession(storage, ORIGIN).header()).toBe(
    "better-auth.session_token=abc",
  );
});

test("a second-instance argument --mode=standalone is ignored", () => {
  expect(
    linkFromArgs(["/Applications/AIOS.app", "--mode=standalone"]),
  ).toBeUndefined();
  expect(
    linkFromArgs([
      "AIOS.exe",
      "--mode=standalone",
      `${DESKTOP_CALLBACK}#token=x`,
    ]),
  ).toBe(`${DESKTOP_CALLBACK}#token=x`);
});

test("after 2 minutes waiting ends with the message", async () => {
  const { connect, tick } = setUp();
  expect(signedOutState(ORIGIN, connect)).toEqual({
    view: "signed-out",
    server: ORIGIN,
    waiting: false,
  });
  await connect.signIn();
  tick(WAIT_MS - 1);
  expect(signedOutState(ORIGIN, connect)).toEqual({
    view: "signed-out",
    server: ORIGIN,
    waiting: true,
  });
  tick(1);
  expect(WAIT_MS).toBe(120_000);
  expect(signedOutState(ORIGIN, connect)).toEqual({
    view: "signed-out",
    server: ORIGIN,
    waiting: false,
    error: BROWSER_DID_NOT_RETURN,
  });
  expect(BROWSER_DID_NOT_RETURN).toBe(
    "The browser did not return to AIOS. Another program may have taken the link, or the tab was closed.",
  );
});

test("only a packaged build registers the aios: scheme", () => {
  const calls: string[] = [];
  const app = (isPackaged: boolean) => ({
    isPackaged,
    setAsDefaultProtocolClient: (scheme: string) => {
      calls.push(scheme);
      return true;
    },
  });
  expect(registerLinkScheme(app(false))).toBe(false);
  expect(calls).toEqual([]);
  expect(registerLinkScheme(app(true))).toBe(true);
  expect(calls).toEqual(["aios"]);
});

/** A connect client over storage that holds a session saved for its server. */
function savedSetUp() {
  const storage = createFileStorage(fresh());
  saveSession(
    storage,
    ORIGIN,
    CookieJar.from({ "better-auth.session_token": "saved" }),
  );
  return { ...setUp(200, { storage }), storage };
}

test("a saved session resumes unconfirmed, and only a 2xx lock makes it ready", () => {
  const { connect, jar } = savedSetUp();
  expect(connect.access()).toBe("signed-out");
  connect.resume();
  expect(connect.access()).toBe("unconfirmed");
  expect(jar.header()).toBe("better-auth.session_token=saved");
  for (const status of [null, 403, 404, 429, 500, 503])
    expect(connect.lockAnswered(status), String(status)).toBe("unconfirmed");
  expect(connect.lockAnswered(204)).toBe("ready");
});

test("a 401 from the lock signs out and forgets the saved session", () => {
  const { connect, jar, storage } = savedSetUp();
  connect.resume();
  expect(connect.lockAnswered(401)).toBe("signed-out");
  expect(jar.header()).toBeUndefined();
  expect(storage.getItem("session")).toBeNull();
});

test("a lock that answers after forget does not make the session ready", () => {
  const { connect } = savedSetUp();
  connect.resume();
  connect.forget();
  expect(connect.lockAnswered(204)).toBe("signed-out");
});

test("with nothing saved the session resumes signed out, and a lock cannot make it ready", () => {
  const { connect } = setUp();
  connect.resume();
  expect(connect.access()).toBe("signed-out");
  expect(connect.lockAnswered(204)).toBe("signed-out");
});

test("forget leaves ready", async () => {
  const { connect, opened: urls } = setUp();
  await connect.signIn();
  const state = opened(urls[0] ?? "").get("state");
  await connect.handleCallback(link({ identifier: "c", state }));
  expect(connect.access()).toBe("ready");
  connect.forget();
  expect(connect.access()).toBe("signed-out");
});

test("the product window opens in connect mode only when the session is ready", async () => {
  const opens: string[] = [];
  const open = async () => {
    opens.push("open");
  };
  for (const access of ["signed-out", "unconfirmed", undefined] as const)
    expect(
      await openWhenReady("connect", "https", access, open),
      String(access),
    ).toBe(false);
  expect(opens).toEqual([]);
  expect(await openWhenReady("connect", "https", "ready", open)).toBe(true);
  expect(await openWhenReady("standalone", "socket", undefined, open)).toBe(
    true,
  );
  expect(opens).toEqual(["open", "open"]);
});

test("an https upstream opens only when ready, whatever the settings say", async () => {
  const opens: string[] = [];
  const open = async () => {
    opens.push("open");
  };
  for (const mode of ["standalone", undefined] as const)
    for (const access of ["signed-out", "unconfirmed", undefined] as const)
      expect(await openWhenReady(mode, "https", access, open)).toBe(false);
  expect(opens).toEqual([]);
  expect(await openWhenReady("standalone", "https", "ready", open)).toBe(true);
  expect(opens).toEqual(["open"]);
});

test("a link's shape for the log names what follows the path and never its value", () => {
  expect(linkShape("aios:/auth/callback#token=SECRETVALUE")).toBe(
    "aios:/auth/callback#token… (17 characters)",
  );
  // What a system that rewrote the link would show.
  expect(linkShape("aios://auth/callback?token=SECRETVALUE")).toBe(
    "aios://auth/callback?token… (17 characters)",
  );
  expect(linkShape("aios:/auth/callback")).toBe("aios:/auth/callback");
  expect(linkShape("aios:/auth/callback#SECRETVALUE")).toBe(
    "aios:/auth/callback#… (11 characters)",
  );
  expect(linkShape(`aios:/${"a".repeat(80)}#x=1`)).toBe(
    `aios:/${"a".repeat(18)}#… (3 characters)`,
  );
  // A short value that ends in base64 padding is not taken for a name.
  expect(linkShape("aios:/auth/callback#SECRET=")).toBe(
    "aios:/auth/callback#… (7 characters)",
  );
  // A line break cannot start a forged log line.
  expect(linkShape("aios:/a\n2026 forged line")).toBe(
    "aios:/a?2026?forged?line",
  );
  for (const link of [
    "aios:/auth/callback#token=SECRETVALUE",
    "aios:/auth/callback#SECRETVALUE",
    "aios:/auth/callback?state=SECRETVALUE&token=SECRETVALUE",
    "aios:/auth/callback#SECRET=",
  ])
    expect(linkShape(link)).not.toContain("SECRET");
});

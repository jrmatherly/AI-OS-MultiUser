import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, gzipSync } from "node:zlib";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { descendants, listening } from "../scripts/check-packaged.mjs";
import { chooseStandalone, h1, launch } from "./app.js";

const MiB = 1024 * 1024;

test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;

type Local = { origin: string; hits: string[]; close(): void };

/** A server in the test process, so not one of the app's processes. */
async function serve(answer: (path: string, res: ServerResponse) => void) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    answer(req.url ?? "", res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => server.close(),
  } satisfies Local;
}

// target: where a refused navigation or redirect would land. upstream: answers /go with a 302 to target.
let target: Local;
let upstream: Local;

test.beforeAll(async () => {
  target = await serve((_, res) => res.end("<title>outside</title>"));
  upstream = await serve((_, res) =>
    res.writeHead(302, { location: `${target.origin}/landed` }).end(),
  );
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-"));
  app = await launch(join(dir, "user-data"));
  page = await chooseStandalone(app);
  await expect(h1(page, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
});

test.afterAll(async () => {
  await app?.close();
  target?.close();
  upstream?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A stored zip of `size` bytes: padding, then one Markdown note, then the directory the server reads from the end. */
function zipOf(size: number): Buffer {
  const name = Buffer.from("note.md");
  const body = Buffer.from("# Imported\n\nWhole.\n");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(body), 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc32(body), 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  const rest =
    local.length + name.length + body.length + central.length + name.length;
  const padding = size - rest - eocd.length;
  central.writeUInt32LE(padding, 42);
  eocd.writeUInt32LE(padding + local.length + name.length + body.length, 16);
  return Buffer.concat([
    Buffer.alloc(padding, 0x61),
    local,
    name,
    body,
    central,
    name,
    eocd,
  ]);
}

test("the window loads the web UI from app://aios", async () => {
  expect(
    await page.evaluate(() => ({
      origin: location.origin,
      secure: isSecureContext,
    })),
  ).toEqual({ origin: "app://aios", secure: true });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Set up your personal space",
  );
});

test("the page cannot see a cookie", async () => {
  // The app signed in for the page: the session works, and its cookie stays in the main process.
  expect(
    await page.evaluate(async () => {
      const me = await fetch("/api/me");
      return { cookie: document.cookie, me: me.status };
    }),
  ).toEqual({ cookie: "", me: 200 });
});

test("the page has no Node", async () => {
  expect(await page.evaluate(() => [typeof require, typeof process])).toEqual([
    "undefined",
    "undefined",
  ]);
});

test("a new window is refused", async () => {
  expect(
    await page.evaluate(() => window.open("https://example.com") === null),
  ).toBe(true);
  expect(app.windows()).toHaveLength(1);
});

test("a page on another session cannot reach the handler", async () => {
  const outcome = await app.evaluate(async ({ BrowserWindow, session }) => {
    const other = new BrowserWindow({
      show: false,
      webPreferences: {
        session: session.fromPartition("other"),
        sandbox: true,
        contextIsolation: true,
      },
    });
    await other.loadURL("data:text/html,<title>other</title>");
    try {
      return await other.webContents.executeJavaScript(
        `fetch("app://aios/api/me", { mode: "no-cors" }).then(() => "reached", () => "failed")`,
      );
    } finally {
      other.destroy();
    }
  });
  expect(outcome).toBe("failed");
});

test("every permission is denied", async () => {
  // Asked and checked first: if requests were granted, getUserMedia would open the microphone.
  expect(
    await page.evaluate(async () => ({
      notifications: await Notification.requestPermission(),
      geolocation: (await navigator.permissions.query({ name: "geolocation" }))
        .state,
    })),
  ).toEqual({ notifications: "denied", geolocation: "denied" });
  expect(
    await page.evaluate(() =>
      navigator.mediaDevices.getUserMedia({ audio: true }).then(
        () => "granted",
        () => "rejected",
      ),
    ),
  ).toBe("rejected");
});

test("no process of the app listens on TCP", async () => {
  const pids = descendants(app.process().pid);
  expect(pids.length).toBeGreaterThan(1);
  // Playwright's own --inspect=0 and --remote-debugging-port=0, which a packaged build cannot take.
  const inspector = new URL(
    await app.evaluate(
      () => process.getBuiltinModule("node:inspector").url() ?? "",
    ),
  ).port;
  const devtools = readFileSync(
    join(dir, "user-data", "DevToolsActivePort"),
    "utf8",
  ).split("\n")[0];
  const main = String(app.process().pid);
  const all = listening(pids).split("\n").slice(1);
  expect(all.length).toBeGreaterThan(0);
  expect(
    all.filter(
      (line: string) =>
        line.split(/\s+/)[1] !== main ||
        !(
          line.endsWith(`:${inspector} (LISTEN)`) ||
          line.endsWith(`:${devtools} (LISTEN)`)
        ),
    ),
  ).toEqual([]);
});

test("a 50 MiB import arrives whole and a 51 MiB one gets the server's 413", async () => {
  const post = async (size: number) => {
    const file = join(dir, `import-${size}.zip`);
    writeFileSync(file, zipOf(size));
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "import-file";
      document.body.append(input);
    });
    await page.setInputFiles("#import-file", file);
    return page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>("#import-file");
      const form = new FormData();
      form.set("scope", "org");
      form.set("file", input?.files?.[0] ?? "");
      input?.remove();
      const r = await fetch("/api/import", { method: "POST", body: form });
      return { status: r.status, body: await r.json() };
    });
  };
  // The form's boundaries and the scope field take the last few hundred bytes.
  expect(await post(50 * MiB - 4096)).toEqual({
    status: 200,
    body: { created: 1, revised: 0, rejected: [] },
  });
  const over = await post(51 * MiB);
  expect(over.status).toBe(413);
  expect(over.body.error.code).toBe("IMPORT_TOO_LARGE");
});

test("a redirect off the window's origin is refused", async () => {
  // A second hardened window whose upstream answers 302 to another origin: the standalone server never does.
  const outcome = await app.evaluate(
    async ({ BrowserWindow, net, session }, { dist, origin }) => {
      const require = process
        .getBuiltinModule("node:module")
        .createRequire(`${dist}/`);
      const { hardenWindow } = require(`${dist}/harden.js`);
      const { httpsSender, registerHandler } = require(
        `${dist}/transport/handler.js`,
      );
      const { CookieJar } = require(`${dist}/transport/jar.js`);
      const ses = session.fromPartition("redirect-test");
      const jar = new CookieJar();
      registerHandler(
        ses,
        () => ({ kind: "https", origin }),
        jar,
        httpsSender(
          net,
          session.fromPartition("redirect-upstream"),
          jar,
          () => origin,
        ),
      );
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true },
      });
      try {
        hardenWindow(win, "app://aios");
        const loaded = await win.loadURL("app://aios/go").then(
          () => "loaded",
          () => "refused",
        );
        return { loaded, url: win.webContents.getURL() };
      } finally {
        win.destroy();
      }
    },
    { dist: join(import.meta.dirname, "..", "dist"), origin: upstream.origin },
  );
  expect(upstream.hits).toEqual(["/go"]);
  expect(target.hits).toEqual([]);
  expect(outcome.loaded).toBe("refused");
  expect(outcome.url).not.toContain(target.origin);
});

/** What a page in a hardened window over its own handler reads from `origin`'s `/text`. */
const fetchThroughHandler = (origin: string, name: string) =>
  app.evaluate(
    async ({ BrowserWindow, net, session }, { dist, origin, name }) => {
      const require = process
        .getBuiltinModule("node:module")
        .createRequire(`${dist}/`);
      const { httpsSender, registerHandler } = require(
        `${dist}/transport/handler.js`,
      );
      const { CookieJar } = require(`${dist}/transport/jar.js`);
      const ses = session.fromPartition(name);
      const jar = new CookieJar();
      registerHandler(
        ses,
        () => ({ kind: "https", origin }),
        jar,
        httpsSender(
          net,
          session.fromPartition(`${name}-upstream`),
          jar,
          () => origin,
        ),
      );
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true },
      });
      try {
        await win.loadURL("app://aios/page");
        return await win.webContents.executeJavaScript(
          `fetch("/text").then(async (r) => ({ status: r.status, encoding: r.headers.get("content-encoding"), length: r.headers.get("content-length"), body: await r.text() }), (e) => ({ error: String(e) }))`,
        );
      } finally {
        win.destroy();
      }
    },
    { dist: join(import.meta.dirname, "..", "dist"), origin, name },
  );

test("a gzip-encoded upstream response arrives at the page decoded exactly once", async () => {
  const text = "decoded once ".repeat(200);
  const packed = gzipSync(text);
  // The compressed length, as a proxy that compresses a whole body sends it.
  const gzip = await serve((_, res) =>
    res
      .writeHead(200, {
        "content-type": "text/plain",
        "content-encoding": "gzip",
        "content-length": String(packed.length),
      })
      .end(packed),
  );
  try {
    expect(await fetchThroughHandler(gzip.origin, "gzip-test")).toEqual({
      status: 200,
      encoding: null,
      length: null,
      body: text,
    });
  } finally {
    gzip.close();
  }
});

test("an uncompressed response keeps its content-length", async () => {
  const text = "plain text";
  const plain = await serve((_, res) =>
    res
      .writeHead(200, {
        "content-type": "text/plain",
        "content-length": String(text.length),
      })
      .end(text),
  );
  try {
    expect(await fetchThroughHandler(plain.origin, "plain-test")).toEqual({
      status: 200,
      encoding: null,
      length: String(text.length),
      body: text,
    });
  } finally {
    plain.close();
  }
});

test("a redirect's cookie reaches the jar only from the upstream's own origin", async () => {
  const redirecting = () =>
    serve((path, res) =>
      path === "/elsewhere"
        ? res.end("landed")
        : res
            .writeHead(302, {
              location: "/elsewhere",
              "set-cookie": "planted=1; Path=/",
            })
            .end(),
    );
  const own = await redirecting();
  const other = await redirecting();
  try {
    const jar = await app.evaluate(
      async ({ net, session }, { dist, own, other }) => {
        const require = process
          .getBuiltinModule("node:module")
          .createRequire(`${dist}/`);
        const { httpsSender } = require(`${dist}/transport/handler.js`);
        const { CookieJar } = require(`${dist}/transport/jar.js`);
        const ses = session.fromPartition("redirect-cookies");
        const jar = new CookieJar();
        const send = httpsSender(net, ses, jar, () => own);
        // Another request on the same session, as a probe of another address would be.
        await ses
          .fetch(`${other}/readyz`, { credentials: "omit" })
          .catch(() => undefined);
        const fromOther = jar.header() ?? null;
        await send(`${own}/go`, { method: "GET", headers: {}, body: null });
        return { fromOther, fromOwn: jar.header() ?? null };
      },
      {
        dist: join(import.meta.dirname, "..", "dist"),
        own: own.origin,
        other: other.origin,
      },
    );
    expect(other.hits).toEqual(["/readyz", "/elsewhere"]);
    expect(jar).toEqual({ fromOther: null, fromOwn: "planted=1" });
  } finally {
    own.close();
    other.close();
  }
});

test("a load that a newer load replaces is told apart from a failed load", async () => {
  const outcome = await app.evaluate(
    async ({ BrowserWindow, session }, dist) => {
      const require = process
        .getBuiltinModule("node:module")
        .createRequire(`${dist}/`);
      const { abortedByNavigation } = require(`${dist}/harden.js`);
      const shape = (e: { code?: string; errno?: number }) => ({
        code: e.code,
        errno: e.errno,
        aborted: abortedByNavigation(e),
      });
      const win = new BrowserWindow({
        show: false,
        webPreferences: {
          session: session.fromPartition("aios"),
          sandbox: true,
          contextIsolation: true,
        },
      });
      try {
        const replaced = win
          .loadURL("app://aios/personal")
          .then(() => "loaded", shape);
        const newer = win.loadURL("app://aios/org").then(() => "loaded", shape);
        const [first, second] = await Promise.all([replaced, newer]);
        // Port 1, which Chromium refuses to load.
        const failed = await win
          .loadURL("http://127.0.0.1:1/")
          .then(() => "loaded", shape);
        return { first, second, failed };
      } finally {
        win.destroy();
      }
    },
    join(import.meta.dirname, "..", "dist"),
  );
  expect(outcome).toEqual({
    first: { code: "ERR_ABORTED", errno: -3, aborted: true },
    second: "loaded",
    // Measured: ERR_UNSAFE_PORT (-312). Any failure but an abort will do.
    failed: {
      code: expect.any(String),
      errno: expect.any(Number),
      aborted: false,
    },
  });
});

// Last: Playwright waits on the refused navigation before its next page action.
test("navigation away is refused", async () => {
  const to = `${target.origin}/navigated`;
  await app.evaluate(({ session, BrowserWindow }) => {
    const product = BrowserWindow.getAllWindows().find(
      (w) => w.webContents.session === session.fromPartition("aios"),
    );
    const g = globalThis as { tried?: Promise<string>; committed?: string[] };
    g.committed = [];
    // did-start-navigation fires before will-navigate refuses; did-navigate only on commit.
    product?.webContents.on("did-navigate", (_e, url) => {
      g.committed?.push(url);
    });
    // Added after hardenWindow's listener, so it runs once the decision is made.
    g.tried = new Promise((resolve) =>
      product?.webContents.once("will-navigate", (e) => resolve(e.url)),
    );
  });
  await page
    .evaluate((url) => {
      location.href = url;
    }, to)
    .catch(() => undefined);
  expect(
    await app.evaluate(() => (globalThis as { tried?: Promise<string> }).tried),
  ).toBe(to);
  // An allowed navigation reaches the local server within milliseconds.
  await expect
    .poll(() => target.hits.length, { timeout: 2_000 })
    .toBeGreaterThan(0)
    .catch(() => undefined);
  expect(target.hits).toEqual([]);
  const after = await app.evaluate(({ session, BrowserWindow }) => ({
    url: BrowserWindow.getAllWindows()
      .find((w) => w.webContents.session === session.fromPartition("aios"))
      ?.webContents.getURL(),
    committed: (globalThis as { committed?: string[] }).committed,
  }));
  expect(after.committed).toEqual([]);
  expect(after.url).toMatch(/^app:\/\/aios\//);
});

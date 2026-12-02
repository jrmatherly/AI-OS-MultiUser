import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  request as forward,
  type IncomingHttpHeaders,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { type SeedInfo, seed } from "../../web/e2e/seed.js";
import { h1, launch, setUpPersonal, unlock, windowAt } from "./app.js";
import { startServer } from "./server.js";

const SESSION_ENDED =
  "Your session on this server ended. It may have expired, or an administrator may have ended it. Sign in again.";

test.describe.configure({ mode: "serial" });

let dir: string;
let userData: string;
let info: SeedInfo;
let server: { url: string; stop(): Promise<void> };
let browser: Browser;
let alice: BrowserContext;
let app: ElectronApplication | undefined;

const host = () => new URL(server.url).host;
const settingsFile = () => join(userData, "settings.json");
const savedSettings = () =>
  JSON.parse(readFileSync(settingsFile(), "utf8")) as Record<string, unknown>;
const connectFile = () => join(userData, "connect.json");
const logText = () => readFileSync(join(userData, "logs", "app.log"), "utf8");
const count = (text: string, line: string) => text.split(line).length - 1;

/** A local HTTP server that records each request's headers. */
async function recorder(answer: string, delay = 0) {
  const hits: IncomingHttpHeaders[] = [];
  const s = createServer((req, res) => {
    hits.push(req.headers);
    setTimeout(
      () => res.writeHead(200, { "content-type": "text/html" }).end(answer),
      delay,
    );
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, hits, close: () => s.close() };
}

const relaunchedFile = () => join(userData, "relaunched");

/** The app, with the browser and the relaunch replaced so the test plays both. */
async function start(): Promise<ElectronApplication> {
  const a = await launch(userData);
  await a.evaluate(({ app, shell }, marker) => {
    const g = globalThis as { opened?: string[] };
    g.opened = [];
    shell.openExternal = async (url: string) => {
      g.opened?.push(url);
    };
    // To a file: the app quits right after, too soon to be asked.
    app.relaunch = () => {
      process.getBuiltinModule("node:fs").appendFileSync(marker, "1");
    };
  }, relaunchedFile());
  app = a;
  return a;
}

async function quit() {
  await app?.close();
  app = undefined;
}

const opened = (a: ElectronApplication) =>
  a.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);

const emitLink = (a: ElectronApplication, url: string) =>
  a.evaluate(({ app }, link) => {
    app.emit("open-url", { preventDefault() {} }, link);
  }, url);

async function openSettings(a: ElectronApplication) {
  await a.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === "Settings…")
      ?.click(),
  );
  const shell = await windowAt(a, "app://shell");
  await expect(h1(shell, "Settings")).toBeVisible();
  return shell;
}

/**
 * Records each aios: address a page navigates to and stops it there, as
 * apps/web/e2e/desktop-sign-in.spec.ts does: location.assign cannot be replaced.
 */
async function browserPage(context: BrowserContext) {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __appLinks: string[] }).__appLinks = seen;
    (
      window as unknown as { navigation: EventTarget }
    ).navigation.addEventListener("navigate", (e) => {
      const { destination } = e as unknown as {
        destination: { url: string };
      };
      if (destination.url.startsWith("aios:")) {
        seen.push(destination.url);
        e.preventDefault();
      }
    });
  });
  return page;
}

async function signedInContext(who: keyof SeedInfo["users"]) {
  const context = await browser.newContext({ baseURL: server.url });
  const r = await context.request.post("/api/auth/sign-in/email", {
    data: info.users[who],
    headers: { origin: server.url },
  });
  expect(r.status(), `sign-in as ${who}`).toBe(200);
  return context;
}

/** "Sign in with your browser", then the browser approves, then the link reaches the app. */
async function signInThroughBrowser(
  a: ElectronApplication,
  shell: Page,
  context: BrowserContext,
  serverUrl = server.url,
): Promise<Page> {
  const before = (await opened(a)).length;
  await shell
    .getByRole("button", { name: "Sign in with your browser" })
    .click();
  await expect.poll(async () => (await opened(a)).length).toBe(before + 1);
  const url = (await opened(a))[before] ?? "";
  expect(url.startsWith(`${serverUrl}/sign-in?client_id=electron&`)).toBe(true);
  const page = await browserPage(context);
  await page.goto(url);
  await expect(page).toHaveURL(/\/desktop-approve\?/);
  await page.getByRole("button", { name: "Approve" }).click();
  const links = () =>
    page.evaluate(
      () => (window as unknown as { __appLinks: string[] }).__appLinks,
    );
  await expect.poll(links).toHaveLength(1);
  const [link] = await links();
  await page.close();
  await emitLink(a, link ?? "");
  return windowAt(a, "app://aios");
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-connect-"));
  userData = join(dir, "user-data");
  const serverDir = join(dir, "server");
  mkdirSync(serverDir);
  info = await seed(serverDir);
  server = await startServer(serverDir);
  browser = await chromium.launch();
  // Alice's browser: signed in, with her personal space set up and unlocked.
  alice = await signedInContext("alice");
  const personal = await alice.newPage();
  await personal.goto("/personal");
  await setUpPersonal(personal);
  await personal.close();
});

test.afterAll(async () => {
  await quit();
  await browser?.close();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("an address that is not an AIOS server is refused with its message", async () => {
  const other = await recorder("<!doctype html><title>Hello</title>");
  try {
    const a = await start();
    const shell = await windowAt(a, "app://shell");
    await shell
      .getByRole("button", { name: "Connect to my organization's server" })
      .click();
    await expect(
      h1(shell, "Connect to your organization's server"),
    ).toBeVisible();
    await shell.getByLabel("Server address").fill(other.origin);
    await shell.getByRole("button", { name: "Connect" }).click();
    const message = `${new URL(other.origin).host} answered, but it is not an AIOS server.`;
    await expect(shell.getByRole("alert")).toHaveText(message);
    // Tied to the field, and the typed address is kept.
    await expect(
      shell.getByLabel("Server address"),
    ).toHaveAccessibleDescription(new RegExp(message.replace(/[.]/g, "\\.")));
    await expect(shell.getByLabel("Server address")).toHaveValue(other.origin);
    expect(existsSync(settingsFile())).toBe(false);

    await shell.getByLabel("Server address").fill("http://notes.example.com");
    await shell.getByRole("button", { name: "Connect" }).click();
    await expect(shell.getByRole("alert")).toHaveText(
      "AIOS connects to a server only over https. Type the address that starts with https://.",
    );
  } finally {
    other.close();
  }
});

test("a second address while one is being checked is not probed", async () => {
  if (!app) throw new Error("the app is not running");
  const slow = await recorder("<!doctype html><title>Slow</title>", 1_500);
  const other = await recorder("<!doctype html><title>Other</title>");
  try {
    const shell = await windowAt(app, "app://shell");
    await shell.evaluate(
      ([a, b]) => {
        const s = (
          window as unknown as {
            aiosShell: { chooseConnect(x: string): Promise<void> };
          }
        ).aiosShell;
        return Promise.all([
          s.chooseConnect(a ?? ""),
          s.chooseConnect(b ?? ""),
        ]);
      },
      [slow.origin, other.origin],
    );
    expect(slow.hits.length).toBeGreaterThan(0);
    expect(other.hits).toEqual([]);
    await expect(shell.getByRole("alert")).toHaveText(
      `${new URL(slow.origin).host} answered, but it is not an AIOS server.`,
    );
  } finally {
    slow.close();
    other.close();
  }
});

test("enter an address, sign in through the browser, land on the notes", async () => {
  if (!app) throw new Error("the app is not running");
  const shell = await windowAt(app, "app://shell");
  await shell.getByLabel("Server address").fill(server.url);
  await shell.getByRole("button", { name: "Connect" }).click();
  await expect(h1(shell, "Sign in")).toBeVisible();
  await expect(
    shell.getByText(`AIOS is connected to ${host()}.`, { exact: false }),
  ).toBeVisible();
  expect(savedSettings()).toMatchObject({
    mode: "connect",
    serverUrl: server.url,
  });
  // The exchange this runs is sent from the main process with Origin aios:/.
  const page = await signInThroughBrowser(app, shell, alice);
  await expect(h1(page, "Unlock your personal space")).toBeVisible({
    timeout: 60_000,
  });
  await page.getByRole("link", { name: "Organization" }).click();
  await expect(
    page.getByRole("link", { name: "Seeded seeded/org.md" }),
  ).toBeVisible();
  expect(page.url()).toBe("app://aios/org");
  expect(await page.evaluate(() => document.cookie)).toBe("");
});

test("the personal space starts locked", async () => {
  if (!app) throw new Error("the app is not running");
  const page = await windowAt(app, "app://aios");
  await page.getByRole("link", { name: "Personal" }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  // The browser's own session stays unlocked.
  const tab = await alice.newPage();
  await tab.goto("/personal");
  await expect(
    tab.getByRole("button", { name: "Lock", exact: true }),
  ).toBeVisible();
  await tab.close();
});

test("the remote page has no aiosDesktop", async () => {
  if (!app) throw new Error("the app is not running");
  const page = await windowAt(app, "app://aios");
  expect(
    await page.evaluate(() => [
      typeof (window as { aiosDesktop?: unknown }).aiosDesktop,
      typeof (window as { aiosShell?: unknown }).aiosShell,
    ]),
  ).toEqual(["undefined", "undefined"]);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("a second copy's --mode=standalone changes nothing", async () => {
  if (!app) throw new Error("the app is not running");
  const before = count(logText(), "a second copy was started");
  // The handler runs within emit; its only later step is a sign-in link, which these arguments lack.
  await app.evaluate(({ app }) => {
    app.emit("second-instance", {}, ["AIOS", "--mode=standalone"], "/");
  });
  expect(count(logText(), "a second copy was started")).toBe(before + 1);
  expect(savedSettings().mode).toBe("connect");
  expect(app.windows().map((w) => w.url().slice(0, 11))).toEqual([
    "app://aios/",
  ]);
  expect(existsSync(join(userData, "data"))).toBe(false);
});

test("a restart stays signed in", async () => {
  if (!app) throw new Error("the app is not running");
  await unlock(await windowAt(app, "app://aios"));
  await quit();
  // Sealed by safeStorage: the cookie's name and value are not in the file.
  expect(readFileSync(connectFile(), "utf8")).not.toMatch(/session_token/);
  const a = await start();
  const page = await windowAt(a, "app://aios");
  // Signed in, and locked again: the app locks a saved session's key at launch.
  await expect(h1(page, "Unlock your personal space")).toBeVisible({
    timeout: 60_000,
  });
  expect(await page.evaluate(async () => (await fetch("/api/me")).status)).toBe(
    200,
  );
});

test("signing out in the app shows the signed-out view", async () => {
  if (!app) throw new Error("the app is not running");
  const page = await windowAt(app, "app://aios");
  // As the personal unlock page does after a recovery code: the window still closes.
  await page.evaluate(() =>
    addEventListener("beforeunload", (e) => e.preventDefault()),
  );
  await page.getByRole("button", { name: "Sign out" }).click();
  const shell = await windowAt(app, "app://shell");
  await expect(h1(shell, "Sign in")).toBeVisible();
  await expect
    .poll(() => app?.windows().map((w) => w.url()))
    .toEqual(["app://shell/"]);
  // Through the handler, with whatever the jar still holds.
  expect(
    await app.evaluate(
      async ({ session }) =>
        (await session.fromPartition("aios").fetch("app://aios/api/me")).status,
    ),
  ).toBe(401);
  expect(JSON.parse(readFileSync(connectFile(), "utf8"))).toEqual({});
  // Their own sign-out, and a 401 after it, give no reason. A moment first: a reason would come from the main process.
  await new Promise((r) => setTimeout(r, 500));
  await expect(h1(shell, "Sign in")).toBeVisible();
  await expect(shell.getByRole("alert")).toHaveCount(0);
});

test("a link with a stale state does nothing", async () => {
  if (!app) throw new Error("the app is not running");
  const shell = await windowAt(app, "app://shell");
  await shell
    .getByRole("button", { name: "Sign in with your browser" })
    .click();
  await expect(shell.getByRole("status")).toBeVisible();
  const token = Buffer.from(
    JSON.stringify({ identifier: "made-up-code", state: "made-up-state" }),
  ).toString("base64url");
  const ignored = count(logText(), "sign-in link: ignored");
  await emitLink(app, `aios:/auth/callback#token=${token}`);
  // The app logs the link's outcome last, after anything it would show.
  await expect
    .poll(() => count(logText(), "sign-in link: ignored"))
    .toBe(ignored + 1);
  await expect(h1(shell, "Sign in")).toBeVisible();
  await expect(shell.getByRole("alert")).toHaveCount(0);
  expect(app.windows()).toHaveLength(1);
});

test("a member removed on the server is signed out on the next request", async () => {
  if (!app) throw new Error("the app is not running");
  const carol = await signedInContext("carol");
  const me = (await (await carol.request.get("/api/me")).json()) as {
    user: { id: string };
  };
  const page = await signInThroughBrowser(
    app,
    await windowAt(app, "app://shell"),
    carol,
  );
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible({
    timeout: 60_000,
  });
  const owner = await signedInContext("owner");
  const removed = await owner.request.delete(
    `/api/admin/members/${me.user.id}`,
    { headers: { origin: server.url } },
  );
  expect(removed.status()).toBe(204);
  await owner.close();
  await carol.close();
  await page.getByRole("link", { name: "Organization" }).click();
  const shell = await windowAt(app, "app://shell");
  await expect(h1(shell, "Sign in")).toBeVisible({ timeout: 30_000 });
  await expect(shell.getByRole("alert")).toHaveText(SESSION_ENDED);
  // Nothing was tried and failed, so the button is not "Try again".
  await expect(
    shell.getByRole("button", { name: "Sign in with your browser" }),
  ).toBeVisible();
});

test("a changed server address signs the app out", async () => {
  if (!app) throw new Error("the app is not running");
  await signInThroughBrowser(app, await windowAt(app, "app://shell"), alice);
  await quit();
  expect(JSON.parse(readFileSync(connectFile(), "utf8"))).toHaveProperty(
    "session",
  );
  const other = await recorder("<!doctype html><title>Other</title>");
  try {
    writeFileSync(
      settingsFile(),
      JSON.stringify({ ...savedSettings(), serverUrl: other.origin }),
    );
    // First with a store that cannot be written: the launch still shows its view.
    const tmp = `${connectFile()}.tmp`;
    mkdirSync(tmp);
    await start();
    await expect(
      h1(await windowAt(app as ElectronApplication, "app://shell"), "Sign in"),
    ).toBeVisible();
    expect(readFileSync(join(userData, "logs", "app.log"), "utf8")).toMatch(
      /the saved session could not be read: [A-Z_]+\n/,
    );
    await quit();
    rmSync(tmp, { recursive: true });

    const a = await start();
    const shell = await windowAt(a, "app://shell");
    await expect(h1(shell, "Sign in")).toBeVisible();
    await expect(
      shell.getByText(`AIOS is connected to ${new URL(other.origin).host}.`, {
        exact: false,
      }),
    ).toBeVisible();
    // A request through the app's handler after the launch: it reaches the new server, still without a cookie.
    expect(
      await a.evaluate(
        async ({ session }) =>
          (await session.fromPartition("aios").fetch("app://aios/api/me"))
            .status,
      ),
    ).toBe(200);
    expect(other.hits.length).toBeGreaterThan(0);
    expect(other.hits.filter((h) => h.cookie !== undefined)).toEqual([]);
    expect(a.windows()).toHaveLength(1);
    expect(JSON.parse(readFileSync(connectFile(), "utf8"))).toEqual({});
  } finally {
    other.close();
  }
});

test("switching to standalone and back keeps the server address", async () => {
  if (!app) throw new Error("the app is not running");
  const address = savedSettings().serverUrl;
  let shell = await openSettings(app);
  await expect(shell.getByText(/^Connected to /)).toBeVisible();
  let closed = app.waitForEvent("close");
  await shell.getByRole("button", { name: "Switch mode" }).click();
  await closed;
  app = undefined;
  expect(readFileSync(relaunchedFile(), "utf8")).toBe("1");
  expect(savedSettings()).toMatchObject({
    mode: "standalone",
    serverUrl: address,
  });

  let a = await start();
  const page = await windowAt(a, "app://aios");
  await expect(h1(page, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
  expect(existsSync(join(userData, "data"))).toBe(true);
  shell = await openSettings(a);
  closed = a.waitForEvent("close");
  await shell.getByRole("button", { name: "Switch mode" }).click();
  await closed;
  app = undefined;
  expect(savedSettings()).toMatchObject({
    mode: "connect",
    serverUrl: address,
  });

  a = await start();
  shell = await windowAt(a, "app://shell");
  await expect(h1(shell, "Sign in")).toBeVisible();
  expect(existsSync(join(userData, "data"))).toBe(true);
});

test("forget this server removes the address and the session", async () => {
  if (!app) throw new Error("the app is not running");
  const shell = await openSettings(app);
  await shell.getByRole("button", { name: "Forget this server" }).click();
  await expect(
    h1(shell, "Connect to your organization's server"),
  ).toBeVisible();
  expect(savedSettings()).not.toHaveProperty("serverUrl");
  expect(savedSettings().mode).toBe("connect");
});

test("a lock the server does not confirm keeps the notes closed, from the dock and a second copy too", async () => {
  if (!app) throw new Error("the app is not running");
  // A front that answers the lock route 500 while failLock is set, and forwards everything else.
  // 0 passes the lock through to the server.
  let lockStatus = 0;
  let backPort = 0;
  const front = createServer((req, res) => {
    if (
      lockStatus !== 0 &&
      req.method === "POST" &&
      req.url === "/api/personal/lock"
    ) {
      res.writeHead(lockStatus).end();
      return;
    }
    const up = forward(
      {
        host: "127.0.0.1",
        port: backPort,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((r) => front.listen(0, r));
  const { port } = front.address() as AddressInfo;
  const backDir = join(dir, "server-2");
  mkdirSync(backDir);
  const backInfo = await seed(backDir);
  const back = await startServer(backDir, { publicPort: port });
  backPort = back.port;
  const context = await browser.newContext({ baseURL: back.url });
  try {
    const r = await context.request.post("/api/auth/sign-in/email", {
      data: backInfo.users.alice,
      headers: { origin: back.url },
    });
    expect(r.status()).toBe(200);
    const tab = await context.newPage();
    await tab.goto("/personal");
    await setUpPersonal(tab);
    await tab.close();

    let shell = await windowAt(app, "app://shell");
    await shell.getByLabel("Server address").fill(back.url);
    await shell.getByRole("button", { name: "Connect" }).click();
    await expect(h1(shell, "Sign in")).toBeVisible();
    await unlock(await signInThroughBrowser(app, shell, context, back.url));
    await quit();

    lockStatus = 500;
    const a = await start();
    const unconfirmed =
      "The server did not confirm that your personal space is locked, so AIOS did not open it. Try again.";
    const shows = async () => {
      shell = await windowAt(a, "app://shell");
      await expect(shell.getByRole("alert")).toHaveText(unconfirmed);
      await new Promise((r) => setTimeout(r, 1_000));
      expect(a.windows().map((w) => w.url())).toEqual(["app://shell/"]);
    };
    const closeAll = async () => {
      await a.evaluate(({ BrowserWindow }) => {
        for (const w of BrowserWindow.getAllWindows()) w.close();
      });
      await expect.poll(() => a.windows().length).toBe(0);
    };
    await shows();
    // Only macOS keeps the app running with no window open.
    const mac = process.platform === "darwin";
    if (mac) {
      // The dock icon.
      await closeAll();
      await a.evaluate(({ app }) => app.emit("activate"));
      await shows();
      await closeAll();
    }
    // A second copy of the app.
    await a.evaluate(({ app }) => {
      app.emit("second-instance", {}, ["AIOS"], "/");
    });
    await shows();

    lockStatus = 0;
    await shell.getByRole("button", { name: "Try again" }).click();
    const page = await windowAt(a, "app://aios");
    await expect(h1(page, "Unlock your personal space")).toBeVisible({
      timeout: 60_000,
    });

    // A saved session the server no longer accepts: the next launch says so.
    await quit();
    lockStatus = 401;
    shell = await windowAt(await start(), "app://shell");
    await expect(shell.getByRole("alert")).toHaveText(SESSION_ENDED);
    await expect(
      shell.getByRole("button", { name: "Sign in with your browser" }),
    ).toBeVisible();
  } finally {
    await quit();
    await context.close();
    await back.stop();
    front.close();
  }
});

test("choosing this computer while an address is checked keeps this computer", async () => {
  // An AIOS server, as far as the address check can tell, that answers after 3 s.
  let answered = 0;
  const slow = createServer((req, res) => {
    setTimeout(() => {
      res.on("finish", () => {
        answered += 1;
      });
      if (req.url === "/api/sign-in-options")
        res
          .writeHead(200, { "content-type": "application/json" })
          .end('{"providers":[]}');
      else res.writeHead(200).end("ok");
    }, 3_000);
  });
  await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
  const own = join(dir, "user-data-race");
  const a = await launch(own);
  try {
    const shell = await windowAt(a, "app://shell");
    await shell
      .getByRole("button", { name: "Connect to my organization's server" })
      .click();
    await shell.getByLabel("Server address").fill(origin);
    await shell.getByRole("button", { name: "Connect" }).click();
    await shell.getByRole("button", { name: "Back", exact: true }).click();
    await shell.getByRole("button", { name: "On this computer only" }).click();
    expect(answered).toBe(0);
    const page = await windowAt(a, "app://aios");
    await expect(h1(page, "Set up your personal space")).toBeVisible({
      timeout: 60_000,
    });
    await expect.poll(() => answered).toBe(2);
    await expect
      .poll(() => readFileSync(join(own, "logs", "app.log"), "utf8"))
      .toContain("an address check ended after another choice");
    const saved = JSON.parse(
      readFileSync(join(own, "settings.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(saved.mode).toBe("standalone");
    expect(saved).not.toHaveProperty("serverUrl");
    expect(a.windows().map((w) => w.url().slice(0, 11))).toEqual([
      "app://aios/",
    ]);
  } finally {
    await a.close();
    slow.close();
  }
});

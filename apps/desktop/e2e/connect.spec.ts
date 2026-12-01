import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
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

/** The app, with the browser and the relaunch replaced so the test plays both. */
async function start(): Promise<ElectronApplication> {
  const a = await launch(userData);
  await a.evaluate(({ app, shell }) => {
    const g = globalThis as { opened?: string[]; relaunched?: number };
    g.opened = [];
    g.relaunched = 0;
    shell.openExternal = async (url: string) => {
      g.opened?.push(url);
    };
    app.relaunch = () => {
      g.relaunched = (g.relaunched ?? 0) + 1;
    };
  });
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
): Promise<Page> {
  const before = (await opened(a)).length;
  await shell
    .getByRole("button", { name: "Sign in with your browser" })
    .click();
  await expect.poll(async () => (await opened(a)).length).toBe(before + 1);
  const url = (await opened(a))[before] ?? "";
  expect(url.startsWith(`${server.url}/sign-in?client_id=electron&`)).toBe(
    true,
  );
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
  await app.evaluate(({ app }) => {
    app.emit("second-instance", {}, ["AIOS", "--mode=standalone"], "/");
  });
  await new Promise((r) => setTimeout(r, 1_000));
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
  await emitLink(app, `aios:/auth/callback#token=${token}`);
  await new Promise((r) => setTimeout(r, 1_000));
  await expect(h1(shell, "Sign in")).toBeVisible();
  await expect(shell.getByRole("alert")).toHaveCount(0);
  expect(app.windows()).toHaveLength(1);
  expect(readFileSync(join(userData, "logs", "app.log"), "utf8")).toContain(
    "sign-in link: ignored",
  );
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
    await new Promise((r) => setTimeout(r, 1_000));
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
  expect(
    await app.evaluate(
      () => (globalThis as { relaunched?: number }).relaunched,
    ),
  ).toBe(1);
  await closed;
  app = undefined;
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

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  APP_DIR,
  appListeners,
  BACKGROUND,
  h1,
  launch,
  openSettings,
  setUpPersonal,
  unlock,
  windowAt,
} from "./app.js";

const CHOOSE = "How do you want to use AIOS?";
const LOCAL_ONLY =
  "Your notes stay on this computer. Nothing is sent to a server.";
const SECRETS_MISSING =
  "The keys for the notes on this computer are missing. Without them the notes cannot be opened. Restore from a backup, or contact whoever set up this computer.";
const DATABASE =
  "The local database could not be opened. Your files have not been changed.";
const STOPPED =
  "AIOS stopped unexpectedly. Your notes are saved up to the last change.";
const SWITCH = "Let an AI app on this computer read and change my notes";
const CONNECTOR_TEXT =
  "This address works until you quit AIOS. After the next start, add it again with the new token. Personal notes are never shared. Any program on this computer that has the token can use it, from any account on it. The command stores the token in that AI app's settings file.";
const COMMAND =
  /^claude mcp add --transport http aios http:\/\/127\.0\.0\.1:(\d+)\/mcp --header "Authorization: Bearer ([A-Za-z0-9_-]{43})"$/;

test.describe.configure({ mode: "serial" });

let dir: string;
let userData: string;
let app: ElectronApplication | undefined;
let page: Page;

const logText = () => readFileSync(join(userData, "logs", "app.log"), "utf8");
const count = (text: string, line: string) => text.split(line).length - 1;

async function quit() {
  await app?.close();
  app = undefined;
}

/** Each file under data/ and a hash of its bytes. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out[path.slice(root.length)] = createHash("sha256")
      .update(readFileSync(path))
      .digest("hex");
  }
  return out;
}

/** A port nothing listens on now, from the system. */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

/** whoami over the connector port, as an MCP client sends it: a bearer token and no Origin. */
async function whoami(port: number, token: string) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "whoami", arguments: {} },
    }),
  });
  return { status: r.status, text: await r.text() };
}

/** The port and token in the shown command. */
async function shownCommand(shell: Page) {
  const command = await shell.getByLabel("Command").inputValue();
  const m = command.match(COMMAND);
  if (m === null) throw new Error(`not the command: ${command.slice(0, 40)}`);
  return { command, port: Number(m[1]), token: m[2] as string };
}

const settingsText = () =>
  readFileSync(join(userData, "settings.json"), "utf8");

let connectorPort: number;
let firstToken: string;

const serverPid = (a: ElectronApplication) =>
  a.evaluate(
    ({ app }) => app.getAppMetrics().find((m) => m.name === "aios-server")?.pid,
  );

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-standalone-"));
  userData = join(dir, "user-data");
});

test.afterAll(async () => {
  await quit();
  rmSync(dir, { recursive: true, force: true });
});

test("first launch asks how to use the app", async () => {
  app = await launch(userData);
  const urls: string[] = [];
  app.on("window", (w) =>
    w.on("framenavigated", (f) => {
      if (f === w.mainFrame()) urls.push(f.url());
    }),
  );
  const shell = await windowAt(app, "app://shell");
  await expect(h1(shell, CHOOSE)).toBeVisible();
  await expect(shell.getByText(LOCAL_ONLY)).toBeVisible();
  await expect(
    shell.getByRole("button", { name: "Connect to my organization's server" }),
  ).toBeVisible();

  // With the keyboard alone: each button in turn, with a visible focus ring.
  const ring = () =>
    shell.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      return [el.textContent, s.outlineStyle, s.outlineWidth];
    });
  await shell.keyboard.press("Tab");
  expect(await ring()).toEqual(["On this computer only", "solid", "3px"]);
  await shell.keyboard.press("Tab");
  expect(await ring()).toEqual([
    "Connect to my organization's server",
    "solid",
    "3px",
  ]);
  await shell.keyboard.press("Shift+Tab");
  await shell.keyboard.press("Enter");
  page = await windowAt(app, "app://aios");
  await expect(h1(page, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
  expect(urls.filter((u) => u.startsWith("app://aios/"))).not.toEqual([]);
  expect(
    urls.filter((u) => !/^app:\/\/(aios\/personal|shell\/)$/.test(u)),
  ).toEqual([]);
  expect(existsSync(join(userData, "secrets.bin"))).toBe(true);
});

test("the person types only a passphrase", async () => {
  await setUpPersonal(page);
  await expect(page.getByRole("link", { name: "New note" })).toBeVisible();
});

test("Sign out and Members are not shown", async () => {
  // The local account is the owner, whom the web UI would show both.
  await expect(page.getByRole("link", { name: "Audit log" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Members" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Teams", exact: true }),
  ).toHaveCount(0);
});

test("the switch is off on first run and no TCP socket is listed", async () => {
  if (!app) throw new Error("the app is not running");
  const shell = await openSettings(app);
  await expect(shell.getByRole("switch", { name: SWITCH })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await expect(shell.getByLabel("Command")).toHaveCount(0);
  expect(JSON.parse(settingsText()).connector).toEqual({
    enabled: false,
    port: 47800,
  });
  expect(await appListeners(app, userData)).toEqual([]);
});

test("turning it on shows a command, and a tool call with that token answers", async () => {
  if (!app) throw new Error("the app is not running");
  const running = app;
  const shell = await windowAt(running, "app://shell");
  connectorPort = await freePort();
  await shell.getByLabel("Port").fill(String(connectorPort));
  const toggle = shell.getByRole("switch", { name: SWITCH });
  await toggle.focus();
  await shell.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(toggle).toBeFocused();
  await expect(shell.getByText(CONNECTOR_TEXT, { exact: true })).toBeVisible();
  const { command, port, token } = await shownCommand(shell);
  expect(port).toBe(connectorPort);

  // The test puts back the text the clipboard held.
  const kept = await running.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await shell.getByRole("button", { name: "Copy" }).click();
    await expect(shell.getByText("Copied.")).toBeVisible();
    expect(
      await running.evaluate(({ clipboard }) => clipboard.readText()),
    ).toBe(command);
  } finally {
    await running.evaluate(({ clipboard }, t) => clipboard.writeText(t), kept);
  }

  const r = await whoami(connectorPort, token);
  expect(r.status).toBe(200);
  expect(r.text).toContain('"client":"local"');
  const listed = await appListeners(running, userData);
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatch(
    new RegExp(`TCP 127\\.0\\.0\\.1:${connectorPort} \\(LISTEN\\)$`),
  );
  expect(JSON.parse(settingsText()).connector).toEqual({
    enabled: true,
    port: connectorPort,
  });
  expect(settingsText()).not.toContain(token);
  expect(logText()).not.toContain(token);
  firstToken = token;
});

test("a port in use shows its message and leaves the switch off", async () => {
  if (!app) throw new Error("the app is not running");
  const shell = await windowAt(app, "app://shell");
  const toggle = shell.getByRole("switch", { name: SWITCH });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(whoami(connectorPort, firstToken)).rejects.toThrow();
  const holder = createServer();
  await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
  const held = (holder.address() as AddressInfo).port;
  try {
    const field = shell.getByLabel("Port");
    await field.fill(String(held));
    await toggle.click();
    await expect(
      shell.getByText(`Port ${held} is in use. Choose another.`),
    ).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAttribute(
      "aria-describedby",
      "connector-port-error",
    );
    expect(JSON.parse(settingsText()).connector.enabled).toBe(false);
  } finally {
    holder.close();
  }
  await shell.getByLabel("Port").fill(String(connectorPort));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
});

test("after a restart the token is different and the old one answers 401", async () => {
  await quit();
  app = await launch(userData);
  page = await windowAt(app, "app://aios");
  await expect(h1(page, "Unlock your personal space")).toBeVisible({
    timeout: 60_000,
  });
  await expect
    .poll(() =>
      count(logText(), `connector port: open on 127.0.0.1:${connectorPort}`),
    )
    .toBe(3);
  const shell = await openSettings(app);
  const toggle = shell.getByRole("switch", { name: SWITCH });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const { token } = await shownCommand(shell);
  expect(token).not.toBe(firstToken);
  const old = await whoami(connectorPort, firstToken);
  expect(old.status).toBe(401);
  expect((await whoami(connectorPort, token)).status).toBe(200);
  // Off again, and the settings window closed, for the tests after this one.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(await appListeners(app, userData)).toEqual([]);
  await shell.close();
});

test("a session that ended signs in again on the next /api/me", async () => {
  expect(
    await page.evaluate(async () => {
      const out = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const me = await fetch("/api/me");
      return [out.status, me.status];
    }),
  ).toEqual([200, 200]);
});

test("a second launch opens straight to the unlock page", async () => {
  await quit();
  app = await launch(userData);
  page = await windowAt(app, "app://aios");
  await unlock(page);
  // The first launch's choice only.
  expect(count(logText(), "shell: choose")).toBe(1);
});

test("quitting closes the database", async () => {
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("diary/first.md");
  await page.getByLabel("Title").fill("First entry");
  await page.getByLabel("Body").fill("A heron by the pond.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "First entry")).toBeVisible();
  await quit();
  // The server was asked to stop and closed PGlite itself: exit 0, not a kill.
  expect(logText().trimEnd().split("\n").at(-1)).toMatch(/server exited 0$/);

  app = await launch(userData);
  page = await windowAt(app, "app://aios");
  await unlock(page);
  await page.getByRole("link", { name: "First entry" }).click();
  await expect(page.getByText("A heron by the pond.")).toBeVisible();
});

test("a second copy focuses the first and exits", async () => {
  if (!app) throw new Error("the app is not running");
  const running = app;
  // With the windows kept in the background nothing is shown, so only CI checks that the window comes back.
  if (!BACKGROUND)
    await running.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.minimize(),
    );
  const state = () =>
    running.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return {
        url: w?.webContents.getURL().slice(0, 11),
        minimized: w?.isMinimized(),
        visible: w?.isVisible(),
      };
    });
  if (!BACKGROUND) await expect.poll(state).toMatchObject({ minimized: true });
  const electronPath = createRequire(import.meta.url)("electron") as string;
  const second = spawn(electronPath, [APP_DIR, `--user-data-dir=${userData}`], {
    stdio: "ignore",
  });
  const code = await Promise.race([
    new Promise<number | null>((r) => second.once("exit", r)),
    sleep(10_000).then(() => "still running" as const),
  ]);
  if (code === "still running") second.kill("SIGKILL");
  expect(code).toBe(0);
  // Restored and shown. Whether it also takes the keyboard is macOS's call: it
  // refuses activation to an app that is not in front, which is the case under test.
  if (!BACKGROUND)
    await expect
      .poll(state)
      .toEqual({ url: "app://aios/", minimized: false, visible: true });
  await expect.poll(logText).toContain("a second copy was started");
  expect(app.windows()).toHaveLength(1);
});

test("a killed server process shows the stopped page", async () => {
  if (!app) throw new Error("the app is not running");
  const pid = await serverPid(app);
  expect(pid).toBeGreaterThan(0);
  const ready = count(logText(), "standalone ready");
  // A page that holds its unload, after the clicks earlier tests made in it, does not keep the window.
  await page.evaluate(() =>
    addEventListener("beforeunload", (e) => e.preventDefault()),
  );
  process.kill(pid as number, "SIGKILL");
  let shell = await windowAt(app, "app://shell");
  await expect(shell.getByText(STOPPED)).toBeVisible();
  await expect
    .poll(() => app?.windows().map((w) => w.url()))
    .toEqual(["app://shell/"]);
  await sleep(5_000);
  expect(await serverPid(app)).toBeUndefined();
  expect(count(logText(), "standalone ready")).toBe(ready);

  // Settings…, then Back: the stopped page and its way out are shown again.
  await openSettings(app);
  await shell.getByRole("button", { name: "Back", exact: true }).click();
  await expect(shell.getByText(STOPPED)).toBeVisible();
  await expect(
    shell.getByRole("button", { name: "Start again" }),
  ).toBeVisible();

  if (process.platform === "darwin") {
    // Settings…, then the window closed and the dock icon clicked: the stopped page comes back.
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()
        ?.items.flatMap((i) => i.submenu?.items ?? [])
        .find((i) => i.label === "Settings…")
        ?.click(),
    );
    await expect(h1(shell, "Settings")).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) w.close();
    });
    await expect.poll(() => app?.windows().length).toBe(0);
    await app.evaluate(({ app }) => app.emit("activate"));
    shell = await windowAt(app, "app://shell");
    await expect(shell.getByText(STOPPED)).toBeVisible();
  }

  // A person starts it again, here with the keyboard.
  await shell.keyboard.press("Tab");
  await expect(
    shell.getByRole("button", { name: "Start again" }),
  ).toBeFocused();
  await shell.keyboard.press("Enter");
  page = await windowAt(app, "app://aios");
  await expect(h1(page, "Unlock your personal space")).toBeVisible({
    timeout: 60_000,
  });
});

test("deleted secrets with data present block the start", async () => {
  await quit();
  const secrets = join(userData, "secrets.bin");
  copyFileSync(secrets, join(dir, "secrets.kept"));
  rmSync(secrets);
  const ready = count(logText(), "standalone ready");
  app = await launch(userData);
  const shell = await windowAt(app, "app://shell");
  await expect(shell.getByText(SECRETS_MISSING)).toBeVisible();
  await quit();
  expect(existsSync(secrets)).toBe(false);
  expect(count(logText(), "standalone ready")).toBe(ready);
  copyFileSync(join(dir, "secrets.kept"), secrets);
});

test("notes that were here and are gone ask before anything is made, and Start new sets up", async () => {
  await quit();
  const other = join(dir, "emptied");
  mkdirSync(other);
  writeFileSync(
    join(other, "settings.json"),
    JSON.stringify({ mode: "standalone", notesMade: true }),
  );
  app = await launch(other);
  const shell = await windowAt(app, "app://shell");
  await expect(h1(shell, "No notes on this computer")).toBeVisible();
  await expect(
    shell.getByRole("button", { name: "Restore from a backup" }),
  ).toBeVisible();
  expect(existsSync(join(other, "secrets.bin"))).toBe(false);
  expect(existsSync(join(other, "data"))).toBe(false);
  await shell.getByRole("button", { name: "Start new" }).click();
  const fresh = await windowAt(app, "app://aios");
  await expect(h1(fresh, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
  await quit();
});

test("a database that does not open shows the database page", async () => {
  await quit();
  const data = join(userData, "data");
  writeFileSync(join(data, "PG_VERSION"), "not a version\n");
  const before = snapshot(data);
  app = await launch(userData);
  const shell = await windowAt(app, "app://shell");
  await expect(shell.getByText(DATABASE)).toBeVisible({ timeout: 60_000 });
  await quit();
  expect(snapshot(data)).toEqual(before);
});

test("--check-only never opens the connector port, whatever settings.json says", async () => {
  const other = join(dir, "check-only");
  mkdirSync(other);
  writeFileSync(
    join(other, "settings.json"),
    JSON.stringify({
      mode: "standalone",
      connector: { enabled: true, port: await freePort() },
    }),
  );
  const checking = await launch(other, "--check-only");
  try {
    await expect
      .poll(
        () => {
          try {
            return readFileSync(join(other, "logs", "app.log"), "utf8");
          } catch {
            return "";
          }
        },
        { timeout: 60_000 },
      )
      .toContain("window loaded");
    expect(await appListeners(checking, other)).toEqual([]);
    expect(readFileSync(join(other, "logs", "app.log"), "utf8")).not.toContain(
      "connector port",
    );
  } finally {
    await checking.close();
  }
});

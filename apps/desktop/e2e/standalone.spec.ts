import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import type {
  AssistantAnswer,
  AssistantState,
  AssistantWish,
} from "../src/ipc.js";
import { openBackup, readKey } from "../src/standalone/backup.js";
import {
  APP_DIR,
  appListeners,
  BACKGROUND,
  h1,
  launch,
  openSettings,
  openVault,
  setUpPersonal,
  shellShowing,
  unlock,
  vaultOpen,
  windowAt,
} from "./app.js";
import { start } from "./connect-helpers.js";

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
    JSON.stringify({
      mode: "standalone",
      notesMade: true,
      assistantPreview: true,
      assistant: { enabled: true, model: "claude-sonnet-5-6" },
    }),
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
  // The assistant's limit was in the database that is gone.
  const saved = JSON.parse(readFileSync(join(other, "settings.json"), "utf8"));
  expect(saved.assistantPreview).toBe(true);
  expect(saved).not.toHaveProperty("assistant");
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

type Shell = {
  assistant(): Promise<AssistantState>;
  setAssistant(wish: AssistantWish): Promise<AssistantAnswer>;
  restart(): Promise<void>;
  setConnector(enabled: boolean): Promise<void>;
  switchMode(): Promise<void>;
  takeBackupKey(): Promise<string | null>;
  backupKeySeen(): Promise<void>;
  backupNow(): Promise<unknown>;
  restore(key: string): Promise<unknown>;
};
/** Calls a function of the shell page's bridge, as the settings page does. */
const call = <K extends keyof Shell>(
  shell: Page,
  name: K,
  ...args: Parameters<Shell[K]>
): Promise<Awaited<ReturnType<Shell[K]>>> =>
  shell.evaluate(
    ([n, a]) =>
      (
        window as unknown as {
          aiosShell: Record<string, (...a: unknown[]) => Promise<never>>;
        }
      ).aiosShell[n as string]?.(...(a as unknown[])) as Promise<never>,
    [name, args] as const,
  );
const relaunched = (folder: string) => {
  try {
    return readFileSync(join(folder, "relaunched"), "utf8").length;
  } catch {
    return 0;
  }
};

test("a restart and a change of mode ask about a half-written vault note, and staying drops both", async () => {
  test.setTimeout(240_000);
  await quit();
  const other = join(dir, "restart");
  mkdirSync(other);
  writeFileSync(join(other, "settings.json"), '{"mode":"standalone"}');
  const running = await start(other);
  app = running;
  await windowAt(running, "app://aios");
  const v = await openVault(running);
  const pass = "copper meadow whistle 17";
  await v.getByLabel("Vault passphrase", { exact: true }).fill(pass);
  await v.getByLabel("Type it again").fill(pass);
  await v.getByRole("button", { name: "Continue" }).click();
  await expect(h1(v, "Save your vault recovery key")).toBeVisible({
    timeout: 30_000,
  });
  await v
    .getByLabel("Type your vault recovery key")
    .fill((await v.locator("code").textContent()) ?? "");
  await v.getByRole("button", { name: "Make the vault" }).click();
  await v.getByRole("button", { name: "New note" }).click();
  await v.getByLabel("Body").fill("Half a sentence");
  // The window reports unsaved text a moment after it is typed.
  await sleep(500);

  const answer = (response: number) =>
    running.evaluate(({ dialog }, r) => {
      const g = globalThis as { asked?: number };
      g.asked = 0;
      dialog.showMessageBox = (async () => {
        g.asked = (g.asked ?? 0) + 1;
        return { response: r, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    }, response);
  const asked = () =>
    running.evaluate(() => (globalThis as { asked?: number }).asked);
  const shell = await openSettings(running);
  const before = readFileSync(join(other, "settings.json"), "utf8");
  for (const name of ["restart", "switchMode"] as const) {
    // A start still writes its settings for a moment after its window opens, and a change of mode waits for it.
    await answer(1);
    await expect
      .poll(async () => {
        if ((await asked()) === 0) await call(shell, name);
        return asked();
      })
      .toBe(1);
    await expect(v.getByLabel("Body")).toHaveValue("Half a sentence");
    expect(await vaultOpen(running)).toBe(true);
  }
  expect(readFileSync(join(other, "settings.json"), "utf8")).toBe(before);

  // A plain quit later is no restart, and changes no mode.
  await answer(0);
  await quit();
  expect(relaunched(other)).toBe(0);
  expect(readFileSync(join(other, "settings.json"), "utf8")).toBe(before);

  const again = await start(other);
  app = again;
  await windowAt(again, "app://aios");
  const page = await openSettings(again);
  const closed = again.waitForEvent("close");
  await call(page, "restart").catch(() => {});
  await closed;
  app = undefined;
  expect(relaunched(other)).toBe(1);
  expect(readFileSync(join(other, "settings.json"), "utf8")).toBe(before);
});

test("a restore that the next launch finds finished has the assistant off", async () => {
  const other = join(dir, "restart");
  const file = join(other, "settings.json");
  const assistant = { enabled: true, model: "claude-sonnet-5-6" };
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), assistant }),
  );
  // As a crash leaves it after the last rename and before the journal goes.
  writeFileSync(
    join(other, "restore-pending.json"),
    JSON.stringify({ replaced: null, moved: [], startedAt: "2026-12-30" }),
  );
  app = await launch(other);
  await windowAt(app, "app://aios");
  expect(JSON.parse(readFileSync(file, "utf8"))).not.toHaveProperty(
    "assistant",
  );
  await quit();
});

test.describe("the assistant on an Apple Silicon Mac", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "the assistant is on an Apple Silicon Mac alone",
  );

  const KEY = "sk-ant-e2e-0123456789";
  const LIMIT = { model: "claude-sonnet-5-6", limit: 20 } as const;
  let folder: string;
  let memory: string;
  let claude: string;
  /** In place of Anthropic's list of models. */
  const anthropic = createHttpServer((req, res) => {
    res.writeHead(req.headers["x-api-key"] === KEY ? 200 : 401).end("{}");
  });

  const saved = () =>
    JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"));
  const logOf = () => readFileSync(join(folder, "logs", "app.log"), "utf8");
  const disks = () =>
    execFileSync("/sbin/mount", { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.includes(` on ${memory} (`)).length;
  const claudes = () =>
    execFileSync("/bin/ps", ["-axww", "-o", "comm="], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line === claude).length;
  const ports = async (a: ElectronApplication) =>
    (await appListeners(a, folder)).map((line) =>
      line.replace(/^.*TCP (\S+) \(LISTEN\)$/, "$1"),
    );
  /** The settings page once the start is over, and what it shows of the assistant. */
  async function settled(a: ElectronApplication) {
    page = await windowAt(a, "app://aios");
    const shell = await openSettings(a);
    return { shell, state: await call(shell, "assistant") };
  }

  test.beforeAll(async () => {
    await quit();
    folder = join(dir, "assistant-data");
    mkdirSync(folder);
    folder = realpathSync(folder);
    memory = join(folder, "assistant", "memory");
    // The Agent SDK's own copy is the same file as the pinned one, so nothing is downloaded.
    const sdk = createRequire(
      createRequire(join(APP_DIR, "..", "server", "package.json")).resolve(
        "@anthropic-ai/claude-agent-sdk",
      ),
    );
    const { claudeCodeVersion } = JSON.parse(
      readFileSync(
        join(
          APP_DIR,
          "..",
          "server",
          "node_modules",
          "@anthropic-ai",
          "claude-agent-sdk",
          "package.json",
        ),
        "utf8",
      ),
    );
    const at = join(folder, "assistant", claudeCodeVersion);
    mkdirSync(at, { recursive: true });
    claude = join(at, "claude");
    copyFileSync(
      sdk.resolve("@anthropic-ai/claude-agent-sdk-darwin-arm64/claude"),
      claude,
      constants.COPYFILE_FICLONE,
    );
    chmodSync(claude, 0o500);
    await new Promise<void>((r) => anthropic.listen(0, "127.0.0.1", r));
    const { port } = anthropic.address() as AddressInfo;
    process.env.AIOS_TEST_KEY_CHECK = `http://127.0.0.1:${port}/v1/models`;
    // Nothing may be downloaded either, whatever a test does.
    process.env.AIOS_TEST_DOWNLOAD = `http://127.0.0.1:${port}/none.tgz`;
    writeFileSync(join(folder, "settings.json"), '{"mode":"standalone"}');
  });

  test.afterAll(async () => {
    await quit();
    anthropic.close();
    delete process.env.AIOS_TEST_KEY_CHECK;
    delete process.env.AIOS_TEST_DOWNLOAD;
    delete process.env.AIOS_TEST_METER_PORT;
  });

  test("it is hidden without the preview line, and off with it", async () => {
    app = await start(folder);
    expect((await settled(app)).state).toEqual({ kind: "hidden" });
    await quit();
    writeFileSync(
      join(folder, "settings.json"),
      JSON.stringify({ ...saved(), assistantPreview: true }),
    );
    app = await start(folder);
    expect((await settled(app)).state).toEqual({
      kind: "off",
      model: "claude-sonnet-5-6",
      hasKey: false,
      hasProgram: true,
    });
    expect(await ports(app)).toEqual([]);
    expect(disks()).toBe(0);
  });

  test("a refused key stores nothing, and a good one waits for a restart that a person asks for", async () => {
    const running = app as ElectronApplication;
    const shell = await shellShowing(running, "Settings");
    const wish = { enabled: true, ...LIMIT } as const;
    expect(await call(shell, "setAssistant", { ...wish, key: "sk-no" })).toBe(
      "refused",
    );
    expect(await call(shell, "assistant")).toMatchObject({ hasKey: false });
    const { limit: _, ...unlimited } = wish;
    expect(await call(shell, "setAssistant", { ...unlimited, key: KEY })).toBe(
      "no-limit-given",
    );
    expect(await call(shell, "setAssistant", { ...wish, key: KEY })).toBe("ok");
    expect(await call(shell, "assistant")).toEqual({
      kind: "restart",
      to: "on",
    });
    expect(saved().assistant).toEqual({
      enabled: true,
      model: LIMIT.model,
      newLimit: 20,
    });
    // The server that runs is not touched.
    expect(await ports(running)).toEqual([]);
    const closed = running.waitForEvent("close");
    await call(shell, "restart").catch(() => {});
    await closed;
    app = undefined;
    expect(relaunched(folder)).toBe(1);
  });

  test("the next launch has it on, with its limit, one port and one disk", async () => {
    app = await start(folder);
    const { state } = await settled(app);
    expect(state).toMatchObject({ kind: "on", model: LIMIT.model });
    const { port } = state as Extract<AssistantState, { kind: "on" }>;
    expect((await ports(app)).sort()).toEqual([
      `127.0.0.1:${port}`,
      `[::1]:${port}`,
    ]);
    expect(disks()).toBe(1);
    expect(
      await page.evaluate(async () => {
        const r = await fetch("/api/admin/usage");
        return ((await r.json()) as { defaultLimit: number }).defaultLimit;
      }),
    ).toBe(20_000_000);
    expect(saved().assistant).toEqual({ enabled: true, model: LIMIT.model });
  });

  test("a server that was killed and started again has one disk", async () => {
    const running = app as ElectronApplication;
    process.kill((await serverPid(running)) as number, "SIGKILL");
    const shell = await shellShowing(running, "AIOS stopped");
    await shell.getByRole("button", { name: "Start again" }).click();
    expect((await settled(running)).state).toMatchObject({ kind: "on" });
    expect(disks()).toBe(1);
    expect(claudes()).toBeLessThanOrEqual(1);
  });

  test("a restore opens the notes with the assistant off, and its backup and the log hold no key", async () => {
    test.setTimeout(240_000);
    const running = app as ElectronApplication;
    let shell = await shellShowing(running, "Settings");
    const key = (await call(shell, "takeBackupKey")) as string;
    await call(shell, "backupKeySeen");
    const file = join(dir, "assistant.aiosbackup");
    await running.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: path,
      })) as typeof dialog.showSaveDialog;
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [path],
      })) as typeof dialog.showOpenDialog;
    }, file);
    await call(shell, "backupNow");
    const contents = openBackup(
      readFileSync(file),
      readKey(key) as Buffer,
      await running.evaluate(({ app }) => app.getVersion()),
    );
    const plain = Buffer.concat([
      Buffer.from(JSON.stringify(contents.secrets)),
      gunzipSync(contents.archive),
    ]);
    // The archive is read: the limit's row is in the audit log.
    expect(plain.includes("budget.default")).toBe(true);
    for (const text of [
      plain,
      Buffer.from(JSON.stringify(saved())),
      Buffer.from(logOf()),
    ])
      expect(text.includes(KEY)).toBe(false);

    const closed = page.waitForEvent("close");
    await call(shell, "restore", key).catch(() => {});
    await closed;
    const now = await settled(running);
    shell = now.shell;
    expect(now.state).toMatchObject({ kind: "off", hasKey: false });
    await expect(h1(page, "Set up your personal space")).toBeVisible({
      timeout: 60_000,
    });
    expect(saved()).toMatchObject({ assistantPreview: true });
    expect(saved()).not.toHaveProperty("assistant");
    expect(await ports(running)).toEqual([]);
    expect(disks()).toBe(0);
    // Another database, so the limit is asked for again.
    expect(
      await call(shell, "setAssistant", {
        enabled: true,
        model: LIMIT.model,
        key: KEY,
      }),
    ).toBe("no-limit-given");
    expect(
      await call(shell, "setAssistant", { enabled: true, ...LIMIT, key: KEY }),
    ).toBe("ok");
    await quit();
  });

  test("a meter port that another program holds gets no byte, and the notes open", async () => {
    let met = 0;
    const holder = createServer((socket) => {
      met++;
      socket.destroy();
    });
    await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
    process.env.AIOS_TEST_METER_PORT = String(
      (holder.address() as AddressInfo).port,
    );
    try {
      app = await start(folder);
      expect((await settled(app)).state).toEqual({ kind: "failed" });
      await expect(h1(page, "Set up your personal space")).toBeVisible({
        timeout: 60_000,
      });
      expect(logOf()).toContain("assistant: not started: AssistantPortError");
      expect(await ports(app)).toEqual([]);
      expect(met).toBe(0);
      // Not set, so the next launch still has it to do.
      expect(saved().assistant.newLimit).toBe(20);
      await expect.poll(disks, { timeout: 20_000 }).toBe(0);
    } finally {
      delete process.env.AIOS_TEST_METER_PORT;
      holder.close();
    }
    await quit();
  });

  test("--check-only never starts it, and a quit leaves no disk and no Claude Code", async () => {
    const loads = count(logOf(), "window loaded");
    const checking = await launch(folder, "--check-only");
    try {
      await expect
        .poll(() => count(logOf(), "window loaded"), { timeout: 60_000 })
        .toBe(loads + 1);
      expect(await ports(checking)).toEqual([]);
      expect(disks()).toBe(0);
    } finally {
      await checking.close();
    }
    app = await start(folder);
    expect((await settled(app)).state).toMatchObject({ kind: "on" });
    expect(disks()).toBe(1);
    await quit();
    expect(disks()).toBe(0);
    expect(claudes()).toBe(0);
    expect(existsSync(memory)).toBe(false);
  });

  test("notes that are gone have the assistant forgotten, also when that cannot be written", async () => {
    // The switch and the key are kept, and the limit was in the database.
    expect(saved().assistant.enabled).toBe(true);
    rmSync(join(folder, "data"), { recursive: true });
    const blocked = join(folder, "settings.json.tmp");
    mkdirSync(blocked);
    try {
      app = await start(folder);
      const { shell, state } = await settled(app);
      expect(state).toMatchObject({ kind: "off" });
      expect(logOf()).toContain("assistant: the settings were not saved: ");
      expect(saved().assistant.enabled).toBe(true);
      const { limit: _, ...unlimited } = LIMIT;
      expect(
        await call(shell, "setAssistant", {
          enabled: true,
          ...unlimited,
          key: KEY,
        }),
      ).toBe("no-limit-given");
      // What is saved next leaves it out.
      rmSync(blocked, { recursive: true });
      await call(shell, "setConnector", false);
      expect(saved()).not.toHaveProperty("assistant");
    } finally {
      rmSync(blocked, { recursive: true, force: true });
    }
    await quit();
  });
});

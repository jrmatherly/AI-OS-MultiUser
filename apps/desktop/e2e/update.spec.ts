import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  APP_DIR,
  chooseStandalone,
  h1,
  openSettings,
  windowAt,
} from "./app.js";

const CHOOSE = "How do you want to use AIOS?";
const HOSTILE = `<img src=x onerror="document.title='pwned'"><script>document.title='pwned'</script>`;
const NOTES = `### Notes\n\n- First line\n- **Bold** second\n${HOSTILE}`;

test.describe.configure({ mode: "serial" });

let dir: string;
let userData: string;
let app: ElectronApplication | undefined;

const logText = () => readFileSync(join(userData, "logs", "app.log"), "utf8");
const settings = () =>
  JSON.parse(readFileSync(join(userData, "settings.json"), "utf8"));
const logged = (line: string) =>
  expect.poll(logText, { timeout: 60_000 }).toContain(line);

type Found = {
  plan: "auto" | "notice";
  version?: string;
  notes?: string;
  ready?: boolean;
};

/** The unpackaged app with the test updater. The variable goes in this launch's environment only: one worker runs every spec file. */
async function launchWith(found: Found) {
  app = await electron.launch({
    args: [APP_DIR, `--user-data-dir=${userData}`],
    env: { ...process.env, AIOS_TEST_UPDATE: JSON.stringify(found) },
  });
  return app;
}

async function quit() {
  await app?.close();
  app = undefined;
}

const running = () => {
  if (!app) throw new Error("the app is not running");
  return app;
};

const shells = () =>
  running()
    .windows()
    .filter((w) => w.url().startsWith("app://shell/"));

/** The shell window that shows the update view. Another shell window ("Starting AIOS") can still be closing beside it. */
async function updateWindow(): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const w of shells())
          if (
            await h1(w, "Update available")
              .isVisible()
              .catch(() => false)
          )
            found = w;
        return found !== undefined;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  return found as Page;
}

/** How often the log has `line`: the log outlives a launch, so a line from an earlier one proves nothing. */
const times = (line: string) => logText().split(line).length - 1;

/** What the updater would say after a later check or a finished download. */
const say = (event: string, version: string, notes = "") =>
  running().evaluate(
    (_electron, [e, v, n]) => {
      (process as unknown as NodeJS.EventEmitter).emit(
        "aios-test-update",
        e,
        v,
        n,
      );
    },
    [event, version, notes],
  );

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-update-"));
  userData = join(dir, "user-data");
});

test.afterAll(async () => {
  await quit();
  rmSync(dir, { recursive: true, force: true });
});

test("an update found during first run waits for the notes window, then shows its notes as text", async () => {
  await launchWith({
    plan: "auto",
    version: "9.9.9",
    notes: NOTES,
    ready: false,
  });
  const first = await windowAt(running(), "app://shell");
  await expect(h1(first, CHOOSE)).toBeVisible();
  await logged("update found: 9.9.9");
  await sleep(500);
  await expect(h1(first, CHOOSE)).toBeVisible();
  expect(logText()).not.toContain("update window: opened");

  await chooseStandalone(running());
  await logged("update window: opened 9.9.9");
  const shell = await windowAt(running(), "app://shell");
  await expect(h1(shell, "Update available")).toBeVisible();
  await expect(shell.getByText("Version 9.9.9 is downloading.")).toBeVisible();
  const notes = shell.getByRole("region", { name: "Release notes" });
  await expect(notes.getByRole("heading", { level: 3 })).toHaveText("Notes");
  await expect(notes.getByRole("listitem")).toHaveText([
    "First line",
    "Bold second",
  ]);
  await expect(notes.locator("strong")).toHaveText("Bold");
  await expect(notes).toContainText(HOSTILE);
  await expect(
    shell.locator(".notes img, .notes script, .notes a"),
  ).toHaveCount(0);
  expect(await shell.title()).not.toContain("pwned");
  await expect(
    shell.getByRole("button", { name: "Restart and install" }),
  ).toBeDisabled();
  expect(settings().updateShown).toBe("9.9.9");
});

test("the open window follows the download: the button works once the update is ready", async () => {
  await say("update-downloaded", "9.9.9", NOTES);
  const shell = await windowAt(running(), "app://shell");
  await expect(
    shell.getByText("Version 9.9.9 is ready. Restart to install."),
  ).toBeVisible();
  await expect(
    shell.getByRole("button", { name: "Restart and install" }),
  ).toBeEnabled();
});

test("Not now closes it, and it stays closed when a later check finds another version", async () => {
  const shell = await updateWindow();
  await shell.getByRole("button", { name: "Not now" }).click();
  await expect.poll(() => shells().length).toBe(0);
  await windowAt(running(), "app://aios");

  await say("update-available", "9.9.10");
  await logged("update window: not opened for 9.9.10: found by a later check");
  await sleep(500);
  expect(shells()).toHaveLength(0);
  expect(settings().updateShown).toBe("9.9.9");
});

test("a closed Settings window stays closed when the update's state changes", async () => {
  const shell = await openSettings(running());
  await shell.getByRole("button", { name: "Back", exact: true }).click();
  await expect.poll(() => shells().length).toBe(0);
  await say("update-downloaded", "9.9.10");
  await logged("update ready: 9.9.10");
  await sleep(500);
  expect(shells()).toHaveLength(0);
});

test("the version already shown does not open the window again at the next launch", async () => {
  await quit();
  await launchWith({ plan: "auto", version: "9.9.9", notes: NOTES });
  await windowAt(running(), "app://aios");
  await logged("update window: not opened for 9.9.9: already shown");
  await logged("window loaded");
  await sleep(500);
  expect(shells()).toHaveLength(0);
});

test("a newer version opens it again, and no notes still give a usable window", async () => {
  await quit();
  await launchWith({ plan: "auto", version: "9.9.11" });
  await logged("update window: opened 9.9.11");
  const shell = await windowAt(running(), "app://shell");
  await expect(h1(shell, "Update available")).toBeVisible();
  await expect(
    shell.getByText("No release notes came with this version."),
  ).toBeVisible();
  await expect(
    shell.getByRole("region", { name: "Release notes" }),
  ).toHaveCount(0);
  await expect(
    shell.getByRole("button", { name: "Restart and install" }),
  ).toBeEnabled();
  await expect(shell.getByRole("button", { name: "Not now" })).toBeVisible();
  expect(settings().updateShown).toBe("9.9.11");
});

test("a build that only gives notice offers the release page and no install", async () => {
  await quit();
  await launchWith({ plan: "notice", version: "9.9.12", notes: "- One" });
  await logged("update window: opened 9.9.12");
  const shell = await windowAt(running(), "app://shell");
  await expect(shell.getByText("Version 9.9.12 is available.")).toBeVisible();
  await expect(
    shell.getByRole("button", { name: "Open the release page" }),
  ).toBeVisible();
  await expect(
    shell.getByRole("button", { name: "Restart and install" }),
  ).toHaveCount(0);
});

const MARK = / — update available$/;
const menuLabels = () =>
  running().evaluate(({ Menu }) =>
    (Menu.getApplicationMenu()?.items ?? [])
      .flatMap((i) => i.submenu?.items ?? [])
      .map((i) => i.label),
  );
const titles = () =>
  running().evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => w.getTitle()),
  );
const badge = () => running().evaluate(({ app }) => app.dock?.getBadge());

test("after Not now the indicator stays: a menu item, the Dock badge and the window title", async () => {
  const shell = await windowAt(running(), "app://shell");
  await expect.poll(titles).toHaveLength(2);
  for (const title of await titles()) expect(title).toMatch(MARK);
  await shell.getByRole("button", { name: "Not now" }).click();
  await expect.poll(() => shells().length).toBe(0);

  expect(await menuLabels()).toContain("Update Available…");
  if (process.platform === "darwin") expect(await badge()).toBe("1");
  // A page that changes its own title keeps the mark.
  const product = await windowAt(running(), "app://aios");
  await product.evaluate(() => {
    document.title = "Another page";
  });
  await expect.poll(titles).toEqual(["Another page — update available"]);
});

test("the menu item opens the same window again, notes included", async () => {
  await running().evaluate(({ Menu }) =>
    (Menu.getApplicationMenu()?.items ?? [])
      .flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === "Update Available…")
      ?.click(),
  );
  const shell = await windowAt(running(), "app://shell");
  await expect(h1(shell, "Update available")).toBeVisible();
  await expect(
    shell.getByRole("region", { name: "Release notes" }),
  ).toContainText("One");
});

test("Not now with the notes window closed brings the notes back, not a stale page", async () => {
  await running().evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      if (
        !w.isDestroyed() &&
        !w.webContents.isDestroyed() &&
        w.webContents.getURL().startsWith("app://aios/")
      )
        w.close();
  });
  await expect
    .poll(
      () =>
        running()
          .windows()
          .filter((w) => w.url().startsWith("app://aios/")).length,
    )
    .toBe(0);
  const shell = await windowAt(running(), "app://shell");
  await shell.getByRole("button", { name: "Not now" }).click();
  await windowAt(running(), "app://aios");
  await expect.poll(() => shells().length).toBe(0);
});

test("with no update there is no menu item, no badge and no mark", async () => {
  await quit();
  await launchWith({ plan: "auto" });
  await windowAt(running(), "app://aios");
  await logged("update check: nothing newer");
  await logged("window loaded");
  expect(await menuLabels()).not.toContain("Update Available…");
  if (process.platform === "darwin") expect(await badge()).toBe("");
  for (const title of await titles()) expect(title).not.toMatch(MARK);
});

test("the dot for the Windows taskbar is in the build", () => {
  expect(existsSync(join(APP_DIR, "dist", "shell", "update-dot.png"))).toBe(
    true,
  );
});

test("after an install that did not work, the next launch says so once", async () => {
  await quit();
  writeFileSync(
    join(userData, "settings.json"),
    JSON.stringify({
      ...settings(),
      updateShown: "9.9.9",
      updateFailed: "9.9.9",
    }),
  );
  await launchWith({ plan: "auto", version: "9.9.9", notes: NOTES });
  const shell = await updateWindow();
  await expect(shell.getByRole("alert")).toHaveText(
    "Version 9.9.9 did not install the last time. The log says why.",
  );
  await expect(
    shell.getByRole("button", { name: "Restart and install" }),
  ).toBeEnabled();
  expect(settings().updateFailed).toBeUndefined();

  // Said once: the launch after that opens nothing for the same version.
  await quit();
  const before = times("update window: not opened for 9.9.9: already shown");
  await launchWith({ plan: "auto", version: "9.9.9", notes: NOTES });
  await expect
    .poll(() => times("update window: not opened for 9.9.9: already shown"), {
      timeout: 60_000,
    })
    .toBe(before + 1);
});

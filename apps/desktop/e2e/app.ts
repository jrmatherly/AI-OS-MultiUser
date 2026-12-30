import { mkdirSync, mkdtempSync, readFileSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { descendants, listening } from "../scripts/check-packaged.mjs";
import type {
  AssistantAnswer,
  AssistantState,
  AssistantWish,
} from "../src/ipc.js";

// On a developer's computer the app under test shows no window and stays out of the Dock, so a run does not
// take the screen or the keyboard. CI keeps real windows. AIOS_TEST_BACKGROUND=0 shows them here too.
export const BACKGROUND =
  !process.env.CI && process.env.AIOS_TEST_BACKGROUND !== "0";
// In the environment, so a second copy a test starts by hand gets it as well.
process.env.AIOS_TEST_BACKGROUND = BACKGROUND ? "1" : "0";

export const APP_DIR = join(import.meta.dirname, "..");
export const PASSPHRASE = "violet harbour lantern 42";

export const h1 = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

/** Starts the app and records its windows, which Playwright's own `trace` option leaves out. */
export async function launchTraced(
  options: Parameters<typeof electron.launch>[0],
): Promise<ElectronApplication> {
  // In the folder CI keeps from the start: an app that hangs on quit never says it closed.
  const { outputDir } = test.info().project;
  mkdirSync(outputDir, { recursive: true });
  const tracesDir = mkdtempSync(join(outputDir, "aios-e2e-trace-"));
  const app = await electron.launch({ ...options, tracesDir });
  // The end of the app, not of a test: tests in a file share an app, and one that quits by itself is never closed by
  // a test. After a failure afterAll closes the app while the failed test is still the current one.
  app.once("close", () => {
    try {
      renameSync(tracesDir, test.info().outputPath(basename(tracesDir)));
    } catch (e) {
      console.warn("the trace of the app's windows was not moved:", e);
    }
  });
  await app
    .context()
    .tracing.start({ screenshots: true, snapshots: true })
    .catch((e) => console.warn("the app's windows are not recorded:", e));
  return app;
}

/** The unpackaged app on `userData`, with the real secure storage. */
export const launch = (userData: string, ...flags: string[]) =>
  launchTraced({ args: [APP_DIR, `--user-data-dir=${userData}`, ...flags] });

/** The shell window whose page has the heading `name`. Another shell window can still be closing beside it. */
export async function shellShowing(
  a: ElectronApplication,
  name: string,
): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const w of a.windows())
          if (
            w.url().startsWith("app://shell/") &&
            (await h1(w, name)
              .isVisible()
              .catch(() => false))
          )
            found = w;
        return found !== undefined;
      },
      { message: `no shell window shows "${name}"`, timeout: 60_000 },
    )
    .toBe(true);
  return found as Page;
}

/** Clicks a button that closes its own window, which can go before Playwright hears that its click was made. */
export async function clickToClose(button: Locator) {
  const page = button.page();
  await Promise.all([
    // Longer than the click's 30 seconds, so a button that cannot be clicked fails with the click's own reason.
    page.waitForEvent("close", { timeout: 45_000 }),
    button.click().catch((e) => {
      if (!page.isClosed()) throw e;
    }),
  ]);
}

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
export const call = <K extends keyof Shell>(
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

export async function openSettings(a: ElectronApplication) {
  await a.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === "Settings…")
      ?.click(),
  );
  return shellShowing(a, "Settings");
}

/** Whether the app itself has a vault window. Playwright can still list one that closed. */
export const vaultOpen = (a: ElectronApplication) =>
  a.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some(
      (w) =>
        !w.isDestroyed() &&
        !w.webContents.isDestroyed() &&
        w.webContents.getURL().startsWith("app://vault/"),
    ),
  );

/** "Vault…" in the menu, as a person opens it. */
export async function openVault(a: ElectronApplication) {
  // Playwright hears of a close after the app does. Until then windowAt would return the closed page.
  if (!(await vaultOpen(a)))
    await expect
      .poll(() => a.windows().some((w) => w.url().startsWith("app://vault/")), {
        message: "Playwright still lists the closed vault window",
        timeout: 60_000,
      })
      .toBe(false);
  await a.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === "Vault…")
      ?.click(),
  );
  return windowAt(a, "app://vault");
}

/** The lsof lines of the app's TCP listeners, less Playwright's own --inspect=0 and --remote-debugging-port=0, which a packaged build cannot take. */
export async function appListeners(
  app: ElectronApplication,
  userData: string,
): Promise<string[]> {
  const inspector = new URL(
    await app.evaluate(
      () => process.getBuiltinModule("node:inspector").url() ?? "",
    ),
  ).port;
  const devtools = readFileSync(
    join(userData, "DevToolsActivePort"),
    "utf8",
  ).split("\n")[0];
  const all = listening(descendants(app.process().pid)).split("\n").slice(1);
  // Playwright's two are always there: none at all means lsof saw nothing.
  if (all.length === 0) throw new Error("lsof listed no listener");
  // By port alone: a port has one listener, and on Windows the process id did not match (CI, 2026-12-01).
  return all.filter(
    (line: string) =>
      !(
        line.endsWith(`:${inspector} (LISTEN)`) ||
        line.endsWith(`:${devtools} (LISTEN)`)
      ),
  );
}

/** The process id of the server the app runs, which is not the app's own. */
export const serverPid = (a: ElectronApplication) =>
  a.evaluate(
    ({ app }) => app.getAppMetrics().find((m) => m.name === "aios-server")?.pid,
  );

/** The open window whose page is served from `origin`, once there is one. */
export async function windowAt(
  app: ElectronApplication,
  origin: "app://aios" | "app://shell" | "app://vault",
): Promise<Page> {
  const find = () =>
    app.windows().find((w) => w.url().startsWith(`${origin}/`));
  await expect.poll(find, { timeout: 60_000 }).toBeTruthy();
  return find() as Page;
}

/** First run: "On this computer only", then the product window. */
export async function chooseStandalone(app: ElectronApplication) {
  const shell = await windowAt(app, "app://shell");
  await shell.getByRole("button", { name: "On this computer only" }).click();
  return windowAt(app, "app://aios");
}

/** Sets up the personal space, confirming one of the recovery codes shown. */
export async function setUpPersonal(page: Page) {
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  const shown = page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(shown).toHaveCount(8, { timeout: 30_000 });
  await page
    .getByLabel("Type one of the codes")
    .fill((await shown.first().textContent()) ?? "");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
}

export async function unlock(page: Page) {
  await expect(h1(page, "Unlock your personal space")).toBeVisible({
    timeout: 60_000,
  });
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Lock", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
}

/** `state` names what the page shows, for the failure. */
export async function noViolations(page: Page, state: string) {
  // Legacy mode: the default opens a page of its own, which Electron does not support.
  const { violations } = await new AxeBuilder({ page })
    .setLegacyMode(true)
    .analyze();
  expect(
    violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target).join()}`),
    state,
  ).toEqual([]);
}

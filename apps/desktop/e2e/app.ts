import { join } from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
} from "@playwright/test";

export const APP_DIR = join(import.meta.dirname, "..");
export const PASSPHRASE = "violet harbour lantern 42";

export const h1 = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

/** The unpackaged app on `userData`, with the real secure storage. */
export const launch = (userData: string) =>
  electron.launch({ args: [APP_DIR, `--user-data-dir=${userData}`] });

/** The open window whose page is served from `origin`, once there is one. */
export async function windowAt(
  app: ElectronApplication,
  origin: "app://aios" | "app://shell",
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

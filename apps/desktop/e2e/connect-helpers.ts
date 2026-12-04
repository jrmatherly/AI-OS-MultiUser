import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  expect,
  type Page,
} from "@playwright/test";
import { launch, windowAt } from "./app.js";

/** The app on `userData`, with the browser and the relaunch replaced so the test plays both. A relaunch appends to `<userData>/relaunched`. */
export async function start(userData: string): Promise<ElectronApplication> {
  const a = await launch(userData);
  await a.evaluate(
    ({ app, shell }, marker) => {
      const g = globalThis as { opened?: string[] };
      g.opened = [];
      shell.openExternal = async (url: string) => {
        g.opened?.push(url);
      };
      // To a file: the app quits right after, too soon to be asked.
      app.relaunch = () => {
        process.getBuiltinModule("node:fs").appendFileSync(marker, "1");
      };
    },
    join(userData, "relaunched"),
  );
  return a;
}

export const opened = (a: ElectronApplication) =>
  a.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);

export const emitLink = (a: ElectronApplication, url: string) =>
  a.evaluate(({ app }, link) => {
    app.emit("open-url", { preventDefault() {} }, link);
  }, url);

/**
 * Records each aios: address a page navigates to and stops it there, as
 * apps/web/e2e/desktop-sign-in.spec.ts does: location.assign cannot be replaced.
 */
export async function browserPage(context: BrowserContext) {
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

/** A browser context signed in to `serverUrl` as `user`. */
export async function signedInContext(
  browser: Browser,
  serverUrl: string,
  user: { email: string; password: string },
) {
  const context = await browser.newContext({ baseURL: serverUrl });
  const r = await context.request.post("/api/auth/sign-in/email", {
    data: user,
    headers: { origin: serverUrl },
  });
  expect(r.status(), `sign-in as ${user.email}`).toBe(200);
  return context;
}

/** "Sign in with your browser", then the browser approves, then the link reaches the app. */
export async function signInThroughBrowser(
  a: ElectronApplication,
  shell: Page,
  context: BrowserContext,
  serverUrl: string,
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

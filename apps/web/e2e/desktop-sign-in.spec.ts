import { createHash, randomBytes } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { LOCAL_APP_WARNING } from "../src/copy";
import { expect, type RecordedRequest, test } from "./fixtures";

const APPROVE = "/api/auth/electron/transfer-user";

/** What the desktop app opens the browser with. */
function desktopQuery() {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const query = new URLSearchParams({
    client_id: "electron",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    state,
  }).toString();
  return { state, query };
}

/**
 * Records each aios: address the page navigates to, and stops it there.
 * location.assign cannot be replaced (it is unforgeable), so the Navigation
 * API's navigate event reads the address it was given.
 */
async function captureAppLinks(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __appLinks: string[] }).__appLinks = seen;
    (
      window as unknown as {
        navigation: EventTarget;
      }
    ).navigation.addEventListener("navigate", (e) => {
      const { destination } = e as unknown as { destination: { url: string } };
      if (destination.url.startsWith("aios:")) {
        seen.push(destination.url);
        e.preventDefault();
      }
    });
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { __appLinks: string[] }).__appLinks,
    );
}

const approvals = (requests: RecordedRequest[]) =>
  requests.filter((r) => new URL(r.url).pathname === APPROVE);

const heading = (page: Page) =>
  page.getByRole("heading", { name: "Sign in to the AIOS app" });

test("signed out: sign in, then the approval page, then a link", async ({
  page,
  seedInfo,
}) => {
  const links = await captureAppLinks(page);
  const { state, query } = desktopQuery();
  const { email, password } = seedInfo.users.alice;
  await page.goto(`/sign-in?${query}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/desktop-approve\?/);
  await expect(heading(page)).toBeVisible();

  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === APPROVE,
  );
  await page.getByRole("button", { name: "Approve" }).click();
  const { electron_authorization_code: code } = (await (
    await response
  ).json()) as { electron_authorization_code: string };
  await expect(page.getByRole("status")).toHaveText(
    "Return to the AIOS app. You can close this tab.",
  );
  await expect.poll(links).toHaveLength(1);
  const [link] = await links();
  const prefix = "aios:/auth/callback#token=";
  expect(link?.startsWith(prefix)).toBe(true);
  const token = JSON.parse(
    Buffer.from(link?.slice(prefix.length) ?? "", "base64url").toString(),
  );
  expect(token).toEqual({ identifier: code, state });
});

test("already signed in: the approval page is still shown", async ({
  page,
  signInAs,
  requests,
}) => {
  const links = await captureAppLinks(page);
  await signInAs(page, "alice");
  const { query } = desktopQuery();
  await page.goto(`/sign-in?${query}`);
  await expect(page).toHaveURL(/\/desktop-approve\?/);
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  // Network idle never comes on this page; a post on load would be out by now.
  await page.waitForTimeout(500);
  expect(approvals(requests)).toEqual([]);
  expect(await links()).toEqual([]);

  await page.getByRole("button", { name: "Approve" }).click();
  await expect.poll(links).toHaveLength(1);
  expect(approvals(requests)).toHaveLength(1);
});

test("cancel sends nothing", async ({ page, signInAs, requests }) => {
  const links = await captureAppLinks(page);
  await signInAs(page, "alice");
  await page.goto(`/desktop-approve?${desktopQuery().query}`);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Nothing was shared. You can close this tab.",
  );
  // Network idle never comes on this page; a post on load would be out by now.
  await page.waitForTimeout(500);
  expect(approvals(requests)).toEqual([]);
  expect(await links()).toEqual([]);
});

test("without the desktop query the approval page goes to sign-in", async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "alice");
  await page.goto("/desktop-approve");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("the page names the signed-in person and shows the local-app warning", async ({
  page,
  signInAs,
  seedInfo,
}) => {
  await signInAs(page, "alice");
  await page.goto(`/desktop-approve?${desktopQuery().query}`);
  await expect(page.getByRole("main")).toContainText(
    `You are signed in as ${seedInfo.users.alice.email}.`,
  );
  await expect(
    page.getByText(
      "If you approve, the AIOS app on this computer is signed in as you. Its personal space starts locked.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("note")).toHaveText(LOCAL_APP_WARNING);
});

test("the approval page passes axe", async ({ page, signInAs }) => {
  await signInAs(page, "alice");
  await page.goto(`/desktop-approve?${desktopQuery().query}`);
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
});

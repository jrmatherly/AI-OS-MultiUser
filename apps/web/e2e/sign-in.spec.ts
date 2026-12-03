import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const NO_LONGER_VALID = "This invitation is no longer valid";

async function signInWithForm(page: Page, email: string, password: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

const nav = (page: Page) => page.getByRole("navigation");

test("an administrator from deploy-time variables must change the password, then lands in the shell", {
  tag: "@bootstrap",
}, async ({ page, seedInfo }) => {
  const { email, password } = seedInfo.bootstrapAdmin;
  await signInWithForm(page, email, password);
  await expect(page).toHaveURL(/\/change-password$/);
  await page.getByLabel("Current password").fill(password);
  await page.getByLabel("New password").fill("a-new-admin-password-1");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(nav(page).getByText("Organization")).toBeVisible();
});

test("the sign-in page shows the password form and one button per provider", async ({
  page,
}) => {
  const options = (await (
    await page.request.get("/api/sign-in-options")
  ).json()) as {
    providers: { label: string }[];
  };
  expect(options.providers.length).toBeGreaterThan(1);
  await page.goto("/sign-in");
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").getByRole("button", { name: /^Sign in with / }),
  ).toHaveText(options.providers.map((p) => `Sign in with ${p.label}`));
});

test('a wrong password shows "Email or password is incorrect" and stays on the page', async ({
  page,
  seedInfo,
}) => {
  await signInWithForm(page, seedInfo.users.alice.email, "not-alices-password");
  await expect(page.getByText("Email or password is incorrect")).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("an invitation link sets a password and joins", async ({
  page,
  seedInfo,
}) => {
  await page.goto(seedInfo.inviteLink);
  await page.getByLabel("Name").fill("Invitee");
  await page.getByLabel("Password").fill("invitee-secret-1");
  await page.getByRole("button", { name: "Join" }).click();
  await expect(nav(page).getByText("Organization")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test('an expired invitation shows "This invitation is no longer valid" and no form', async ({
  page,
  seedInfo,
}) => {
  await page.goto(seedInfo.expiredInviteLink);
  await expect(page.getByText(NO_LONGER_VALID)).toBeVisible();
  await expect(page.locator("form")).toHaveCount(0);
});

test("a used invitation link shows the same message", async ({
  page,
  seedInfo,
}) => {
  await page.goto(seedInfo.usedInviteLink);
  await expect(page.getByText(NO_LONGER_VALID)).toBeVisible();
  await expect(page.locator("form")).toHaveCount(0);
});

test("every HTML response sends the content security policy", async ({
  page,
}) => {
  for (const path of [
    "/",
    "/sign-in",
    "/setup",
    "/invite/abc",
    "/no-such-page",
  ]) {
    const r = await page.request.get(path);
    expect(r.headers()["content-type"], path).toContain("text/html");
    const csp = r.headers()["content-security-policy"] ?? "";
    expect(csp, path).toContain("img-src 'self'");
    expect(csp, path).toContain("frame-ancestors 'none'");
    expect(r.headers()["x-content-type-options"], path).toBe("nosniff");
    expect(r.headers()["referrer-policy"], path).toBe("no-referrer");
  }
});

test("the sign-in page has no accessibility violations", async ({ page }) => {
  await page.goto("/sign-in");
  await expect(
    page.getByRole("button", { name: /^Sign in with / }).first(),
  ).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
});

test('an unknown path shows "Not found"', async ({ page }) => {
  await page.goto("/no-such-page");
  await expect(
    page.getByRole("heading", { name: "Not found", exact: true }),
  ).toBeVisible();
});

test("pages are revalidated, hashed files are cached, and a missing file is 404", async ({
  request,
}) => {
  const page = await request.get("/sign-in");
  expect(page.headers()["cache-control"]).toBe("no-cache");
  const asset = /\/assets\/[^"]+\.js/.exec(await page.text())?.[0] ?? "";
  const found = await request.get(asset);
  expect(found.headers()["cache-control"]).toContain("immutable");
  const missing = await request.get("/assets/no-such-file.js");
  expect(missing.status()).toBe(404);
});

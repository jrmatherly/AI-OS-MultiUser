import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { desktopQuery } from "./flows";

const NOT_SIGNED_IN =
  "That passkey did not sign you in. It may have been removed. Sign in another way.";
const REMOVED_NOTICE =
  "An administrator removed your passkeys. You can add one again on the Passkeys page.";

/** Chromium's virtual authenticator on this page: a platform one that keeps its keys and verifies the person. */
async function authenticator(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function addPasskey(page: Page, name: string): Promise<void> {
  await page.goto("/passkeys");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByRole("status")).toHaveText(`Added ${name}.`);
  await expect(
    page.getByRole("list", { name: "Your passkeys" }).getByText(name),
  ).toBeVisible();
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
}

const passkeyButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in with a passkey" });

test("a person adds a passkey, signs out and signs in with it", async ({
  page,
  personalUser,
}) => {
  await authenticator(page);
  await addPasskey(page, "Test laptop");
  await signOut(page);
  await passkeyButton(page).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  const me = (await (await page.request.get("/api/me")).json()) as {
    user: { email: string };
  };
  expect(me.user.email).toBe(personalUser.email);
});

test("a passkey added after the person left the page leaves them where they went", async ({
  page,
  personalUser,
}) => {
  void personalUser;
  await authenticator(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/auth/passkey/verify-registration", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/passkeys");
  await page.getByLabel("Name", { exact: true }).fill("Late key");
  const asked = page.waitForRequest("**/verify-registration");
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await asked;
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByLabel("Search notes")).toBeVisible();
  // Read after the passkey is stored, so the page has had its answer.
  const listed = page.waitForResponse("**/list-user-passkeys");
  release();
  await listed;
  await expect(page).toHaveURL(/\/search$/);
  await page.getByRole("link", { name: "Passkeys", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "Your passkeys" }).getByText("Late key"),
  ).toBeVisible();
});

test("a removed passkey no longer signs in", async ({ page, personalUser }) => {
  void personalUser;
  await authenticator(page);
  await addPasskey(page, "Old phone");
  await page.getByRole("button", { name: "Remove Old phone" }).click();
  await page.getByRole("button", { name: "Remove Old phone" }).click();
  await expect(page.getByRole("status")).toHaveText("Removed Old phone.");
  await expect(page.getByText("You have no passkeys.")).toBeVisible();
  await signOut(page);
  await passkeyButton(page).click();
  await expect(page.getByRole("alert")).toHaveText(NOT_SIGNED_IN);
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("a desktop sign-in with a passkey reaches the approval page", async ({
  page,
  personalUser,
}) => {
  void personalUser;
  await authenticator(page);
  await addPasskey(page, "Desk key");
  await signOut(page);
  await page.goto(`/sign-in?${desktopQuery().query}`);
  await passkeyButton(page).click();
  await expect(page).toHaveURL(/\/desktop-approve\?/);
  await expect(
    page.getByRole("heading", { name: "Sign in to the AIOS app" }),
  ).toBeVisible();
});

test("an administrator removes a member's passkeys and the member is told", async ({
  page,
  personalUser,
  browser,
  baseURL,
  signInAs,
}) => {
  await authenticator(page);
  await addPasskey(page, "Member key");

  // Its own address: three password sign-ins in this test would meet the limit of one.
  const context = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { "x-real-ip": "10.251.0.1" },
  });
  const admin = await context.newPage();
  await signInAs(admin, "admin");
  await admin.goto("/members");
  await admin
    .getByRole("list", { name: "Members", exact: true })
    .getByRole("listitem")
    .filter({ hasText: personalUser.email })
    .getByRole("button", { name: "Remove passkeys" })
    .click();
  await expect(
    admin.getByRole("heading", {
      name: `Remove ${personalUser.name}'s passkeys?`,
    }),
  ).toBeVisible();
  await admin.getByRole("button", { name: "Remove passkeys" }).click();
  await expect(admin.getByRole("status")).toHaveText("Removed 1 passkeys.");
  await context.close();

  await signOut(page);
  await passkeyButton(page).click();
  await expect(page.getByRole("alert")).toHaveText(NOT_SIGNED_IN);

  await page.getByLabel("Email").fill(personalUser.email);
  await page.getByLabel("Password", { exact: true }).fill("personal-secret-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  const notice = page.getByRole("complementary", { name: "Passkeys removed" });
  await expect(notice).toHaveText(REMOVED_NOTICE);
  await page.getByRole("link", { name: "Organization" }).click();
  await expect(notice).toHaveText(REMOVED_NOTICE);
  await notice.getByRole("link", { name: "Passkeys page" }).click();
  await expect(page).toHaveURL(/\/passkeys$/);

  await addPasskey(page, "New key");
  await expect(notice).toHaveCount(0);
  await page.getByRole("link", { name: "Organization" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

// The desktop app's window has no PublicKeyCredential that works; a browser without the API stands in for it.
test("a window that cannot use passkeys offers no passkey page, link or button", async ({
  page,
  personalUser,
  browser,
  baseURL,
  seedInfo,
}) => {
  await authenticator(page);
  await addPasskey(page, "Desktop key");
  const context = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { "x-real-ip": "10.251.0.2" },
  });
  const admin = await context.newPage();
  const headers = { origin: baseURL ?? "" };
  expect(
    (
      await admin.request.post("/api/auth/sign-in/email", {
        data: seedInfo.users.admin,
        headers,
      })
    ).status(),
  ).toBe(200);
  const removed = await admin.request.delete(
    `/api/admin/users/${personalUser.id}/passkeys`,
    { headers },
  );
  expect(await removed.json()).toEqual({ passkeys: 1 });
  await context.close();

  const desk = await page.context().newPage();
  await desk.addInitScript(() => {
    delete (window as { PublicKeyCredential?: unknown }).PublicKeyCredential;
  });
  await desk.goto("/");
  const notice = desk.getByRole("complementary", { name: "Passkeys removed" });
  await expect(notice).toHaveText(REMOVED_NOTICE);
  await expect(desk.getByRole("navigation", { name: "Main" })).toBeVisible();
  await expect(desk.getByRole("link", { name: /Passkeys/ })).toHaveCount(0);
  await desk.goto("/passkeys");
  await expect(desk.getByRole("heading", { name: "Not found" })).toBeVisible();
  await expect(desk.getByRole("button", { name: "Add a passkey" })).toHaveCount(
    0,
  );
  await desk.goto("/sign-in");
  await expect(desk.getByLabel("Email")).toBeVisible();
  await expect(passkeyButton(desk)).toHaveCount(0);
});

test("the passkeys page has no accessibility violations", async ({
  page,
  personalUser,
}) => {
  void personalUser;
  await authenticator(page);
  await addPasskey(page, "Axe key");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations, "list").toEqual([]);
  await page.getByRole("button", { name: "Remove Axe key" }).click();
  await expect(
    page.getByRole("heading", { name: "Remove Axe key?" }),
  ).toBeVisible();
  const confirm = await new AxeBuilder({ page }).analyze();
  expect(confirm.violations, "confirmation").toEqual([]);
});

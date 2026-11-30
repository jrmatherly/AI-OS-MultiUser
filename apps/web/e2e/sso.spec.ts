import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The users and providers of keycloak/aios-realm.json and global-setup.ts.
type KeycloakUser = "alice" | "bob" | "carol";
const EMAIL: Record<KeycloakUser, string> = {
  alice: "alice@auto.example.com",
  bob: "bob@guest.example.com",
  carol: "carol@auto.example.com",
};

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

/** From our sign-in page through the provider's button to Keycloak's login form. */
async function startSignIn(
  page: Page,
  provider: "Keycloak" | "Keycloak guests",
) {
  await page.goto("/sign-in");
  await page
    .getByRole("button", { name: `Sign in with ${provider}`, exact: true })
    .click();
}

async function keycloakLogin(page: Page, user: KeycloakUser) {
  await page.locator("#username").fill(user);
  await page.locator("#password").fill(`${user}-test-pass`);
  await page.locator("#kc-login").click();
}

async function me(page: Page) {
  const r = await page.request.get("/api/me");
  return {
    status: r.status(),
    body: r.ok()
      ? ((await r.json()) as {
          user: { id: string; email: string };
          orgRole: string;
          teams: { id: string; name: string }[];
        })
      : null,
  };
}

test.describe("single sign-on through Keycloak (needs E2E_OIDC_ISSUER)", () => {
  test.skip(
    !process.env.E2E_OIDC_ISSUER,
    "E2E_OIDC_ISSUER is unset: start Keycloak with apps/web/e2e/keycloak/up.sh",
  );

  test("a verified user on the owned domain signs in at Keycloak and joins as a member", async ({
    page,
  }) => {
    await startSignIn(page, "Keycloak");
    await keycloakLogin(page, "alice");
    await expect(nav(page).getByText("Organization")).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    const { body } = await me(page);
    expect(body?.user.email).toBe(EMAIL.alice);
    expect(body?.orgRole).toBe("member");
  });

  test("signing out and in again through Keycloak returns to the same account", async ({
    page,
  }) => {
    await startSignIn(page, "Keycloak");
    await keycloakLogin(page, "alice");
    await expect(nav(page).getByText("Organization")).toBeVisible();
    const first = await me(page);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect((await me(page)).status).toBe(401);

    // Keycloak's own session outlives ours, so it sends her straight back.
    await startSignIn(page, "Keycloak");
    await expect(nav(page).getByText("Organization")).toBeVisible();
    const second = await me(page);
    expect(second.body?.user.id).toBe(first.body?.user.id);
  });

  test("an address Keycloak has not verified is refused with a message the person can act on", async ({
    page,
  }) => {
    await startSignIn(page, "Keycloak");
    await keycloakLogin(page, "carol");
    await expect(page).toHaveURL(/\/sign-in\?error=EMAIL_NOT_VERIFIED$/);
    await expect(page.getByRole("alert")).toHaveText(
      "Your identity provider has not verified your email address. Verify it there, then sign in again.",
    );
    expect((await me(page)).status).toBe(401);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
  });

  test("the invitation-only provider refuses an uninvited person, then admits them with the invited role and team", async ({
    page,
    browser,
    signInAs,
    seedInfo,
    baseURL,
    extraHTTPHeaders,
  }) => {
    const guest = await (
      await browser.newContext({ baseURL, extraHTTPHeaders })
    ).newPage();
    await startSignIn(guest, "Keycloak guests");
    await keycloakLogin(guest, "bob");
    await expect(guest).toHaveURL(/\/sign-in\?error=INVITATION_REQUIRED$/);
    await expect(guest.getByRole("alert")).toHaveText(
      "You need an invitation to join. Ask an administrator to invite you, then sign in again.",
    );
    expect((await me(guest)).status).toBe(401);

    await signInAs(page, "admin");
    await page.goto("/members");
    await page.getByLabel("Email").fill(EMAIL.bob);
    await page.getByLabel("Role").selectOption("editor");
    await page.getByLabel("Team").selectOption(seedInfo.teams.t1);
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect(page.locator("main code")).toHaveText(/\/invite\/[\w-]+$/);

    // Keycloak remembers bob from the refused attempt, so no form this time.
    await startSignIn(guest, "Keycloak guests");
    await expect(nav(guest).getByText("Organization")).toBeVisible();
    const { body } = await me(guest);
    expect(body?.user.email).toBe(EMAIL.bob);
    expect(body?.orgRole).toBe("editor");
    expect(body?.teams.map((t) => t.id)).toEqual([seedInfo.teams.t1]);
    await guest.context().close();
  });
});

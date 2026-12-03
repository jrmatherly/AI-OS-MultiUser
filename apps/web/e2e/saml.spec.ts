import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  authorizeUrl,
  CLIENT_ID,
  consentShown,
  desktopQuery,
  keycloakLogin,
  me,
  pushToDirectory,
} from "./flows";
import { PORTS } from "./global-setup";

// Provider kc-saml of global-setup.ts, which SCIM is paired with, and the users dora and erin of keycloak/aios-realm.json.
const BUTTON = "Sign in with Keycloak SAML";

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

/** From our sign-in page, with `query`, through the SAML button to Keycloak. */
async function startSignIn(page: Page, query = "") {
  await page.goto(`/sign-in${query}`);
  await page.getByRole("button", { name: BUTTON, exact: true }).click();
}

test.describe("SAML sign-in through Keycloak (needs E2E_OIDC_ISSUER)", () => {
  test.skip(
    !process.env.E2E_OIDC_ISSUER,
    "E2E_OIDC_ISSUER is unset: start Keycloak with apps/web/e2e/keycloak/up.sh",
  );

  // kc-saml admits only people the directory has sent.
  test.beforeAll(async ({ playwright }) => {
    const api = await playwright.request.newContext({
      baseURL: `http://localhost:${PORTS.main}`,
    });
    await pushToDirectory(api, "dora@saml.example.com");
    await pushToDirectory(api, "erin@saml.example.com");
    await api.dispose();
  });

  test("a person the directory sent signs in at Keycloak's SAML form", async ({
    page,
  }) => {
    await startSignIn(page);
    await keycloakLogin(page, "dora");
    await expect(nav(page).getByText("Organization")).toBeVisible();
    const { body } = await me(page);
    expect(body?.user.email).toBe("dora@saml.example.com");
    expect(body?.orgRole).toBe("member");
  });

  test("signing in again finds the same person", async ({ page }) => {
    await startSignIn(page);
    await keycloakLogin(page, "dora");
    await expect(nav(page).getByText("Organization")).toBeVisible();
    const first = await me(page);

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect((await me(page)).status).toBe(401);

    // Keycloak's own session outlives ours, so it answers without its form.
    await startSignIn(page);
    await expect(nav(page).getByText("Organization")).toBeVisible();
    expect((await me(page)).body?.user.id).toBe(first.body?.user.id);
  });

  test("the desktop approval page follows a SAML sign-in", async ({ page }) => {
    await startSignIn(page, `?${desktopQuery().query}`);
    await keycloakLogin(page, "erin");
    await expect(page).toHaveURL(/\/desktop-approve\?/);
    await expect(
      page.getByRole("heading", { name: "Sign in to the AIOS app" }),
    ).toBeVisible();
  });

  test("an app's connect request continues after a SAML sign-in at Keycloak", async ({
    page,
    baseURL,
  }) => {
    // Nothing listens there: the test stops at the consent page.
    await page.goto(
      authorizeUrl(baseURL ?? "", CLIENT_ID, "http://127.0.0.1/callback"),
    );
    await expect(page).toHaveURL(/\/sign-in\?/);
    await page.getByRole("button", { name: BUTTON, exact: true }).click();
    await keycloakLogin(page, "dora");
    await expect(page).toHaveURL(/\/consent\?/);
    await consentShown(page);
  });

  test("the sign-in page with a SAML button has no accessibility violations", async ({
    page,
  }) => {
    await page.goto("/sign-in");
    await expect(
      page.getByRole("button", { name: BUTTON, exact: true }),
    ).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
  });
});

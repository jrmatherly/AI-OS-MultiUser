import { expect, test } from "./fixtures";
import {
  deactivateInDirectory,
  keycloakLogin,
  me,
  pushToDirectory,
} from "./flows";

// SCIM is paired with kc-saml in global-setup.ts. Nobody pushes hugo of
// keycloak/aios-realm.json.
const BUTTON = "Sign in with Keycloak SAML";
const NOT_SENT =
  "Your organization's directory has not sent your account to this server yet.";

test.describe("people the directory sends (needs E2E_OIDC_ISSUER)", () => {
  test.skip(
    !process.env.E2E_OIDC_ISSUER,
    "E2E_OIDC_ISSUER is unset: start Keycloak with apps/web/e2e/keycloak/up.sh",
  );

  test("a pushed person is marked as managed by the directory", async ({
    page,
    request,
    signInAs,
    seedInfo,
  }) => {
    await pushToDirectory(request, "gina@saml.example.com");
    await signInAs(page, "admin");
    await page.goto("/members");
    const members = page.getByRole("list", { name: "Members", exact: true });
    const row = (email: string) =>
      members.getByRole("listitem").filter({ hasText: email });
    await expect(row("gina@saml.example.com")).toContainText(
      "Managed by the directory",
    );
    await expect(row(seedInfo.users.admin.email)).toBeVisible();
    await expect(row(seedInfo.users.admin.email)).not.toContainText(
      "Managed by the directory",
    );
  });

  test("an administrator releases a deactivated person's address", async ({
    page,
    request,
    signInAs,
  }) => {
    const email = "gina@saml.example.com";
    await pushToDirectory(request, email);
    await deactivateInDirectory(request, email);
    await signInAs(page, "admin");
    await page.goto("/members");
    // A pushed person with no displayName is named after their userName, so
    // the row is found by name and the address read from its details.
    const row = page
      .getByRole("list", { name: "Removed members" })
      .getByRole("listitem")
      .filter({ hasText: email });
    const address = row.locator(".meta");
    await expect(address).toContainText(email);
    await row.getByRole("button", { name: "Release the address" }).click();
    await page.getByRole("button", { name: "Release the address" }).click();
    await expect(page.getByRole("status")).toHaveText(`Released ${email}.`);
    await expect(address).toContainText("@released.invalid");
    await expect(address).not.toContainText(email);
  });

  test("a person the directory has not sent sees why", async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByRole("button", { name: BUTTON, exact: true }).click();
    await keycloakLogin(page, "hugo");
    await expect(page).toHaveURL(/\/sign-in\?/);
    await expect(page.getByRole("alert")).toContainText(NOT_SENT);
    expect((await me(page)).status).toBe(401);
  });
});

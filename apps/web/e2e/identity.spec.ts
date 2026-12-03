import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { keycloakLogin, me } from "./flows";
import { keycloakSaml } from "./keycloak/descriptor";

// Client http://localhost:8787/saml/kc-ui and user finn of keycloak/aios-realm.json.
const BUTTON = "Sign in with Keycloak UI";

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

async function noViolations(page: Page, what: string) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations, what).toEqual([]);
}

test.describe("the owner's identity page (needs E2E_OIDC_ISSUER)", () => {
  test.skip(
    !process.env.E2E_OIDC_ISSUER,
    "E2E_OIDC_ISSUER is unset: start Keycloak with apps/web/e2e/keycloak/up.sh",
  );
  // The second test removes what the first adds.
  test.describe.configure({ mode: "serial" });

  test("an owner adds Keycloak as a SAML provider and a person signs in through it", async ({
    page,
    browser,
    signInAs,
    baseURL,
    extraHTTPHeaders,
  }) => {
    const idp = await keycloakSaml(process.env.E2E_OIDC_ISSUER ?? "");
    await signInAs(page, "owner");
    await nav(page).getByRole("link", { name: "Identity" }).click();
    await page.getByRole("button", { name: "Add a SAML provider" }).click();
    await page.getByLabel("ID", { exact: true }).fill("kc-ui");
    await page.getByLabel("Name on the sign-in button").fill("Keycloak UI");
    await page.getByLabel("Domains", { exact: true }).fill("ui.example.com");
    await page.getByLabel("Who may join").selectOption("auto");
    await page.getByLabel("Provider's entity ID").fill(idp.entityId);
    await page.getByLabel("Provider's sign-in URL").fill(idp.ssoUrl);
    await page.getByLabel("Provider's certificate").fill(idp.certificate);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Save" }).click();

    await expect(
      page.getByRole("heading", { name: "Saved Keycloak UI" }),
    ).toBeVisible();
    await expect(page.locator("main code")).toHaveText([
      "http://localhost:8787/saml/kc-ui",
      "http://localhost:8787/api/auth/sso/saml2/sp/acs/kc-ui",
      "http://localhost:8787/api/auth/sso/saml2/sp/metadata?providerId=kc-ui",
    ]);
    await noViolations(page, "saved");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(
      page.getByRole("button", { name: "Change Keycloak UI" }),
    ).toBeVisible();
    await noViolations(page, "list with a stored provider");

    const finn = await (
      await browser.newContext({ baseURL, extraHTTPHeaders })
    ).newPage();
    await finn.goto("/sign-in");
    await finn.getByRole("button", { name: BUTTON, exact: true }).click();
    await keycloakLogin(finn, "finn");
    await expect(nav(finn).getByText("Organization")).toBeVisible();
    const { body } = await me(finn);
    expect(body?.user.email).toBe("finn@ui.example.com");
    expect(body?.orgRole).toBe("member");
    await finn.context().close();
  });

  test("while finn is linked its sign-in URL cannot change, and its certificate can", async ({
    page,
    signInAs,
  }) => {
    const idp = await keycloakSaml(process.env.E2E_OIDC_ISSUER ?? "");
    await signInAs(page, "owner");
    await page.goto("/identity");
    await page.getByRole("button", { name: "Change Keycloak UI" }).click();
    await expect(page.getByLabel("Provider's sign-in URL")).toHaveValue(
      idp.ssoUrl,
    );
    await page.getByLabel("Provider's certificate").fill(idp.certificate);
    await page.getByLabel("Email attribute").fill("email");
    await page.getByLabel("Name attribute").fill("displayName");
    await page.getByRole("checkbox").check();
    await page
      .getByLabel("Provider's sign-in URL")
      .fill(`${idp.ssoUrl}?moved=1`);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "People sign in through this provider, so its entity ID and sign-in URL cannot change.",
    );

    await page.getByLabel("Provider's sign-in URL").fill(idp.ssoUrl);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(
      page.getByRole("heading", { name: "Saved Keycloak UI" }),
    ).toBeVisible();
  });

  test("the owner removes it and the button is gone", async ({
    page,
    signInAs,
  }) => {
    await signInAs(page, "owner");
    await page.goto("/identity");
    await page.getByRole("button", { name: "Remove Keycloak UI" }).click();
    await expect(page.getByRole("main")).toContainText(
      "Everyone who signed in through this provider is signed out",
    );
    await noViolations(page, "remove");
    await page.getByRole("button", { name: "Remove Keycloak UI" }).click();
    await expect(page.getByRole("status")).toHaveText("Removed Keycloak UI.");
    await expect(
      page
        .getByRole("list", { name: "Identity providers" })
        .getByText("Keycloak UI"),
    ).toHaveCount(0);

    await page.goto("/sign-in");
    await expect(
      page.getByRole("button", { name: "Sign in with Keycloak SAML" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: BUTTON })).toHaveCount(0);
  });

  test("an administrator has no Identity link and gets the not-found page", async ({
    page,
    signInAs,
  }) => {
    await signInAs(page, "admin");
    await expect(
      nav(page).getByRole("link", { name: "Members" }),
    ).toBeVisible();
    await expect(nav(page).getByRole("link", { name: "Identity" })).toHaveCount(
      0,
    );
    await page.goto("/identity");
    await expect(
      page.getByRole("heading", { name: "Not found" }),
    ).toBeVisible();
  });

  test("the identity page has no accessibility violations", async ({
    page,
    signInAs,
  }) => {
    await signInAs(page, "owner");
    await page.goto("/identity");
    await expect(
      page.getByRole("list", { name: "Identity providers" }),
    ).toBeVisible();
    await noViolations(page, "list");
    await page.getByRole("button", { name: "Add a SAML provider" }).click();
    await expect(
      page.getByRole("heading", { name: "Add a SAML provider" }),
    ).toBeVisible();
    await noViolations(page, "add");
  });
});

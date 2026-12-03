import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { keycloakLogin, me } from "./flows";
import { keycloakSaml } from "./keycloak/descriptor";

// Client http://localhost:8787/saml/kc-ui and user finn of keycloak/aios-realm.json.
const BUTTON = "Sign in with Keycloak UI";
const RENAMED = "Keycloak UI renamed";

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
  // The first test adds kc-ui, the second renames it and the third removes it.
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
    await expect(
      page.getByRole("list", { name: "Identity providers" }),
    ).toContainText("our entity ID http://localhost:8787/saml/kc-ui");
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

  test("while finn is linked its sign-in URL cannot change, and a change of label alone keeps his sign-in working", async ({
    page,
    browser,
    signInAs,
    baseURL,
    extraHTTPHeaders,
  }) => {
    const idp = await keycloakSaml(process.env.E2E_OIDC_ISSUER ?? "");
    await signInAs(page, "owner");
    await page.goto("/identity");
    await page.getByRole("button", { name: "Change Keycloak UI" }).click();
    // The form starts from the provider's own values.
    await expect(page.getByLabel("Provider's sign-in URL")).toHaveValue(
      idp.ssoUrl,
    );
    await expect(page.getByLabel("Provider's certificate")).toHaveValue(
      idp.certificate,
    );
    await expect(page.getByLabel("Email attribute")).toHaveValue("email");
    await expect(page.getByLabel("Name attribute")).toHaveValue("displayName");
    await page.getByRole("checkbox").check();
    await page
      .getByLabel("Provider's sign-in URL")
      .fill(`${idp.ssoUrl}?moved=1`);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "People sign in through this provider, so its entity ID and sign-in URL cannot change.",
    );

    await page.getByLabel("Provider's sign-in URL").fill(idp.ssoUrl);
    await page.getByLabel("Name on the sign-in button").fill(RENAMED);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(
      page.getByRole("heading", { name: `Saved ${RENAMED}` }),
    ).toBeVisible();

    // A fresh browser, so Keycloak asks for the password again.
    const finn = await (
      await browser.newContext({ baseURL, extraHTTPHeaders })
    ).newPage();
    await finn.goto("/sign-in");
    await finn
      .getByRole("button", { name: `Sign in with ${RENAMED}`, exact: true })
      .click();
    await keycloakLogin(finn, "finn");
    await expect(nav(finn).getByText("Organization")).toBeVisible();
    expect((await me(finn)).body?.user.email).toBe("finn@ui.example.com");
    await finn.context().close();
  });

  test("the owner removes it and the button is gone", async ({
    page,
    signInAs,
  }) => {
    await signInAs(page, "owner");
    await page.goto("/identity");

    // A removal that fails part way: the server answers 500 and from then on
    // lists the provider as invalid.
    let failed = false;
    await page.route("**/api/admin/providers/kc-ui", (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      failed = true;
      return route.fulfill({
        status: 500,
        json: { error: { code: "INTERNAL", message: "Internal error" } },
      });
    });
    await page.route("**/api/admin/providers", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as {
        providers: Record<string, unknown>[];
      };
      if (failed) {
        body.providers = body.providers.map((p) =>
          p.id === "kc-ui"
            ? {
                id: p.id,
                label: p.label,
                kind: p.kind,
                source: p.source,
                domains: p.domains,
                join: "invite",
                defaultRole: "member",
                invalid: true,
              }
            : p,
        );
      }
      await route.fulfill({ response, json: body });
    });
    await page.getByRole("button", { name: `Remove ${RENAMED}` }).click();
    await page.getByRole("button", { name: `Remove ${RENAMED}` }).click();
    await expect(page.getByRole("alert")).toHaveText("Internal error");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(
      page.getByRole("list", { name: "Identity providers" }),
    ).toContainText("not valid: it admits nobody");
    await expect(
      page.getByRole("button", { name: `Change ${RENAMED}` }),
    ).toHaveCount(0);
    await noViolations(page, "list with an invalid provider");
    await page.unrouteAll();

    await page.goto("/identity");
    await page.getByRole("button", { name: `Remove ${RENAMED}` }).click();
    await expect(page.getByRole("main")).toContainText(
      "Everyone else who signed in through this provider is signed out",
    );
    await noViolations(page, "remove");
    await page.getByRole("button", { name: `Remove ${RENAMED}` }).click();
    await expect(page.getByRole("status")).toHaveText(`Removed ${RENAMED}.`);
    await expect(
      page.getByRole("list", { name: "Identity providers" }).getByText(RENAMED),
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

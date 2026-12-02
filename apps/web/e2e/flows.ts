import { createHash, randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

// The client global-setup.ts seeds through AUTH_OAUTH_CLIENTS. Its redirect is loopback, so any port matches.
export const CLIENT_ID = "e2e-app";
const ALL = [
  "notes:org:read",
  "notes:team:read",
  "notes:write",
  "offline_access",
];
export const VERIFIER = randomBytes(32).toString("base64url");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const HEADING = "Connect an app to your notes";

/** An app's authorize request, as an MCP client sends it. */
export const authorizeUrl = (
  baseURL: string,
  clientId: string,
  redirectUri: string,
  scopes = ALL,
) =>
  `/api/auth/oauth2/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes.join(" "),
    state: "e2e-state",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: `${baseURL}/mcp`,
  })}`;

export const consentShown = (page: Page) =>
  expect(page.getByRole("heading", { name: HEADING })).toBeVisible();

/** What the desktop app opens the browser with. */
export function desktopQuery() {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const query = new URLSearchParams({
    client_id: "electron",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    state,
  }).toString();
  return { state, query };
}

/** Keycloak's login form, for a user of keycloak/aios-realm.json. */
export async function keycloakLogin(page: Page, user: string) {
  await page.locator("#username").fill(user);
  await page.locator("#password").fill(`${user}-test-pass`);
  await page.locator("#kc-login").click();
}

export async function me(page: Page) {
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

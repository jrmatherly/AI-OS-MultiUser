import { createHash, randomBytes } from "node:crypto";
import { MCP_RESOURCE } from "../connector/resource.js";
import type { Kit, TestUser } from "./kit.js";

export type TestClient = { clientId: string; redirectUri: string };

/** One PKCE verifier for every request: tests check the server, not the client's randomness. */
const VERIFIER = randomBytes(32).toString("base64url");
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

/** A public client whose metadata document the kit serves. */
export function testClient(
  kit: Kit,
  opts: { clientId?: string; redirectUris?: string[]; name?: string } = {},
): TestClient {
  const clientId = opts.clientId ?? "https://client.test/metadata.json";
  const redirectUris = opts.redirectUris ?? ["http://127.0.0.1/callback"];
  kit.clientDocs.set(clientId, {
    client_id: clientId,
    client_name: opts.name ?? "Test client",
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  return { clientId, redirectUri: redirectUris[0] ?? "" };
}

/** GET /oauth2/authorize through the app, with PKCE and this resource unless `resource: null`. */
export function authorize(
  kit: Kit,
  client: TestClient,
  user: Pick<TestUser, "headers"> | null,
  scopes: string[],
  opts: { redirectUri?: string; prompt?: string; resource?: null } = {},
): Promise<Response> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: opts.redirectUri ?? client.redirectUri,
    scope: scopes.join(" "),
    state: "test-state",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    ...(opts.resource !== null && { resource: MCP_RESOURCE(kit.deps.config) }),
    ...(opts.prompt !== undefined && { prompt: opts.prompt }),
  });
  return kit.request(user, "GET", `/api/auth/oauth2/authorize?${query}`);
}

/** POST /oauth2/token as a client would: a form, with no cookie and no Origin. */
export async function tokenRequest(
  kit: Kit,
  form: Record<string, string>,
  headers: Record<string, string> = {},
): Promise<Response> {
  return kit.app.request(`${kit.deps.config.publicUrl}/api/auth/oauth2/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams(form).toString(),
  });
}

/** The `code` a redirect carries, or null. */
export const codeOf = (location: string | null | undefined): string | null =>
  location ? new URL(location, "http://x").searchParams.get("code") : null;

/** POST /oauth2/token with an authorization code and the verifier `authorize` used. */
export function exchange(
  kit: Kit,
  client: TestClient,
  code: string,
  opts: { resource?: null } = {},
): Promise<Response> {
  return tokenRequest(kit, {
    grant_type: "authorization_code",
    code,
    code_verifier: VERIFIER,
    redirect_uri: client.redirectUri,
    client_id: client.clientId,
    ...(opts.resource !== null && { resource: MCP_RESOURCE(kit.deps.config) }),
  });
}

/** Authorizes, consents as `user` to `grant ?? scopes`, and exchanges the code. */
export async function connect(
  kit: Kit,
  client: TestClient,
  user: TestUser,
  scopes: string[],
  grant?: string[],
  opts: { resource?: null } = {},
): Promise<{ accessToken: string; refreshToken?: string; response: Response }> {
  const authorized = await authorize(kit, client, user, scopes, opts);
  const consentUrl = authorized.headers.get("location");
  if (authorized.status !== 302 || consentUrl === null) {
    throw new Error(`oauth: authorize answered ${authorized.status}`);
  }
  const consented = await kit.request(
    user,
    "POST",
    "/api/auth/oauth2/consent",
    {
      accept: true,
      scope: (grant ?? scopes).join(" "),
      oauth_query: new URL(consentUrl, "http://x").search.slice(1),
    },
  );
  const { url } = (await consented.json()) as { url?: string };
  const code = codeOf(url);
  if (code === null)
    throw new Error(`oauth: consent answered ${consented.status}`);
  const response = await exchange(kit, client, code, opts);
  const body = (await response.clone().json()) as {
    access_token?: string;
    refresh_token?: string;
  };
  return {
    accessToken: body.access_token ?? "",
    refreshToken: body.refresh_token,
    response,
  };
}

export function refresh(
  kit: Kit,
  client: TestClient,
  refreshToken: string,
  opts: { resource?: null } = {},
): Promise<Response> {
  return tokenRequest(kit, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: client.clientId,
    ...(opts.resource !== null && { resource: MCP_RESOURCE(kit.deps.config) }),
  });
}

/** The JWT's payload, unverified: tests read what the server put there. */
export const claimsOf = (jwt: string): Record<string, unknown> =>
  JSON.parse(
    Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as Record<string, unknown>;

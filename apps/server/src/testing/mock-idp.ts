import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import {
  exportJWK,
  exportSPKI,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
  UnsecuredJWT,
} from "jose";
import type { Kit } from "./kit.js";

/** The client the mock provider accepts unless started with another secret. */
export const MOCK_CLIENT = {
  clientId: "aios-test-client",
  clientSecret: "aios-test-client-secret",
};

export type MockUser = {
  sub: string;
  email: string;
  name: string;
  /** Defaults to true; null leaves the claim out. */
  emailVerified?: boolean | null;
};

/** How the mock misbehaves for one sign-in. */
export type Fault = {
  /** Set over the ID token's claims; null removes a claim. */
  idToken?: Record<string, unknown>;
  /**
   * Signs the ID token with a key not in the JWKS ("unknown-kid"), another
   * key under the JWKS key's kid ("wrong-key"), no signature ("none"), or
   * HS256 keyed with the JWKS public key's PEM ("hs256-public-key").
   */
  signer?: "unknown-kid" | "wrong-key" | "none" | "hs256-public-key";
  /** Set over the UserInfo response's claims; null removes a claim. */
  userInfo?: Record<string, unknown>;
  /** Authorize answers with this OAuth error instead of a code. */
  deny?: string;
};

type Grant = {
  user: MockUser;
  fault: Fault;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | null;
};

export type MockIdp = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  close(): Promise<void>;
};

const readBody = async (req: IncomingMessage) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
};

export const s256 = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

const formDecode = (v: string) => new URLSearchParams(`v=${v}`).get("v");

/**
 * The client id and secret of a Basic header, decoded as RFC 6749 section
 * 2.3.1 says: base64, split at the first colon, then form-urlencoded.
 */
function basicCredentials(header: string) {
  const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header);
  if (m?.[1] === undefined) return null;
  const pair = Buffer.from(m[1], "base64").toString("latin1");
  const colon = pair.indexOf(":");
  if (colon < 0) return null;
  return {
    clientId: formDecode(pair.slice(0, colon)),
    clientSecret: formDecode(pair.slice(colon + 1)),
  };
}

const defined = (claims: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(claims).filter(([, v]) => v !== null));

/** The `mock_user` authorize parameter: who signs in, and how the mock misbehaves. */
export const mockUserParam = (user: MockUser, fault: Fault = {}) =>
  Buffer.from(JSON.stringify({ user, fault })).toString("base64url");

/**
 * An OpenID Connect provider for tests: discovery, JWKS, authorize, token and
 * optionally UserInfo, with PKCE (S256 only), single-use codes and the nonce
 * echoed when the client sends one. The authorize step signs in whoever
 * `mock_user` names, misbehaving as its fault says.
 */
export async function startMockIdp(opts: {
  port: number;
  /** Appended to the origin, as Keycloak's `/realms/<name>` is. */
  path?: string;
  clientSecret?: string;
  userInfo?: boolean;
}): Promise<MockIdp> {
  const client = {
    clientId: MOCK_CLIENT.clientId,
    clientSecret: opts.clientSecret ?? MOCK_CLIENT.clientSecret,
  };
  const path = opts.path ?? "";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const hsKey = new TextEncoder().encode(await exportSPKI(publicKey));
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const grants = new Map<string, Grant>();
  const accessTokens = new Map<string, Grant>();
  let issuer = "";

  const signIdToken = (claims: JWTPayload, signer: Fault["signer"]) => {
    switch (signer) {
      case "none":
        return new UnsecuredJWT(claims).encode();
      case "hs256-public-key":
        return new SignJWT(claims)
          .setProtectedHeader({ alg: "HS256", kid: "k1" })
          .sign(hsKey);
      case "unknown-kid":
      case "wrong-key":
        return new SignJWT(claims)
          .setProtectedHeader({
            alg: "RS256",
            kid: signer === "wrong-key" ? "k1" : "k2",
          })
          .sign(other.privateKey);
      case undefined:
        return new SignJWT(claims)
          .setProtectedHeader({ alg: "RS256", kid: "k1" })
          .sign(privateKey);
    }
  };

  const userClaims = (user: MockUser) => ({
    sub: user.sub,
    email: user.email,
    ...(user.emailVerified !== null && {
      email_verified: user.emailVerified ?? true,
    }),
    name: user.name,
  });

  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", issuer);
    const route = url.pathname.startsWith(path)
      ? url.pathname.slice(path.length)
      : "";
    try {
      switch (route) {
        case "/.well-known/openid-configuration":
          return json(200, {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            ...(opts.userInfo && { userinfo_endpoint: `${issuer}/userinfo` }),
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["client_secret_basic"],
          });
        case "/jwks":
          return json(200, { keys: [jwk] });
        case "/authorize": {
          const q = url.searchParams;
          const mockUser = q.get("mock_user");
          const challenge = q.get("code_challenge");
          const redirectUri = q.get("redirect_uri");
          if (
            q.get("client_id") !== client.clientId ||
            q.get("response_type") !== "code" ||
            q.get("code_challenge_method") !== "S256" ||
            challenge === null ||
            redirectUri === null ||
            mockUser === null
          ) {
            return json(400, { error: "invalid_request" });
          }
          const { user, fault } = JSON.parse(
            Buffer.from(mockUser, "base64url").toString(),
          ) as { user: MockUser; fault: Fault };
          const back = new URL(redirectUri);
          if (fault.deny !== undefined) {
            back.searchParams.set("error", fault.deny);
          } else {
            const code = randomBytes(16).toString("base64url");
            grants.set(code, {
              user,
              fault,
              redirectUri,
              codeChallenge: challenge,
              nonce: q.get("nonce"),
            });
            back.searchParams.set("code", code);
          }
          back.searchParams.set("state", q.get("state") ?? "");
          res.writeHead(302, { location: back.toString() });
          return res.end();
        }
        case "/token": {
          const form = await readBody(req);
          const basic = basicCredentials(req.headers.authorization ?? "");
          if (
            basic?.clientId !== client.clientId ||
            basic.clientSecret !== client.clientSecret
          ) {
            return json(401, { error: "invalid_client" });
          }
          const code = form.get("code") ?? "";
          const grant = grants.get(code);
          grants.delete(code);
          if (
            grant === undefined ||
            form.get("grant_type") !== "authorization_code" ||
            form.get("redirect_uri") !== grant.redirectUri ||
            s256(form.get("code_verifier") ?? "") !== grant.codeChallenge
          ) {
            return json(400, { error: "invalid_grant" });
          }
          const now = Math.floor(Date.now() / 1000);
          const idToken = await signIdToken(
            defined({
              iss: issuer,
              aud: client.clientId,
              iat: now,
              exp: now + 300,
              ...userClaims(grant.user),
              ...(grant.nonce !== null && { nonce: grant.nonce }),
              ...grant.fault.idToken,
            }),
            grant.fault.signer,
          );
          const accessToken = `access-${randomBytes(16).toString("base64url")}`;
          accessTokens.set(accessToken, grant);
          return json(200, {
            access_token: accessToken,
            refresh_token: `refresh-${randomBytes(16).toString("base64url")}`,
            id_token: idToken,
            token_type: "Bearer",
            expires_in: 300,
          });
        }
        case "/userinfo": {
          if (!opts.userInfo) break;
          const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
          const grant = accessTokens.get(bearer?.[1] ?? "");
          if (grant === undefined) return json(401, { error: "invalid_token" });
          return json(
            200,
            defined({ ...userClaims(grant.user), ...grant.fault.userInfo }),
          );
        }
      }
      return json(404, { error: "not_found" });
    } catch {
      return json(500, { error: "server_error" });
    }
  });

  await new Promise<void>((resolve) =>
    server.listen(opts.port, "127.0.0.1", resolve),
  );
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
  return {
    issuer,
    ...client,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      ),
  };
}

const cookiesOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/**
 * Starts signing `user` in through `providerId` and lets the mock provider
 * authorize. `url` is where sign-in sent the browser; each `callback()` call
 * delivers the provider's redirect to Better Auth and returns its response,
 * a 302 to the app, or to the sign-in page with `?error=`.
 */
export async function authorizeSso(
  kit: Pick<Kit, "deps">,
  providerId: string,
  user: MockUser,
  fault?: Fault,
  callbackURL = `${kit.deps.config.publicUrl}/`,
  /** An app's signed authorize query, as the sign-in page sends it. */
  oauthQuery?: string,
): Promise<{ url: URL; callback(): Promise<Response> }> {
  const { auth, config } = kit.deps;
  // Its own address, so sign-in's rate limit does not carry across tests.
  const ip = `10.${[0, 0, 0].map(() => randomBytes(1)[0]).join(".")}`;
  const start = await auth.handler(
    new Request(`${config.publicUrl}/api/auth/sign-in/sso`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: config.publicUrl,
        [config.clientIpHeader]: ip,
      },
      body: JSON.stringify({
        providerId,
        callbackURL,
        // As the sign-in page sends it.
        errorCallbackURL: `${config.publicUrl}/sign-in`,
        additionalParams: { mock_user: mockUserParam(user, fault) },
        ...(oauthQuery !== undefined && { oauth_query: oauthQuery }),
      }),
    }),
  );
  if (start.status !== 200) {
    throw new Error(`sso: sign-in returned ${start.status}`);
  }
  const url = new URL(((await start.json()) as { url: string }).url);
  const authorized = await fetch(url, { redirect: "manual" });
  const callback = authorized.headers.get("location");
  if (authorized.status !== 302 || callback === null) {
    throw new Error(`sso: authorize returned ${authorized.status}`);
  }
  return {
    url,
    callback: () =>
      auth.handler(
        new Request(callback, {
          // The browser follows the provider's redirect as a navigation.
          headers: {
            cookie: cookiesOf(start),
            [config.clientIpHeader]: ip,
            "sec-fetch-mode": "navigate",
            accept: "text/html",
          },
        }),
      ),
  };
}

/** Signs `user` in through `providerId` and returns Better Auth's callback response. */
export async function runSsoLogin(
  kit: Pick<Kit, "deps">,
  providerId: string,
  user: MockUser,
  fault?: Fault,
): Promise<Response> {
  return (await authorizeSso(kit, providerId, user, fault)).callback();
}

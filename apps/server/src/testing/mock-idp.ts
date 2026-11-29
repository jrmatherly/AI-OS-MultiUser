import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { Kit } from "./kit.js";

/** The only client the mock provider accepts. */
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

type Grant = {
  user: MockUser;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | null;
};

const readBody = async (req: IncomingMessage) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return new URLSearchParams(body);
};

const s256 = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

/**
 * An OpenID Connect provider for tests: discovery, JWKS, authorize and token,
 * with PKCE (S256 only) and the nonce echoed when the client sends one. The
 * authorize step signs in whoever `runSsoLogin` names in `mock_user`.
 */
export async function startMockIdp(opts: {
  port: number;
}): Promise<{ issuer: string; close(): Promise<void> }> {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const grants = new Map<string, Grant>();
  let issuer = "";

  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", issuer);
    try {
      switch (url.pathname) {
        case "/.well-known/openid-configuration":
          return json(200, {
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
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
          const user = q.get("mock_user");
          const challenge = q.get("code_challenge");
          const redirectUri = q.get("redirect_uri");
          if (
            q.get("client_id") !== MOCK_CLIENT.clientId ||
            q.get("response_type") !== "code" ||
            q.get("code_challenge_method") !== "S256" ||
            challenge === null ||
            redirectUri === null ||
            user === null
          ) {
            return json(400, { error: "invalid_request" });
          }
          const code = randomBytes(16).toString("base64url");
          grants.set(code, {
            user: JSON.parse(Buffer.from(user, "base64url").toString()),
            redirectUri,
            codeChallenge: challenge,
            nonce: q.get("nonce"),
          });
          const back = new URL(redirectUri);
          back.searchParams.set("code", code);
          back.searchParams.set("state", q.get("state") ?? "");
          res.writeHead(302, { location: back.toString() });
          return res.end();
        }
        case "/token": {
          const form = await readBody(req);
          const basic = req.headers.authorization ?? "";
          const expected = `Basic ${Buffer.from(
            `${encodeURIComponent(MOCK_CLIENT.clientId)}:${encodeURIComponent(MOCK_CLIENT.clientSecret)}`,
          ).toString("base64")}`;
          if (basic !== expected) return json(401, { error: "invalid_client" });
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
          const { user } = grant;
          const idToken = await new SignJWT({
            email: user.email,
            ...(user.emailVerified !== null && {
              email_verified: user.emailVerified ?? true,
            }),
            name: user.name,
            ...(grant.nonce !== null && { nonce: grant.nonce }),
          })
            .setProtectedHeader({ alg: "RS256", kid: "k1" })
            .setIssuer(issuer)
            .setSubject(user.sub)
            .setAudience(MOCK_CLIENT.clientId)
            .setIssuedAt()
            .setExpirationTime("5m")
            .sign(privateKey);
          return json(200, {
            access_token: `access-${randomBytes(16).toString("base64url")}`,
            refresh_token: `refresh-${randomBytes(16).toString("base64url")}`,
            id_token: idToken,
            token_type: "Bearer",
            expires_in: 300,
          });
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
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    issuer,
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
 * Signs `user` in through `providerId`: starts the sign-in, lets the mock
 * provider authorize, and returns Better Auth's callback response, a 302 to
 * the app or to `?error=`.
 */
export async function runSsoLogin(
  kit: Pick<Kit, "deps">,
  providerId: string,
  user: MockUser,
): Promise<Response> {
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
        callbackURL: `${config.publicUrl}/`,
        additionalParams: {
          mock_user: Buffer.from(JSON.stringify(user)).toString("base64url"),
        },
      }),
    }),
  );
  if (start.status !== 200) {
    throw new Error(`sso: sign-in returned ${start.status}`);
  }
  const { url } = (await start.json()) as { url: string };
  const authorized = await fetch(url, { redirect: "manual" });
  const callback = authorized.headers.get("location");
  if (authorized.status !== 302 || callback === null) {
    throw new Error(`sso: authorize returned ${authorized.status}`);
  }
  return auth.handler(
    new Request(callback, {
      headers: { cookie: cookiesOf(start), [config.clientIpHeader]: ip },
    }),
  );
}

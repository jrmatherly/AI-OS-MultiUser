import { expect, it } from "vitest";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  type TestUser,
} from "../testing/kit.js";
import {
  authorize,
  claimsOf,
  codeOf,
  connect,
  exchange,
  refresh,
  testClient,
  tokenRequest,
} from "../testing/oauth.js";
import { MCP_RESOURCE, RESERVED_SCOPE } from "./resource.js";

const READ = ["notes:org:read", "offline_access"];

const adapterOf = async (kit: Kit) => (await kit.auth.$context).adapter;

const refreshRows = async (kit: Kit, userId: string) =>
  (
    await (
      await adapterOf(kit)
    ).findMany<{ id: string }>({
      model: "oauthRefreshToken",
      where: [{ field: "userId", value: userId }],
    })
  ).map((r) => r.id);

const clientRows = async (kit: Kit, clientId: string) =>
  (await adapterOf(kit)).count({
    model: "oauthClient",
    where: [{ field: "clientId", value: clientId }],
  });

const locationOf = (r: Response) => r.headers.get("location") ?? "";

forEachServerEngine("the authorization server", (kit) => {
  it("a member connects and gets a token for this resource", async () => {
    const { users, deps } = kit();
    const client = testClient(kit());
    const { response, accessToken } = await connect(
      kit(),
      client,
      users.alice,
      READ,
    );
    expect(response.status).toBe(200);
    const claims = claimsOf(accessToken);
    expect(claims.aud).toBe(MCP_RESOURCE(deps.config));
    expect(claims.sub).toBe(users.alice.id);
    expect(claims.client_id).toBe("https://client.test/metadata.json");
    expect(claims.scope).toBe("notes:org:read offline_access");
    expect(Number(claims.exp) - Number(claims.iat)).toBe(300);
  });

  it("the reserved scope is refused", async () => {
    const client = testClient(kit());
    const r = await authorize(kit(), client, kit().users.alice, [
      RESERVED_SCOPE,
    ]);
    const location = new URL(locationOf(r), "http://x");
    expect(location.searchParams.get("error")).toBe("invalid_scope");
    expect(codeOf(locationOf(r))).toBeNull();
  });

  it("a granted subset is what the token carries", async () => {
    const client = testClient(kit());
    const { accessToken } = await connect(
      kit(),
      client,
      kit().users.alice,
      ["notes:org:read", "notes:team:read", "notes:write"],
      ["notes:org:read"],
    );
    expect(claimsOf(accessToken).scope).toBe("notes:org:read");
  });

  it("a second authorization asks again", async () => {
    const client = testClient(kit());
    const { users } = kit();
    await connect(kit(), client, users.alice, READ);
    const r = await authorize(kit(), client, users.alice, READ);
    expect(r.status).toBe(302);
    expect(new URL(locationOf(r), "http://x").pathname).toBe("/consent");
    expect(codeOf(locationOf(r))).toBeNull();
  });

  // The code is issued inside the consent request, so a code that is never
  // exchanged (a dead listener, a closed tab) must not leave the consent behind.
  const consentWithoutExchange = async (user: TestUser) => {
    const client = testClient(kit());
    const authorized = await authorize(kit(), client, user, READ);
    const consented = await kit().request(
      user,
      "POST",
      "/api/auth/oauth2/consent",
      {
        accept: true,
        oauth_query: new URL(locationOf(authorized), "http://x").search.slice(
          1,
        ),
      },
    );
    const { url } = (await consented.json()) as { url?: string };
    expect(codeOf(url)).not.toBeNull();
    return client;
  };

  const consentRows = async (userId: string) =>
    (await adapterOf(kit())).count({
      model: "oauthConsent",
      where: [{ field: "userId", value: userId }],
    });

  it("a consent whose code is never exchanged does not carry over", async () => {
    const { alice } = kit().users;
    const client = await consentWithoutExchange(alice);
    expect(await consentRows(alice.id)).toBe(0);
    const r = await authorize(kit(), client, alice, READ);
    expect(r.status).toBe(302);
    expect(new URL(locationOf(r), "http://x").pathname).toBe("/consent");
    expect(codeOf(locationOf(r))).toBeNull();
  });

  it("a consent whose code is never exchanged does not carry over to prompt=none", async () => {
    const { alice } = kit().users;
    const client = await consentWithoutExchange(alice);
    const r = await authorize(kit(), client, alice, READ, { prompt: "none" });
    const location = new URL(locationOf(r), "http://x");
    expect(location.searchParams.get("error")).toBe("consent_required");
    expect(codeOf(locationOf(r))).toBeNull();
  });

  it("prompt=none never yields a code", async () => {
    const client = testClient(kit());
    const { users } = kit();
    await connect(kit(), client, users.alice, READ);
    const r = await authorize(kit(), client, users.alice, READ, {
      prompt: "none",
    });
    const location = new URL(locationOf(r), "http://x");
    expect(location.searchParams.get("error")).toBe("consent_required");
    expect(codeOf(locationOf(r))).toBeNull();
  });

  it("a client on an unlisted host is refused and leaves no row", async () => {
    const clientId = "https://other.example.com/c.json";
    const client = testClient(kit(), { clientId });
    const r = await authorize(kit(), client, kit().users.alice, READ);
    expect(locationOf(r).startsWith(client.redirectUri)).toBe(false);
    expect(codeOf(locationOf(r))).toBeNull();
    expect(await clientRows(kit(), clientId)).toBe(0);
    expect(r.status).toBe(302);
    expect(locationOf(r)).toBe(
      `${kit().deps.config.publicUrl}/sign-in?${new URLSearchParams({ error: "CLIENT_HOST_NOT_LISTED", client_id: clientId })}`,
    );
  });

  it("a redirect not registered for the client is sent to sign-in with invalid_redirect", async () => {
    const r = await authorize(
      kit(),
      testClient(kit()),
      kit().users.alice,
      READ,
      {
        redirectUri: "https://elsewhere.example.com/callback",
      },
    );
    expect(r.status).toBe(302);
    expect(locationOf(r)).toBe(
      `${kit().deps.config.publicUrl}/sign-in?error=invalid_redirect`,
    );
  });

  it("an unknown client id that is not a URL is sent to sign-in with invalid_client", async () => {
    const r = await authorize(
      kit(),
      { clientId: "no-such-app", redirectUri: "http://127.0.0.1/callback" },
      kit().users.alice,
      READ,
    );
    expect(r.status).toBe(302);
    expect(locationOf(r)).toBe(
      `${kit().deps.config.publicUrl}/sign-in?error=invalid_client`,
    );
  });

  it("a client whose document cannot be read is sent to sign-in with the reason", async () => {
    const clientId = "https://client.test/missing.json";
    const r = await authorize(
      kit(),
      { clientId, redirectUri: "http://127.0.0.1/callback" },
      kit().users.alice,
      READ,
    );
    expect(r.status).toBe(302);
    expect(locationOf(r)).toBe(
      `${kit().deps.config.publicUrl}/sign-in?${new URLSearchParams({ error: "CLIENT_UNREADABLE", client_id: clientId })}`,
    );
  });

  it("a used refresh token is refused and ends the family", async () => {
    const client = testClient(kit());
    const { refreshToken } = await connect(
      kit(),
      client,
      kit().users.alice,
      READ,
    );
    const first = await refresh(kit(), client, refreshToken ?? "");
    expect(first.status).toBe(200);
    const next = ((await first.json()) as { refresh_token: string })
      .refresh_token;

    const reused = await refresh(kit(), client, refreshToken ?? "");
    expect(reused.status).toBe(400);
    expect(((await reused.json()) as { error: string }).error).toBe(
      "invalid_grant",
    );
    expect((await refresh(kit(), client, next)).status).not.toBe(200);
  });

  const loseStanding: [string, (kit: Kit, user: TestUser) => Promise<void>][] =
    [
      [
        "no member row",
        async (kit, user) => {
          await (await adapterOf(kit)).delete({
            model: "member",
            where: [{ field: "userId", value: user.id }],
          });
        },
      ],
      [
        "banned",
        async (kit, user) => {
          await (await adapterOf(kit)).update({
            model: "user",
            where: [{ field: "id", value: user.id }],
            update: { banned: true },
          });
        },
      ],
      [
        "mustChangePassword",
        async (kit, user) => {
          await (await adapterOf(kit)).update({
            model: "user",
            where: [{ field: "id", value: user.id }],
            update: { mustChangePassword: true },
          });
        },
      ],
    ];

  for (const [name, lose] of loseStanding) {
    it(`a refresh for a user who lost their standing is refused: ${name}`, async () => {
      const client = testClient(kit());
      const user = await newMember(kit(), "member");
      const { refreshToken } = await connect(kit(), client, user, READ);
      const before = await refreshRows(kit(), user.id);
      await lose(kit(), user);

      const r = await refresh(kit(), client, refreshToken ?? "");
      expect(r.status).not.toBe(200);
      expect(await refreshRows(kit(), user.id)).toEqual(before);
    });
  }

  // Without a resource the provider issues an opaque access token and never
  // asks for access-token claims, so the guard must not live there.
  it("a refresh with no resource, for a user who lost their standing, is refused", async () => {
    const client = testClient(kit());
    const user = await newMember(kit(), "member");
    const { response, refreshToken } = await connect(
      kit(),
      client,
      user,
      READ,
      undefined,
      { resource: null },
    );
    expect(response.status).toBe(200);
    const before = await refreshRows(kit(), user.id);
    await (await adapterOf(kit())).delete({
      model: "member",
      where: [{ field: "userId", value: user.id }],
    });

    const r = await refresh(kit(), client, refreshToken ?? "", {
      resource: null,
    });
    expect(r.status).not.toBe(200);
    expect(await refreshRows(kit(), user.id)).toEqual(before);
  });

  it("a held user who signs in with oauth_query gets no token", async () => {
    const client = testClient(kit());
    const user = await newMember(kit(), "member");
    // Connected once, so a kept consent would let the sign-in hand out a code.
    await connect(kit(), client, user, READ);
    const before = await refreshRows(kit(), user.id);
    await (await adapterOf(kit())).update({
      model: "user",
      where: [{ field: "id", value: user.id }],
      update: { mustChangePassword: true },
    });
    const login = await authorize(kit(), client, null, READ);
    const oauthQuery = new URL(locationOf(login), "http://x").search.slice(1);

    const signedIn = await kit().request(
      null,
      "POST",
      "/api/auth/sign-in/email",
      {
        email: user.email,
        password: user.password,
        oauth_query: oauthQuery,
      },
    );
    const { url } = (await signedIn.clone().json()) as { url?: string };

    // The consent page would post next, with the session just made.
    const cookie = signedIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const consented = await kit().request(
      { headers: new Headers({ cookie }) },
      "POST",
      "/api/auth/oauth2/consent",
      { accept: true, oauth_query: oauthQuery },
    );
    const body = (await consented.json()) as { url?: string };

    for (const code of [codeOf(url), codeOf(body.url)]) {
      if (code !== null) {
        expect((await exchange(kit(), client, code)).status).not.toBe(200);
      }
    }
    expect(await refreshRows(kit(), user.id)).toEqual(before);
  });

  it("a non-member cannot consent", async () => {
    const client = testClient(kit());
    const { mallory } = kit().users;
    const authorized = await authorize(kit(), client, mallory, READ);
    const consented = await kit().request(
      mallory,
      "POST",
      "/api/auth/oauth2/consent",
      {
        accept: true,
        oauth_query: new URL(locationOf(authorized), "http://x").search.slice(
          1,
        ),
      },
    );
    expect(consented.status).toBe(403);
    const body = (await consented.json()) as { code?: string; url?: string };
    expect(body.code).toBe("NOT_A_MEMBER");
    expect(codeOf(body.url)).toBeNull();
  });

  it("registration is closed", async () => {
    const count = () =>
      adapterOf(kit()).then((a) => a.count({ model: "oauthClient" }));
    const before = await count();
    const r = await kit().request(
      kit().users.alice,
      "POST",
      "/api/auth/oauth2/register",
      {
        redirect_uris: ["http://127.0.0.1/callback"],
        client_name: "Registered",
        token_endpoint_auth_method: "none",
      },
    );
    expect(r.status).toBeGreaterThanOrEqual(300);
    expect(await count()).toBe(before);
  });

  it("a member cannot create a client", async () => {
    const r = await kit().request(
      kit().users.alice,
      "POST",
      "/api/auth/oauth2/create-client",
      { redirect_uris: ["http://127.0.0.1/callback"], client_name: "Mine" },
    );
    expect(r.status).toBe(404);
  });

  it("no session can create a client or a resource, even past the closed paths", async () => {
    const { auth, users } = kit();
    await expect(
      auth.api.createOAuthClient({
        headers: users.owner.headers,
        body: {
          redirect_uris: ["https://app.example.com/callback"],
          client_name: "Mine",
        },
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
    await expect(
      auth.api.adminCreateOAuthResource({
        headers: users.owner.headers,
        body: { identifier: "https://resource.example.com/" },
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("the protected resource document names this server", async () => {
    const { app, deps } = kit();
    const r = await app.request(
      `${deps.config.publicUrl}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, unknown>;
    expect(body.resource).toBe(MCP_RESOURCE(deps.config));
    expect(body.authorization_servers).toEqual([
      `${deps.config.publicUrl}/api/auth`,
    ]);
  });

  it("discovery offers only the code and refresh grants", async () => {
    const { app, deps } = kit();
    const r = await app.request(
      `${deps.config.publicUrl}/.well-known/oauth-authorization-server/api/auth`,
    );
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, unknown>;
    expect(body.grant_types_supported).toEqual([
      "authorization_code",
      "refresh_token",
    ]);
  });

  it("no wrong redirect gets a code", async () => {
    const client = testClient(kit());
    const wrong = "https://elsewhere.example.com/callback";
    const r = await authorize(kit(), client, kit().users.alice, READ, {
      redirectUri: wrong,
    });
    expect(locationOf(r).startsWith(wrong)).toBe(false);
    expect(codeOf(locationOf(r))).toBeNull();
  });

  it("a loopback redirect matches on any port", async () => {
    const client = testClient(kit());
    const { alice } = kit().users;
    const accepted = await authorize(kit(), client, alice, READ, {
      redirectUri: "http://127.0.0.1:51234/callback",
    });
    expect(new URL(locationOf(accepted), "http://x").pathname).toBe("/consent");
    const other = "http://localhost:51234/callback";
    const refused = await authorize(kit(), client, alice, READ, {
      redirectUri: other,
    });
    expect(new URL(locationOf(refused), "http://x").pathname).not.toBe(
      "/consent",
    );
    expect(locationOf(refused).startsWith(other)).toBe(false);
  });

  it("one address can refresh more than twenty times a minute", async () => {
    const client = testClient(kit());
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      const r = await tokenRequest(
        kit(),
        {
          grant_type: "refresh_token",
          refresh_token: "not-a-token",
          client_id: client.clientId,
        },
        { [kit().deps.config.clientIpHeader]: "203.0.113.21" },
      );
      statuses.push(r.status);
    }
    expect(statuses).not.toContain(429);
  });
});

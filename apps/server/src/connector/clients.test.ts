import type { OAuthClientConfig } from "@aios/core";
import { expect, it } from "vitest";
import { forEachServerEngine, type Kit } from "../testing/kit.js";
import {
  authorize,
  claimsOf,
  codeOf,
  connect,
  refresh,
  type TestClient,
  testClient,
} from "../testing/oauth.js";
import { pruneDelistedClients, seedClients } from "./clients.js";
import { MCP_RESOURCE } from "./resource.js";

const READ = ["notes:org:read", "offline_access"];

const prune = (kit: Kit, hosts: string[]) =>
  pruneDelistedClients({
    auth: kit.auth,
    config: { ...kit.deps.config, oauthClientHosts: hosts },
  });

const count = async (kit: Kit, model: string, field: string, value: string) =>
  (await kit.auth.$context).adapter.count({
    model,
    where: [{ field, value }],
  });

forEachServerEngine("start-up pruning of delisted client hosts", (kit) => {
  it("a client on a delisted host is removed with its grants", async () => {
    const client = testClient(kit());
    const alice = kit().users.alice;
    const { refreshToken } = await connect(kit(), client, alice, READ);

    expect(await prune(kit(), ["other.test"])).toBe(1);
    expect(await count(kit(), "oauthClient", "clientId", client.clientId)).toBe(
      0,
    );
    expect(await count(kit(), "oauthRefreshToken", "userId", alice.id)).toBe(0);
    expect((await refresh(kit(), client, refreshToken ?? "")).status).not.toBe(
      200,
    );
  });

  it("a client on a listed host is left alone", async () => {
    const client = testClient(kit());
    const { refreshToken } = await connect(
      kit(),
      client,
      kit().users.alice,
      READ,
    );

    expect(await prune(kit(), ["client.test"])).toBe(0);
    expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(200);
  });

  it("a relisted host can connect again", async () => {
    const client = testClient(kit());
    await connect(kit(), client, kit().users.alice, READ);
    expect(await prune(kit(), [])).toBe(1);

    const { response } = await connect(kit(), client, kit().users.alice, READ);
    expect(response.status).toBe(200);
  });
});

const CURSOR: OAuthClientConfig = {
  id: "cursor",
  name: "Cursor",
  redirectUris: ["http://localhost:8787/callback"],
};

const seed = (kit: Kit, clients: OAuthClientConfig[]) =>
  seedClients({
    ...kit.deps,
    config: { ...kit.deps.config, oauthClients: clients },
  });

const asClient = (c: OAuthClientConfig, redirectUri = c.redirectUris[0]) => ({
  clientId: c.id,
  redirectUri: redirectUri ?? "",
});

/** Sent to the server's error page with `error`, not to consent or the client. */
const expectRefused = async (kit: Kit, client: TestClient, error: string) => {
  const r = await authorize(kit, client, kit.users.alice, READ);
  const location = new URL(r.headers.get("location") ?? "", "http://x");
  expect(r.status).toBe(302);
  expect(location.href.split("?")[0]).toBe(
    `${kit.deps.config.publicUrl}/api/auth/error`,
  );
  expect(location.searchParams.get("error")).toBe(error);
  expect(codeOf(location.href)).toBeNull();
};

forEachServerEngine("clients from deployment configuration", (kit) => {
  it("a seeded client completes authorize and token", async () => {
    await seed(kit(), [CURSOR]);
    const { response, accessToken } = await connect(
      kit(),
      asClient(CURSOR),
      kit().users.alice,
      READ,
    );
    expect(response.status).toBe(200);
    expect(claimsOf(accessToken).aud).toBe(MCP_RESOURCE(kit().deps.config));
    expect(claimsOf(accessToken).client_id).toBe("cursor");
  });

  it("seeding twice makes one row", async () => {
    await seed(kit(), [CURSOR]);
    await seed(kit(), [CURSOR]);
    expect(await count(kit(), "oauthClient", "clientId", "cursor")).toBe(1);
    expect(
      await count(kit(), "oauthClientResource", "clientId", "cursor"),
    ).toBe(1);
  });

  it("a client removed from configuration is disabled and its authorize is refused", async () => {
    await seed(kit(), [CURSOR]);
    await seed(kit(), []);
    const row = await (await kit().auth.$context).adapter.findOne<{
      disabled: boolean;
    }>({
      model: "oauthClient",
      where: [{ field: "clientId", value: "cursor" }],
    });
    expect(row?.disabled).toBe(true);
    await expectRefused(kit(), asClient(CURSOR), "client_disabled");
  });

  it("a client removed from configuration loses its grants", async () => {
    await seed(kit(), [CURSOR]);
    const client = asClient(CURSOR);
    const { refreshToken } = await connect(
      kit(),
      client,
      kit().users.alice,
      READ,
    );
    await seed(kit(), []);
    expect((await refresh(kit(), client, refreshToken ?? "")).status).not.toBe(
      200,
    );
    // Listed again, it starts with no connections.
    await seed(kit(), [CURSOR]);
    expect((await refresh(kit(), client, refreshToken ?? "")).status).not.toBe(
      200,
    );
  });

  it("a changed redirect list replaces the old one", async () => {
    await seed(kit(), [CURSOR]);
    const moved = { ...CURSOR, redirectUris: ["http://127.0.0.1:9999/cb"] };
    await seed(kit(), [moved]);
    await expectRefused(kit(), asClient(CURSOR), "invalid_redirect");
    const { response } = await connect(
      kit(),
      asClient(moved),
      kit().users.alice,
      READ,
    );
    expect(response.status).toBe(200);
  });

  it("a seeded client follows a changed public URL", async () => {
    // The database is shared within this file, so each link test has its own client.
    const client = { ...CURSOR, id: "moved" };
    // The old deployment's resource row, which the link references.
    const old = "https://old.example.com";
    await (await kit().auth.$context).adapter.create({
      model: "oauthResource",
      data: { identifier: `${old}/mcp`, name: "old" },
    });
    await seedClients({
      ...kit().deps,
      config: { ...kit().deps.config, publicUrl: old, oauthClients: [client] },
    });
    await seed(kit(), [client]);
    const { response } = await connect(
      kit(),
      asClient(client),
      kit().users.alice,
      READ,
    );
    expect(response.status).toBe(200);
    expect(
      await count(kit(), "oauthClientResource", "clientId", client.id),
    ).toBe(1);
  });

  it("a seeded client that lost its resource link is repaired", async () => {
    const client = { ...CURSOR, id: "unlinked" };
    await seed(kit(), [client]);
    await (await kit().auth.$context).adapter.deleteMany({
      model: "oauthClientResource",
      where: [{ field: "clientId", value: client.id }],
    });
    await seed(kit(), [client]);
    const { response } = await connect(
      kit(),
      asClient(client),
      kit().users.alice,
      READ,
    );
    expect(response.status).toBe(200);
  });

  it("seeding leaves a metadata-document client alone", async () => {
    const client = testClient(kit());
    const { refreshToken } = await connect(
      kit(),
      client,
      kit().users.alice,
      READ,
    );
    await seed(kit(), []);
    expect(await count(kit(), "oauthClient", "clientId", client.clientId)).toBe(
      1,
    );
    expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(200);
  });

  it("an unknown client id that is not a URL is refused at authorize", async () => {
    await seed(kit(), [CURSOR]);
    await expectRefused(
      kit(),
      asClient({ ...CURSOR, id: "unknown-client" }),
      "invalid_client",
    );
  });
});

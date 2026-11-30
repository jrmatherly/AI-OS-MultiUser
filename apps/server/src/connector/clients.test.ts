import { expect, it } from "vitest";
import { forEachServerEngine, type Kit } from "../testing/kit.js";
import { connect, refresh, testClient } from "../testing/oauth.js";
import { pruneDelistedClients } from "./clients.js";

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

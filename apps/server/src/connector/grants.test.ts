import { expect, it } from "vitest";
import { forEachServerEngine, newMember } from "../testing/kit.js";
import { connect, refresh, testClient } from "../testing/oauth.js";
import { revokeGrants } from "./grants.js";

const SCOPES = ["notes:org:read", "offline_access"];

forEachServerEngine("revoking a user's grants", (kit) => {
  it("revokeGrants for one client leaves another client's grants", async () => {
    const m = await newMember(kit(), "member");
    const a = testClient(kit(), { clientId: "https://client.test/a.json" });
    const b = testClient(kit(), { clientId: "https://client.test/b.json" });
    const fromA = await connect(kit(), a, m, SCOPES);
    const fromB = await connect(kit(), b, m, SCOPES);

    expect(await revokeGrants(kit().deps, m.id, a.clientId)).toBe(1);
    expect((await refresh(kit(), a, fromA.refreshToken ?? "")).status).toBe(
      400,
    );
    expect((await refresh(kit(), b, fromB.refreshToken ?? "")).status).toBe(
      200,
    );
  });

  it("revokeGrants for a user leaves another user's", async () => {
    const m1 = await newMember(kit(), "member");
    const m2 = await newMember(kit(), "member");
    const client = testClient(kit());
    const first = await connect(kit(), client, m1, SCOPES);
    const second = await connect(kit(), client, m2, SCOPES);
    // The rotated token's row stays, revoked: it is not counted.
    const rotated = (await (
      await refresh(kit(), client, first.refreshToken ?? "")
    ).json()) as { refresh_token: string };

    expect(await revokeGrants(kit().deps, m1.id)).toBe(1);
    expect(
      (await refresh(kit(), client, rotated.refresh_token)).status,
    ).not.toBe(200);
    expect(
      (await refresh(kit(), client, second.refreshToken ?? "")).status,
    ).toBe(200);
  });

  it("a refresh after revokeGrants is refused", async () => {
    const m = await newMember(kit(), "member");
    const client = testClient(kit());
    const { refreshToken } = await connect(kit(), client, m, SCOPES);

    await revokeGrants(kit().deps, m.id);
    const r = await refresh(kit(), client, refreshToken ?? "");
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error?: string }).error).toBe(
      "invalid_grant",
    );
  });
});

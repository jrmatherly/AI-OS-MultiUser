import { expect, it, vi } from "vitest";
import { removeMember } from "../auth/membership.js";
import {
  forEachServerEngine,
  type Kit,
  newMember,
  type TestUser,
} from "../testing/kit.js";
import { callTool, postMcp, toolCall } from "../testing/mcp.js";
import { claimsOf, connect, testClient } from "../testing/oauth.js";
import { MCP_RESOURCE } from "./resource.js";

const READ = ["notes:org:read", "notes:team:read"];

const tokenFor = async (kit: Kit, user: TestUser) =>
  (await connect(kit, testClient(kit), user, READ)).accessToken;

const whoami = (kit: Kit, token: string) => callTool(kit, token, "whoami", {});

const codeOf = (structured: unknown) =>
  (structured as { error?: { code?: string } }).error?.code;

forEachServerEngine("the /mcp route", (kit) => {
  it("no token is challenged", async () => {
    const r = await postMcp(kit(), null, toolCall(1, "whoami", {}));
    expect(r.status).toBe(401);
    const challenge = r.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain(
      `${kit().deps.config.publicUrl}/.well-known/oauth-protected-resource/mcp`,
    );
  });

  it("a session cookie alone is not a token", async () => {
    const r = await kit().request(
      kit().users.alice,
      "POST",
      "/mcp",
      toolCall(1, "whoami", {}),
    );
    expect(r.status).toBe(401);
  });

  it("a token for another audience is refused", async () => {
    const { auth, deps, users } = kit();
    const claims = claimsOf(await tokenFor(kit(), users.alice));
    const sign = async (aud: string) =>
      (await auth.api.signJWT({ body: { payload: { ...claims, aud } } })).token;
    // The same claims and keys with this server's audience pass, so the audience is what refuses.
    expect(
      (await whoami(kit(), await sign(MCP_RESOURCE(deps.config)))).status,
    ).toBe(200);
    const r = await postMcp(
      kit(),
      await sign("https://other.example.com/mcp"),
      toolCall(1, "whoami", {}),
    );
    expect(r.status).toBe(401);
  });

  it("a signed token without a subject is refused", async () => {
    const { auth, users } = kit();
    const { sub: _, ...claims } = claimsOf(await tokenFor(kit(), users.alice));
    const { token } = await auth.api.signJWT({ body: { payload: claims } });
    const r = await postMcp(kit(), token, toolCall(1, "whoami", {}));
    expect(r.status).toBe(401);
    expect(codeOf(await r.json())).toBe("INVALID_TOKEN");
  });

  it("a token issued without a resource is refused", async () => {
    const { accessToken } = await connect(
      kit(),
      testClient(kit()),
      kit().users.alice,
      READ,
      undefined,
      { resource: null },
    );
    expect(accessToken).not.toBe("");
    const r = await postMcp(kit(), accessToken, toolCall(1, "whoami", {}));
    expect(r.status).toBe(401);
  });

  it("a member's token reaches whoami", async () => {
    const { users, teams } = kit();
    const r = await whoami(kit(), await tokenFor(kit(), users.alice));
    expect(r.status).toBe(200);
    expect(r.isError).toBe(false);
    expect(r.structured).toEqual({
      userId: users.alice.id,
      orgRole: "editor",
      teams: [{ id: teams.t1, name: "t1" }],
      scopes: READ,
      client: "https://client.test/metadata.json",
    });
  });

  it("a removed member's unexpired token stops on the next call", async () => {
    const m = await newMember(kit(), "editor");
    const token = await tokenFor(kit(), m);
    expect((await whoami(kit(), token)).isError).toBe(false);
    await removeMember(kit().deps, kit().users.admin, m.id);
    const r = await whoami(kit(), token);
    expect(r.status).toBe(403);
    expect(codeOf(r.structured)).toBe("NOT_A_MEMBER");
  });

  it("a user held for a password change is refused", async () => {
    const m = await newMember(kit(), "member");
    const token = await tokenFor(kit(), m);
    expect((await whoami(kit(), token)).isError).toBe(false);
    await (await kit().auth.$context).adapter.update({
      model: "user",
      where: [{ field: "id", value: m.id }],
      update: { mustChangePassword: true },
    });
    const r = await whoami(kit(), token);
    expect(r.status).toBe(403);
    expect(codeOf(r.structured)).toBe("NOT_A_MEMBER");
  });

  it("a team change shows on the next call", async () => {
    const { auth, teams, users } = kit();
    const m = await newMember(kit(), "member");
    const token = await tokenFor(kit(), m);
    expect((await whoami(kit(), token)).structured).toMatchObject({
      teams: [],
    });
    await auth.api.addTeamMember({
      body: { teamId: teams.t2, userId: m.id },
      headers: users.admin.headers,
    });
    expect((await whoami(kit(), token)).structured).toMatchObject({
      teams: [{ id: teams.t2, name: "t2" }],
    });
  });

  // A new editor stands in for alice, so the kit's users stay as they are.
  it("a demotion shows on the next call", async () => {
    const m = await newMember(kit(), "editor");
    const token = await tokenFor(kit(), m);
    expect((await whoami(kit(), token)).structured).toMatchObject({
      orgRole: "editor",
    });
    await kit().auth.api.updateMemberRole({
      body: { memberId: m.memberId, role: "member" },
      headers: kit().users.admin.headers,
    });
    expect((await whoami(kit(), token)).structured).toMatchObject({
      orgRole: "member",
    });
  });

  it("a demoted editor's unexpired token can no longer create an organization note", async () => {
    const m = await newMember(kit(), "editor");
    const { accessToken } = await connect(kit(), testClient(kit()), m, [
      ...READ,
      "notes:write",
    ]);
    const create = (path: string) =>
      callTool(kit(), accessToken, "create_note", {
        scope: "org",
        path,
        title: "Title",
        body: "text",
      });
    expect((await create("before-demotion.md")).isError).toBe(false);
    await kit().auth.api.updateMemberRole({
      body: { memberId: m.memberId, role: "member" },
      headers: kit().users.admin.headers,
    });
    const r = await create("after-demotion.md");
    expect(r.isError).toBe(true);
    expect(r.text).toBe("You may read this note but not change it.");
  });

  it("a foreign origin is refused and none is allowed", async () => {
    const token = await tokenFor(kit(), kit().users.alice);
    const call = (headers: Record<string, string>) =>
      postMcp(kit(), token, toolCall(1, "whoami", {}), headers);
    const foreign = await call({ origin: "https://evil.example.com" });
    expect(foreign.status).toBe(403);
    expect(codeOf(await foreign.json())).toBe("BAD_ORIGIN");
    expect((await call({})).status).toBe(200);
    expect((await call({ origin: kit().deps.config.publicUrl })).status).toBe(
      200,
    );
  });

  it("a batch is refused", async () => {
    const token = await tokenFor(kit(), kit().users.alice);
    const r = await postMcp(kit(), token, [
      toolCall(1, "whoami", {}),
      toolCall(2, "whoami", {}),
    ]);
    expect(r.status).toBe(400);
    const body = await r.text();
    expect(codeOf(JSON.parse(body))).toBe("BATCH_NOT_SUPPORTED");
    // A call that ran would have put its result in the answer.
    expect(body).not.toContain("result");
  });

  it("GET /mcp answers 405", async () => {
    for (const method of ["GET", "DELETE"]) {
      const r = await kit().app.request(`${kit().deps.config.publicUrl}/mcp`, {
        method,
      });
      expect(r.status).toBe(405);
    }
  });

  it("the response carries cache-control: no-store", async () => {
    const token = await tokenFor(kit(), kit().users.alice);
    const r = await postMcp(kit(), token, toolCall(1, "whoami", {}));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("a body over the SDK's 4 MiB default is served, and one over 8 MiB refused", async () => {
    const token = await tokenFor(kit(), kit().users.alice);
    const padded = (mib: number) =>
      postMcp(
        kit(),
        token,
        toolCall(1, "whoami", { pad: "x".repeat(mib * 1024 * 1024) }),
      );
    const served = await padded(6);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain('"userId"');
    const refused = await padded(8);
    expect(refused.status).toBe(413);
    expect(codeOf(await refused.json())).toBe("PAYLOAD_TOO_LARGE");
  });

  it("a tool's failure carries no text from below", async () => {
    const token = await tokenFor(kit(), kit().users.alice);
    const { adapter } = await kit().auth.$context;
    const findMany = adapter.findMany.bind(adapter);
    const spy = vi.spyOn(adapter, "findMany").mockImplementation(async (q) => {
      if (q.model === "team") throw new Error('relation "secret" failed');
      return findMany(q);
    });
    try {
      const r = await whoami(kit(), token);
      expect(r.isError).toBe(true);
      expect(r.text).toBe("Something went wrong.");
    } finally {
      spy.mockRestore();
    }
  });

  it("the 121st call in a minute answers 429", async () => {
    const m = await newMember(kit(), "member");
    const token = await tokenFor(kit(), m);
    for (let i = 0; i < 120; i++) {
      expect((await whoami(kit(), token)).status).toBe(200);
    }
    const r = await postMcp(kit(), token, toolCall(1, "whoami", {}));
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("60");
    kit().clock.advance(60_000);
    expect((await whoami(kit(), token)).status).toBe(200);
  });

  it("a second user is served while the first is at the limit", async () => {
    const first = await tokenFor(kit(), await newMember(kit(), "member"));
    const second = await tokenFor(kit(), await newMember(kit(), "member"));
    for (let i = 0; i < 120; i++) await whoami(kit(), first);
    expect(
      (await postMcp(kit(), first, toolCall(1, "whoami", {}))).status,
    ).toBe(429);
    expect((await whoami(kit(), second)).status).toBe(200);
  });
});

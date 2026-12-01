import { expect, it } from "vitest";
import { connectorEvent } from "../../auth/auth.js";
import {
  auditRows,
  forEachServerEngine,
  type Kit,
  newMember,
  type TestUser,
} from "../../testing/kit.js";
import {
  connect,
  refresh,
  type TestClient,
  testClient,
} from "../../testing/oauth.js";

const SCOPES = ["notes:org:read", "offline_access"];

type Connection = {
  clientId: string;
  name: string;
  scopes: string[];
  since: string;
};

const list = async (kit: Kit, user: TestUser) =>
  (await (
    await kit.request(user, "GET", "/api/connections")
  ).json()) as Connection[];

const disconnect = (kit: Kit, user: TestUser, clientId: string) =>
  kit.request(
    user,
    "DELETE",
    `/api/connections/${encodeURIComponent(clientId)}`,
  );

const revoke = (kit: Kit, client: TestClient, token: string) =>
  kit.app.request(`${kit.deps.config.publicUrl}/api/auth/oauth2/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, client_id: client.clientId }).toString(),
  });

const rowsAbout = (kit: Kit, type: string, userId: string) =>
  auditRows(kit, type).filter(
    (r) => r.subjectId === userId || r.actorId === userId,
  );

/** Every audit line the sink has written so far. */
const auditCount = (kit: Kit) =>
  kit.log.lines.filter((l) => l.startsWith("{")).length;

forEachServerEngine(
  "connected apps",
  (kit) => {
    it("changing your password ends your connections", async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      const { refreshToken } = await connect(kit(), client, m, SCOPES);
      const r = await kit().request(m, "POST", "/api/auth/change-password", {
        currentPassword: m.password,
        newPassword: "a-new-long-password",
      });
      expect(r.status).toBe(200);
      expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(
        400,
      );
      const rows = rowsAbout(kit(), "connector.disconnected", m.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorId: m.id,
        subjectId: m.id,
        data: { by: "password", count: 1 },
      });
    });

    it("a reset by mail ends them too", async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      const { refreshToken } = await connect(kit(), client, m, SCOPES);
      const before = kit().mail.sent.length;
      await kit().auth.api.requestPasswordReset({ body: { email: m.email } });
      const token = kit()
        .mail.sent.slice(before)[0]
        ?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      await kit().auth.api.resetPassword({
        body: { newPassword: "a-new-long-password", token },
      });
      expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(
        400,
      );
      const rows = rowsAbout(kit(), "connector.disconnected", m.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subjectId: m.id,
        data: { by: "password", count: 1 },
      });
    });

    it("a member lists their own connections and not another's", async () => {
      const m1 = await newMember(kit(), "member");
      const m2 = await newMember(kit(), "member");
      const mine = testClient(kit(), {
        clientId: "https://client.test/mine.json",
        name: "Mine",
      });
      const theirs = testClient(kit(), {
        clientId: "https://client.test/theirs.json",
        name: "Theirs",
      });
      await connect(kit(), mine, m1, SCOPES);
      // A second connection to the same app is the same entry, with both grants.
      await connect(kit(), mine, m1, ["notes:team:read", "offline_access"]);
      await connect(kit(), theirs, m2, SCOPES);

      const listed = await list(kit(), m1);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        clientId: mine.clientId,
        name: "Mine",
      });
      expect([...(listed[0]?.scopes ?? [])].sort()).toEqual([
        "notes:org:read",
        "notes:team:read",
        "offline_access",
      ]);
      expect(Number.isNaN(Date.parse(listed[0]?.since ?? ""))).toBe(false);
    });

    it("disconnect removes it, writes the audit row, and the refresh is refused", async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      const { refreshToken } = await connect(kit(), client, m, SCOPES);

      expect((await disconnect(kit(), m, client.clientId)).status).toBe(204);
      expect(await list(kit(), m)).toEqual([]);
      const rows = rowsAbout(kit(), "connector.disconnected", m.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorId: m.id,
        subjectId: m.id,
        data: { client: client.clientId, by: "user" },
      });
      expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(
        400,
      );
    });

    it("disconnecting an id that is not yours answers 404", async () => {
      const m1 = await newMember(kit(), "member");
      const m2 = await newMember(kit(), "member");
      const client = testClient(kit());
      const { refreshToken } = await connect(kit(), client, m2, SCOPES);

      const r = await disconnect(kit(), m1, client.clientId);
      expect(r.status).toBe(404);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
        "NOT_FOUND",
      );
      expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(
        200,
      );
      expect(rowsAbout(kit(), "connector.disconnected", m1.id)).toEqual([]);
    });

    it("a consent writes connector.consented and the code exchange writes connector.connected, once each", async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      await connect(kit(), client, m, SCOPES);

      const consented = rowsAbout(kit(), "connector.consented", m.id);
      expect(consented).toHaveLength(1);
      expect(consented[0]).toMatchObject({
        actorId: m.id,
        data: { client: client.clientId, scopes: SCOPES },
      });
      const connected = rowsAbout(kit(), "connector.connected", m.id);
      expect(connected).toHaveLength(1);
      expect(connected[0]).toMatchObject({
        actorId: m.id,
        data: { client: client.clientId },
      });
    });

    it("a code exchange without a resource, which gives an opaque token, names the user too", async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      await connect(kit(), client, m, SCOPES, undefined, { resource: null });
      const connected = rowsAbout(kit(), "connector.connected", m.id);
      expect(connected).toHaveLength(1);
      expect(connected[0]?.actorId).toBe(m.id);
    });

    it("a refresh writes no audit row", async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      const { refreshToken } = await connect(kit(), client, m, SCOPES);
      const before = auditCount(kit());
      expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(
        200,
      );
      expect(auditCount(kit())).toBe(before);
    });

    it('a client\'s own revoke writes connector.disconnected with by "client"', async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      const other = testClient(kit(), {
        clientId: "https://client.test/other.json",
      });
      const { refreshToken } = await connect(kit(), client, m, SCOPES);

      // Another client presenting the token revokes nothing and is not recorded.
      expect((await revoke(kit(), other, refreshToken ?? "")).status).toBe(200);
      expect(rowsAbout(kit(), "connector.disconnected", m.id)).toEqual([]);

      expect((await revoke(kit(), client, refreshToken ?? "")).status).toBe(
        200,
      );
      const rows = rowsAbout(kit(), "connector.disconnected", m.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subjectId: m.id,
        data: { client: client.clientId, by: "client" },
      });
      expect(await list(kit(), m)).toEqual([]);
    });

    it('a revoke whose token carries a "Bearer " prefix is recorded once', async () => {
      const m = await newMember(kit(), "member");
      const client = testClient(kit());
      const { refreshToken } = await connect(kit(), client, m, SCOPES);

      expect(
        (await revoke(kit(), client, `Bearer ${refreshToken ?? ""}`)).status,
      ).toBe(200);
      expect((await refresh(kit(), client, refreshToken ?? "")).status).toBe(
        400,
      );
      const rows = rowsAbout(kit(), "connector.disconnected", m.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subjectId: m.id,
        data: { client: client.clientId, by: "client" },
      });
    });

    it("/api/audit/verify stays ok after all of the above", async () => {
      const r = await kit().request(
        kit().users.owner,
        "GET",
        "/api/audit/verify",
      );
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ ok: true });
    });
  },
  { withMail: true },
);

// The provider refuses another client's revoke of a revoked token and revokes
// nothing for a live one, so a row revoked under another client reaches the
// hook only when the owner's revoke lands between the endpoint and the hook.
// That race is not reachable from a request, so the guard is called directly.
it("a revoke is not recorded for a client that does not own the row", async () => {
  const row = { userId: "u1", clientId: "client-a", revoked: new Date() };
  const adapter = { findOne: async () => row } as unknown as Parameters<
    typeof connectorEvent
  >[3];
  const revokedBy = (client_id: string) =>
    connectorEvent("/oauth2/revoke", { client_id, token: "t" }, null, adapter);
  expect(await revokedBy("client-b")).toBeUndefined();
  expect(await revokedBy("client-a")).toMatchObject({
    type: "connector.disconnected",
    data: { client: "client-a", by: "client" },
  });
});

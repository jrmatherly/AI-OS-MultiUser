import {
  type Actor,
  type SamlProvider,
  turnFolderOn,
  withUser,
} from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { expect, it, vi } from "vitest";
import { teamIdsOf } from "../connector/standing.js";
import { approveDesktop, desktopStart } from "../testing/desktop.js";
import {
  callerOf,
  countUsersWithEmail,
  findUser,
  forEachServerEngine,
  type Kit,
  newMember,
  orgRoleOf,
  scheduleRows,
  seedSchedule,
  serverHasFolderKey,
  setupPersonal,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../testing/kit.js";
import { callTool } from "../testing/mcp.js";
import { runSamlLogin, startMockSaml } from "../testing/mock-saml.js";
import {
  authorize,
  connect,
  refresh,
  type TestClient,
  testClient,
} from "../testing/oauth.js";
import { removeMember } from "./membership.js";
import { DIRECTORY_BAN } from "./scim.js";

const TOKENS = ["3".repeat(64)];
const saml = startMockSaml();

const samlProvider = (
  id: string,
  p: Partial<SamlProvider> = {},
): SamlProvider => ({
  id,
  label: id,
  domains: ["example.com"],
  join: "auto",
  defaultRole: "member",
  trusted: true,
  entityId: saml.entityId,
  ssoUrl: saml.ssoUrl,
  certificates: [saml.certificate],
  emailAttribute: "email",
  nameAttribute: "displayName",
  ...p,
});

// The paired provider's default role differs from the role a linked person holds.
const config = {
  samlProviders: [samlProvider("idp"), samlProvider("other")],
  scim: { tokens: TOKENS, providerId: "idp" },
};

const ONLY_OWNER =
  "The only owner cannot be deactivated. Make a second owner first.";
const CONNECT = ["notes:org:read", "offline_access"];

let addressSeq = 0;

/** Through the app as a directory sends it: no Origin, no cookie. */
async function scimRequest(
  kit: Kit,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  addressSeq += 1;
  const headers = new Headers({
    "x-real-ip": `203.0.113.${addressSeq % 250}`,
    authorization: `Bearer ${TOKENS[0]}`,
  });
  if (body !== undefined) headers.set("content-type", "application/scim+json");
  return kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/scim/v2${path}`,
    {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    },
  );
}

const userBody = (
  email: string,
  externalId: string,
  extra: Record<string, unknown> = {},
) => ({
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
  userName: email,
  externalId,
  emails: [{ value: email, primary: true }],
  active: true,
  ...extra,
});

const push = (
  kit: Kit,
  email: string,
  externalId: string,
  extra?: Record<string, unknown>,
) => scimRequest(kit, "POST", "/Users", userBody(email, externalId, extra));

const patchOp = (operations: unknown[]) => ({
  schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
  Operations: operations,
});

/** Entra's deactivation, as its provisioning service sends it. */
const ENTRA = patchOp([{ op: "Replace", path: "active", value: "False" }]);
const OKTA = patchOp([{ op: "replace", value: { active: false } }]);

type Person = TestUser & {
  scimId: string;
  externalId: string;
  client: TestClient;
  accessToken: string;
  refreshToken: string;
  invitationId: string;
};

const adapterOf = async (kit: Kit) => (await kit.auth.$context).adapter;

const samlLogin = (kit: Kit, nameId: string, email: string, provider = "idp") =>
  runSamlLogin(kit, saml, provider, { nameId, attributes: { email } });

const sessionCookie = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => /session_token=./.test(c));

const sessionCount = async (kit: Kit) =>
  (await adapterOf(kit)).count({ model: "session" });

async function redTeam(kit: Kit): Promise<string> {
  const found = await (await adapterOf(kit)).findOne<{ id: string }>({
    model: "team",
    where: [{ field: "name", value: "red" }],
  });
  if (found !== null) return found.id;
  const made = await kit.auth.api.createTeam({
    body: { name: "red", organizationId: kit.organizationId },
    headers: kit.users.admin.headers,
  });
  return made.id;
}

let personSeq = 0;

/**
 * A member with a password whom a push has linked, in team red, signed in,
 * unlocked, with one app connected, a personal note and a pending invitation
 * they made. An owner or administrator signs in at the paired provider first,
 * which is how one is linked.
 */
async function linkedPerson(
  kit: Kit,
  opts: { role?: Actor["orgRole"]; externalId?: string } = {},
): Promise<Person> {
  personSeq += 1;
  const role = opts.role ?? "editor";
  const externalId = opts.externalId ?? `x-person-${personSeq}`;
  const p = await newMember(kit, role);
  if (role === "owner" || role === "admin") {
    expect(
      (await samlLogin(kit, externalId, p.email)).headers.get("location"),
    ).toBe("/");
  }
  const pushed = await push(kit, p.email, externalId);
  expect(pushed.status).toBe(201);
  const { id: scimId } = (await pushed.json()) as { id: string };
  await kit.auth.api.addTeamMember({
    body: { teamId: await redTeam(kit), userId: p.id },
    headers: kit.users.admin.headers,
  });
  const { dek } = await setupPersonal(kit, p);
  await unlockAs(kit, p, dek);
  const note = await kit.request(p, "POST", "/api/notes", {
    scope: "personal",
    path: "mine.md",
    title: "Mine",
    body: "kept",
  });
  expect(note.status).toBe(201);
  const client = testClient(kit);
  const { accessToken, refreshToken } = await connect(kit, client, p, CONNECT);
  const invitation = await (await adapterOf(kit)).create<
    Record<string, unknown>,
    { id: string }
  >({
    model: "invitation",
    data: {
      organizationId: kit.organizationId,
      email: `invited-by-${personSeq}@example.com`,
      role: "member",
      status: "pending",
      expiresAt: new Date(Date.now() + 86_400_000),
      inviterId: p.id,
      createdAt: new Date(),
    },
  });
  return {
    ...p,
    scimId,
    externalId,
    client,
    accessToken,
    refreshToken: refreshToken ?? "",
    invitationId: invitation.id,
  };
}

const deactivate = (kit: Kit, p: Person) =>
  scimRequest(kit, "PATCH", `/Users/${p.scimId}`, ENTRA);

const reactivate = (kit: Kit, p: Person) =>
  scimRequest(
    kit,
    "PATCH",
    `/Users/${p.scimId}`,
    patchOp([{ op: "replace", path: "active", value: true }]),
  );

async function userRow(kit: Kit, userId: string) {
  return (await adapterOf(kit)).findOne<{
    banned: boolean | null;
    banReason: string | null;
    email: string;
  }>({ model: "user", where: [{ field: "id", value: userId }] });
}

const rowsOf = async (kit: Kit, model: string, userId: string) =>
  (await adapterOf(kit)).count({
    model,
    where: [{ field: "userId", value: userId }],
  });

const scimActive = async (kit: Kit, userId: string) =>
  (
    await (
      await adapterOf(kit)
    ).findOne<{ active: boolean }>({
      model: "scimUser",
      where: [{ field: "userId", value: userId }],
    })
  )?.active;

const auditOf = async (kit: Kit, type: string, userId: string) =>
  (await storedAuditRows(kit, type)).filter((a) => a.subjectId === userId);

/** The user's key, note and revision rows, which only a purge removes. */
async function personalRows(kit: Kit, userId: string) {
  const r = await asOwner(
    kit.deps.db,
    sql<{ notes: number; keys: number }>`
      select
        (select count(*)::int from app.notes
          where scope = 'personal' and owner_id = ${userId}) as notes,
        (select count(*)::int from app.user_keys where user_id = ${userId}) as keys`,
  );
  return r.rows[0];
}

/** A password sign-in that makes no session; its error code. */
async function passwordRefused(kit: Kit, p: TestUser): Promise<unknown> {
  const before = await sessionCount(kit);
  const r = await kit.auth.api.signInEmail({
    body: { email: p.email, password: p.password },
    asResponse: true,
  });
  expect(r.status).not.toBe(200);
  expect(sessionCookie(r)).toBeUndefined();
  expect(await sessionCount(kit)).toBe(before);
  return ((await r.json()) as { code?: string }).code;
}

/** A SAML sign-in that makes no session; its error code. */
async function samlRefused(
  kit: Kit,
  nameId: string,
  email: string,
  provider: string,
): Promise<string | null> {
  const before = await sessionCount(kit);
  const r = await samlLogin(kit, nameId, email, provider);
  expect(r.status).toBe(302);
  expect(sessionCookie(r)).toBeUndefined();
  expect(await sessionCount(kit)).toBe(before);
  return new URL(r.headers.get("location") ?? "", "http://x").searchParams.get(
    "error",
  );
}

/** What the reset endpoint answers over HTTP. */
async function resetAnswer(kit: Kit, email: string) {
  const r = await kit.request(
    null,
    "POST",
    "/api/auth/request-password-reset",
    {
      email,
    },
  );
  return { status: r.status, body: await r.json() };
}

const resetRows = async (kit: Kit, userId: string) =>
  (await adapterOf(kit)).count({
    model: "verification",
    where: [
      { field: "value", value: userId },
      {
        field: "identifier",
        value: "reset-password:",
        operator: "starts_with",
      },
    ],
  });

const refreshError = async (kit: Kit, p: Person) => {
  const r = await refresh(kit, p.client, p.refreshToken);
  return { status: r.status, ...((await r.json()) as { error?: string }) };
};

type Listed = { id: string; byDirectory?: boolean };

async function membersPage(kit: Kit) {
  const r = await kit.request(kit.users.admin, "GET", "/api/admin/members");
  expect(r.status).toBe(200);
  return (await r.json()) as { members: Listed[]; removed: Listed[] };
}

/** Everything one deactivation ends, and what it keeps. */
async function endedEverything(kit: Kit, p: Person, role = "editor") {
  expect((await kit.request(p, "GET", "/api/me")).status).toBe(401);
  expect(kit.unlock.has(callerOf(p))).toBe(false);
  expect(kit.keyBus.droppedUsers).toContain(p.id);
  expect(await refreshError(kit, p)).toMatchObject({
    status: 400,
    error: "invalid_grant",
  });
  const mcp = await callTool(kit, p.accessToken, "whoami", {});
  expect(mcp.status).toBe(403);
  expect((mcp.structured as { error?: { code?: string } }).error?.code).toBe(
    "NOT_A_MEMBER",
  );
  expect(await userRow(kit, p.id)).toMatchObject({
    banned: true,
    banReason: DIRECTORY_BAN,
  });
  expect(await rowsOf(kit, "member", p.id)).toBe(0);
  expect(await rowsOf(kit, "teamMember", p.id)).toBe(0);
  expect(await rowsOf(kit, "account", p.id)).toBe(0);
  await passwordRefused(kit, p);
  expect(
    (await auditOf(kit, "directory.removed", p.id)).map((a) => a.data),
  ).toEqual([{ role, connections: 1, by: "directory" }]);
  const { removed } = await membersPage(kit);
  expect(removed.find((r) => r.id === p.id)?.byDirectory).toBe(true);
  const invitation = await (await adapterOf(kit)).findOne<{ status: string }>({
    model: "invitation",
    where: [{ field: "id", value: p.invitationId }],
  });
  expect(invitation?.status).toBe("canceled");
  expect(await personalRows(kit, p.id)).toEqual({ notes: 1, keys: 1 });
}

forEachServerEngine(
  "a person the directory deactivates",
  (get) => {
    it("one request ends everything", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      const r = await deactivate(kit, p);
      expect(r.status).toBe(200);
      await endedEverything(kit, p);
    });

    it("removing a member, by the directory, deletes their schedules, answers and key", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      await seedSchedule(kit, p);
      expect(await scheduleRows(kit, p.id)).toEqual([1, 1, 1]);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect(await scheduleRows(kit, p.id)).toEqual([0, 0, 0]);
    });

    it("removing a member, by the directory, deletes the server's copy of their folder key", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      const { db, config } = kit.deps;
      const dek = kit.unlock.get(callerOf(p)) as Buffer;
      await withUser(db, p.id, (trx) =>
        turnFolderOn(trx, config.personalKeyPepper, p.id, dek),
      );
      expect(await serverHasFolderKey(kit, p.id)).toBe(true);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect(await serverHasFolderKey(kit, p.id)).toBe(false);
    });

    it("a deactivation that fails changes nothing", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      const spy = vi
        .spyOn(kit.keyBus, "dropUser")
        .mockImplementationOnce(() => {
          throw new Error("test: dropUser");
        });
      try {
        expect((await deactivate(kit, p)).status).toBe(500);
      } finally {
        spy.mockRestore();
      }
      expect((await userRow(kit, p.id))?.banned).not.toBe(true);
      expect(await teamIdsOf(await adapterOf(kit), p.id)).toEqual([
        await redTeam(kit),
      ]);
      expect((await kit.request(p, "GET", "/api/me")).status).toBe(200);
      const refreshed = await refresh(kit, p.client, p.refreshToken);
      expect(refreshed.status).toBe(200);
      p.refreshToken =
        ((await refreshed.json()) as { refresh_token?: string })
          .refresh_token ?? "";
      const again = await kit.auth.api.signInEmail({
        body: { email: p.email, password: p.password },
        asResponse: true,
      });
      expect(again.status).toBe(200);
      expect(await scimActive(kit, p.id)).toBe(true);
      expect(await auditOf(kit, "directory.removed", p.id)).toEqual([]);
      // scimHandler drops the keys of every person a request touched.
      expect(kit.unlock.has(callerOf(p))).toBe(false);

      expect((await deactivate(kit, p)).status).toBe(200);
      await endedEverything(kit, p);
    });

    for (const [name, send, status] of [
      [
        "Okta's body does the same",
        (kit: Kit, p: Person) =>
          scimRequest(kit, "PATCH", `/Users/${p.scimId}`, OKTA),
        200,
      ],
      [
        "a PUT with active false does the same",
        (kit: Kit, p: Person) =>
          scimRequest(
            kit,
            "PUT",
            `/Users/${p.scimId}`,
            userBody(p.email, p.externalId, { active: false }),
          ),
        200,
      ],
      [
        "a DELETE does the same",
        (kit: Kit, p: Person) =>
          scimRequest(kit, "DELETE", `/Users/${p.scimId}`),
        204,
      ],
    ] as const) {
      it(name, async () => {
        const kit = get();
        const p = await linkedPerson(kit);
        expect((await send(kit, p)).status).toBe(status);
        await endedEverything(kit, p);
      });
    }

    it("the same deactivation twice writes one audit row", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect(await auditOf(kit, "directory.removed", p.id)).toHaveLength(1);
    });

    it("after a deactivation another trusted provider of the domain refuses them", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect(await samlRefused(kit, "n-elsewhere", p.email, "other")).toBe(
        "ACCOUNT_DISABLED",
      );
    });

    it("a push created inactive leaves a person who cannot sign in anywhere", async () => {
      const kit = get();
      const email = "never-active@example.com";
      expect(
        (await push(kit, email, "x-never-active", { active: false })).status,
      ).toBe(201);
      const user = await findUser(kit, email);
      if (user === null) throw new Error("test: no pushed user");
      expect(await rowsOf(kit, "member", user.id)).toBe(0);
      for (const provider of ["idp", "other"]) {
        expect(await samlRefused(kit, "n-never-active", email, provider)).toBe(
          "ACCOUNT_DISABLED",
        );
      }
      expect(await rowsOf(kit, "member", user.id)).toBe(0);
      expect(
        (await auditOf(kit, "directory.removed", user.id)).map((a) => a.data),
      ).toEqual([{ role: null, connections: 0, by: "directory" }]);
    });

    it("a reset link mailed before a deactivation does not work after a reactivation", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      const before = kit.mail.sent.length;
      await kit.auth.api.requestPasswordReset({ body: { email: p.email } });
      const token = kit.mail.sent
        .slice(before)
        .find((m) => m.to === p.email)
        ?.text.match(/reset-password\/([^?\s]+)/)?.[1];
      expect(token).toBeDefined();
      expect((await deactivate(kit, p)).status).toBe(200);
      expect((await reactivate(kit, p)).status).toBe(200);
      await expect(
        kit.auth.api.resetPassword({
          body: { newPassword: "after-return-123", token },
        }),
      ).rejects.toMatchObject({ body: { code: "INVALID_TOKEN" } });
      expect(await rowsOf(kit, "account", p.id)).toBe(0);
    });

    it("a person with no password gets no reset link, pushed or returned", async () => {
      const kit = get();
      const unknown = await resetAnswer(kit, "nobody-here@example.com");
      const pushedEmail = "pushed-no-password@example.com";
      expect(
        (await push(kit, pushedEmail, "x-pushed-no-password")).status,
      ).toBe(201);
      const pushed = await findUser(kit, pushedEmail);
      if (pushed === null) throw new Error("test: no pushed user");
      const returned = await linkedPerson(kit);
      expect((await deactivate(kit, returned)).status).toBe(200);
      expect((await reactivate(kit, returned)).status).toBe(200);
      const kept = await linkedPerson(kit);
      const before = kit.mail.sent.length;
      for (const [id, email] of [
        [pushed.id, pushedEmail],
        [returned.id, returned.email],
      ] as const) {
        expect(await resetAnswer(kit, email)).toEqual(unknown);
        expect(await resetRows(kit, id)).toBe(0);
        expect(await rowsOf(kit, "account", id)).toBe(0);
      }
      expect(await passwordRefused(kit, returned)).toBe(
        "INVALID_EMAIL_OR_PASSWORD",
      );
      // A person with a password still gets one, with the same answer.
      expect(await resetAnswer(kit, kept.email)).toEqual(unknown);
      expect(kit.mail.sent.slice(before).map((m) => m.to)).toEqual([
        kept.email,
      ]);
      expect(await resetRows(kit, kept.id)).toBe(1);
    });

    it("after a release, a push of the old directory id makes a new person", async () => {
      const kit = get();
      const p = await linkedPerson(kit, { externalId: "x-released-id" });
      expect((await deactivate(kit, p)).status).toBe(200);
      expect(
        (
          await kit.request(
            kit.users.admin,
            "POST",
            `/api/admin/users/${p.id}/release-address`,
          )
        ).status,
      ).toBe(204);
      const again = await push(kit, p.email, "x-released-id");
      expect(again.status).toBe(201);
      const fresh = await findUser(kit, p.email);
      expect(fresh?.id).toBeDefined();
      expect(fresh?.id).not.toBe(p.id);
      expect(await userRow(kit, p.id)).toMatchObject({
        banned: true,
        email: `released-${p.id}@released.invalid`,
      });
      expect(await rowsOf(kit, "member", p.id)).toBe(0);
    });

    it("a removed member and a deprovisioned one are left alike", async () => {
      const kit = get();
      const left = async (p: Person) => {
        const adapter = await adapterOf(kit);
        return {
          banned: (await userRow(kit, p.id))?.banned,
          sessions: await rowsOf(kit, "session", p.id),
          members: await rowsOf(kit, "member", p.id),
          teams: await rowsOf(kit, "teamMember", p.id),
          refresh: await adapter.count({
            model: "oauthRefreshToken",
            where: [
              { field: "userId", value: p.id },
              { field: "revoked", value: null },
            ],
          }),
          invitations: await adapter.count({
            model: "invitation",
            where: [
              { field: "inviterId", value: p.id },
              { field: "status", value: "pending" },
            ],
          }),
          key: kit.unlock.has(callerOf(p)),
        };
      };
      const removed = await linkedPerson(kit);
      const deprovisioned = await linkedPerson(kit);
      await removeMember(kit.deps, kit.users.admin, removed.id);
      expect((await deactivate(kit, deprovisioned)).status).toBe(200);
      const expected = {
        banned: true,
        sessions: 0,
        members: 0,
        teams: 0,
        refresh: 0,
        invitations: 0,
        key: false,
      };
      expect(await left(removed)).toEqual(expected);
      expect(await left(deprovisioned)).toEqual(expected);
    });

    it("reactivation brings the person back with the default role, no teams and no credentials", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect((await reactivate(kit, p)).status).toBe(200);
      expect(await userRow(kit, p.id)).toMatchObject({
        banned: false,
        banReason: null,
      });
      expect(await orgRoleOf(kit, p.email)).toBe("member");
      expect(await teamIdsOf(await adapterOf(kit), p.id)).toEqual([]);
      // Within the cookie cache's minute: the old session approves nothing.
      expect((await kit.request(p, "GET", "/api/me")).status).toBe(401);
      const authorized = await authorize(kit, p.client, p, CONNECT);
      const consent = await kit.request(p, "POST", "/api/auth/oauth2/consent", {
        accept: true,
        scope: CONNECT.join(" "),
        oauth_query: new URL(
          authorized.headers.get("location") ?? "",
          "http://x",
        ).search.slice(1),
      });
      expect(consent.status).toBe(401);
      expect((await approveDesktop(kit, p, desktopStart())).status).toBe(401);
      expect(
        (await auditOf(kit, "directory.added", p.id)).map((a) => a.data),
      ).toEqual([{ role: "member", by: "directory" }]);
      expect(await rowsOf(kit, "account", p.id)).toBe(0);
      expect(await passwordRefused(kit, p)).toBe("INVALID_EMAIL_OR_PASSWORD");

      const r = await samlLogin(kit, "n-back", p.email);
      expect(r.headers.get("location")).toBe("/");
      expect(sessionCookie(r)).toBeDefined();
      expect(await rowsOf(kit, "account", p.id)).toBe(1);
    });

    it("reactivation does not undo an administrator's removal", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      await removeMember(kit.deps, kit.users.admin, p.id);
      expect((await deactivate(kit, p)).status).toBe(200);
      expect((await reactivate(kit, p)).status).toBe(200);
      expect((await userRow(kit, p.id))?.banned).toBe(true);
      expect(await rowsOf(kit, "member", p.id)).toBe(0);
    });

    // Before any test that makes a second owner.
    it("the only owner is not deactivated", async () => {
      const kit = get();
      const owner = kit.users.owner;
      const owners = await (await adapterOf(kit)).findMany<{ userId: string }>({
        model: "member",
        where: [{ field: "role", value: "owner", operator: "contains" }],
      });
      // The kit is shared: a test before this one made a second owner.
      expect(owners.map((m) => m.userId)).toEqual([owner.id]);
      expect(
        (await samlLogin(kit, "n-owner", owner.email)).headers.get("location"),
      ).toBe("/");
      const pushed = await push(kit, owner.email, "n-owner");
      expect(pushed.status).toBe(201);
      const { id: scimId } = (await pushed.json()) as { id: string };
      const { dek } = await setupPersonal(kit, owner);
      await unlockAs(kit, owner, dek);

      for (const send of [
        () => scimRequest(kit, "PATCH", `/Users/${scimId}`, ENTRA),
        () =>
          scimRequest(
            kit,
            "PUT",
            `/Users/${scimId}`,
            userBody(owner.email, "n-owner", { active: false }),
          ),
        () => scimRequest(kit, "DELETE", `/Users/${scimId}`),
      ]) {
        const refusedBefore = (
          await auditOf(kit, "directory.refused", owner.id)
        ).length;
        const r = await send();
        expect(r.status).toBe(400);
        expect(await r.json()).toMatchObject({
          scimType: "mutability",
          detail: ONLY_OWNER,
        });
        expect((await userRow(kit, owner.id))?.banned).not.toBe(true);
        expect(await orgRoleOf(kit, owner.email)).toBe("owner");
        expect((await kit.request(owner, "GET", "/api/me")).status).toBe(200);
        expect(kit.unlock.has(callerOf(owner))).toBe(true);
        expect(await scimActive(kit, owner.id)).toBe(true);
        expect(await auditOf(kit, "directory.removed", owner.id)).toEqual([]);
        const refused = await auditOf(kit, "directory.refused", owner.id);
        expect(refused).toHaveLength(refusedBefore + 1);
        expect(refused.at(-1)?.data).toEqual({
          reason: "last-owner",
          by: "directory",
        });
      }
      expect(kit.log.text()).toContain("was refused");
    });

    it("one of two owners is deactivated, and returns with the default role", async () => {
      const kit = get();
      const p = await linkedPerson(kit, { role: "owner" });
      expect((await deactivate(kit, p)).status).toBe(200);
      await endedEverything(kit, p, "owner");
      expect((await reactivate(kit, p)).status).toBe(200);
      expect(await orgRoleOf(kit, p.email)).toBe("member");
    });

    it("a reused address with another directory id is refused until it is released", async () => {
      const kit = get();
      const p = await linkedPerson(kit, { externalId: "a1" });
      expect((await deactivate(kit, p)).status).toBe(200);
      const reuse = () => push(kit, p.email, "b2", { userName: "someone-b2" });
      for (const step of [
        async () => {},
        async () => {
          const deleted = await scimRequest(
            kit,
            "DELETE",
            `/Users/${p.scimId}`,
          );
          expect(deleted.status).toBe(204);
        },
      ]) {
        await step();
        const r = await reuse();
        expect(r.status).toBe(409);
        expect(await r.json()).toMatchObject({
          scimType: "uniqueness",
          detail:
            "This address belongs to a deactivated account with another directory id. An administrator must release the address first.",
        });
        expect(await countUsersWithEmail(kit, p.email)).toBe(1);
      }
      const release = (caller: TestUser) =>
        kit.request(caller, "POST", `/api/admin/users/${p.id}/release-address`);
      // An editor is told the route is not there.
      expect((await release(kit.users.alice)).status).toBe(404);
      expect((await userRow(kit, p.id))?.email).toBe(p.email);
      expect((await release(kit.users.admin)).status).toBe(204);
      expect(
        (await auditOf(kit, "directory.released", p.id)).map((a) => a.actorId),
      ).toEqual([kit.users.admin.id]);
      // Released once: not offered again, and a second release is not found.
      const { removed } = await membersPage(kit);
      expect(removed.find((r) => r.id === p.id)?.byDirectory).toBe(false);
      expect((await release(kit.users.admin)).status).toBe(404);
      expect(await auditOf(kit, "directory.released", p.id)).toHaveLength(1);

      const again = await reuse();
      expect(again.status).toBe(201);
      const fresh = await findUser(kit, p.email);
      expect(fresh?.id).toBeDefined();
      expect(fresh?.id).not.toBe(p.id);
      expect((await userRow(kit, p.id))?.banned).toBe(true);
      expect(await personalRows(kit, p.id)).toEqual({ notes: 1, keys: 1 });
    });

    it("releasing an address deletes the directory's record of it", async () => {
      const kit = get();
      const p = await linkedPerson(kit);
      expect((await deactivate(kit, p)).status).toBe(200);
      const released = await kit.request(
        kit.users.admin,
        "POST",
        `/api/admin/users/${p.id}/release-address`,
      );
      expect(released.status).toBe(204);
      expect(await rowsOf(kit, "scimUser", p.id)).toBe(0);
      expect((await userRow(kit, p.id))?.banned).toBe(true);
      // The same userName the old record held.
      expect((await push(kit, p.email, "x-successor")).status).toBe(201);
    });

    it("a release renames an account named by its address, in any case", async () => {
      const kit = get();
      // The plugin lowercases a userName it takes as the address and the name,
      // so a mixed-case name comes from name.formatted. No displayName in either.
      for (const [email, extra, name] of [
        [
          "named-by-address@example.com",
          { emails: undefined },
          "named-by-address@example.com",
        ],
        [
          "mixed-case@example.com",
          {
            userName: "Mixed-Case@Example.com",
            emails: undefined,
            name: { formatted: "Mixed-Case@Example.com" },
          },
          "Mixed-Case@Example.com",
        ],
      ] as const) {
        const pushed = await push(kit, email, `x-${email}`, extra);
        expect(pushed.status).toBe(201);
        const { id: scimId } = (await pushed.json()) as { id: string };
        const user = await findUser(kit, email);
        if (user === null) throw new Error("test: no pushed user");
        expect(user.name).toBe(name);
        expect(
          (await scimRequest(kit, "PATCH", `/Users/${scimId}`, ENTRA)).status,
        ).toBe(200);
        const r = await kit.request(
          kit.users.admin,
          "POST",
          `/api/admin/users/${user.id}/release-address`,
        );
        expect(r.status).toBe(204);
        const after = await (await adapterOf(kit)).findOne<{ name: string }>({
          model: "user",
          where: [{ field: "id", value: user.id }],
        });
        expect({ email, name: after?.name }).toEqual({
          email,
          name: "Released account",
        });
      }
    });

    it("an address is released only for a person the directory deactivated", async () => {
      const kit = get();
      const member = await newMember(kit, "member");
      const removed = await newMember(kit, "member");
      await removeMember(kit.deps, kit.users.admin, removed.id);
      for (const p of [member, removed]) {
        const r = await kit.request(
          kit.users.admin,
          "POST",
          `/api/admin/users/${p.id}/release-address`,
        );
        expect(r.status).toBe(404);
        expect((await userRow(kit, p.id))?.email).toBe(p.email);
      }
    });

    it("a callback outside a SCIM request is refused", async () => {
      const kit = get();
      const email = "outside-scim@example.com";
      const r = await kit.deps.auth.handler(
        new Request(`${kit.deps.config.publicUrl}/api/auth/scim/v2/Users`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${TOKENS[0]}`,
            "content-type": "application/scim+json",
            "x-real-ip": "203.0.113.251",
          },
          body: JSON.stringify(userBody(email, "x-outside-scim")),
        }),
      );
      expect(r.status).toBe(500);
      expect(await countUsersWithEmail(kit, email)).toBe(0);
    });
  },
  { config, withMail: true },
);

// Its own kit: the setup owner is deactivated here.
forEachServerEngine(
  "the setup owner and the directory",
  (get) => {
    it("the setup owner, deactivated and reactivated, signs in through the paired provider as a member", async () => {
      const kit = get();
      const owner = kit.users.owner;
      const globalRole = async () =>
        (
          await (
            await adapterOf(kit)
          ).findOne<{ role: string | null }>({
            model: "user",
            where: [{ field: "id", value: owner.id }],
          })
        )?.role;
      expect(await globalRole()).toBe("admin");
      await newMember(kit, "owner");
      expect(
        (await samlLogin(kit, "n-setup-owner", owner.email)).headers.get(
          "location",
        ),
      ).toBe("/");
      const pushed = await push(kit, owner.email, "n-setup-owner");
      expect(pushed.status).toBe(201);
      const { id: scimId } = (await pushed.json()) as { id: string };
      expect(
        (await scimRequest(kit, "PATCH", `/Users/${scimId}`, ENTRA)).status,
      ).toBe(200);
      expect(await globalRole()).toBe("user");
      expect(
        (
          await scimRequest(
            kit,
            "PATCH",
            `/Users/${scimId}`,
            patchOp([{ op: "replace", path: "active", value: true }]),
          )
        ).status,
      ).toBe(200);
      const r = await samlLogin(kit, "n-setup-owner", owner.email);
      expect(r.headers.get("location")).toBe("/");
      expect(sessionCookie(r)).toBeDefined();
      expect(await orgRoleOf(kit, owner.email)).toBe("member");
    });
  },
  { config },
);

forEachServerEngine(
  "two owners the directory deactivates at once",
  (get) => {
    it("two owners deactivated at once leave one owner", async (t) => {
      const kit = get();
      // PostgreSQL only: on PGlite one connection runs them one after the other.
      if (kit.deps.config.engine !== "postgres") t.skip();
      const owner = kit.users.owner;
      expect(
        (await samlLogin(kit, "n-first-owner", owner.email)).headers.get(
          "location",
        ),
      ).toBe("/");
      const first = await push(kit, owner.email, "n-first-owner");
      expect(first.status).toBe(201);
      const { id: firstId } = (await first.json()) as { id: string };
      const second = await linkedPerson(kit, { role: "owner" });

      const statuses = (
        await Promise.all([
          scimRequest(kit, "PATCH", `/Users/${firstId}`, ENTRA),
          deactivate(kit, second),
        ])
      ).map((r) => r.status);
      expect(statuses.sort()).toEqual([200, 400]);
      const owners = await (await adapterOf(kit)).findMany<{ role: string }>({
        model: "member",
        where: [{ field: "role", value: "owner", operator: "contains" }],
      });
      expect(owners).toHaveLength(1);
    });
  },
  { config },
);

import { sweepSchedules, withSystem } from "@aios/core";
import { asOwner, sql } from "@aios/core/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { listConnections } from "../connector/grants.js";
import {
  auditRows,
  findUser,
  forEachServerEngine,
  type Kit,
  newMember,
  orgRoleOf,
  scheduleRows,
  seedSchedule,
  serverHasFolderKey,
  setupFolder,
  signIn,
} from "../testing/kit.js";
import { connect, refresh, testClient } from "../testing/oauth.js";
import { adminResetPassword, removeMember } from "./membership.js";

const CONNECT = ["notes:org:read", "offline_access"];

const noSession = async (kit: Kit, headers: Headers) =>
  (await kit.auth.api.getSession({
    headers,
    query: { disableCookieCache: true },
  })) === null;

const teamRowsOf = async (kit: Kit, userId: string) =>
  (await kit.auth.$context).adapter.count({
    model: "teamMember",
    where: [{ field: "userId", value: userId }],
  });

forEachServerEngine("member removal and administrator reset", (get) => {
  it("a removed member's session stops working at once", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(await noSession(kit, m.headers)).toBe(true);
  });

  it("removal drops the member's key", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(kit.keyBus.droppedUsers).toContain(m.id);
  });

  it("a removed member is banned and cannot sign in", async () => {
    const kit = get();
    const m = await newMember(kit, "editor");
    await removeMember(kit.deps, kit.users.owner, m.id);
    const user = (await findUser(kit, m.email)) as { banned?: boolean } | null;
    expect(user?.banned).toBe(true);
    await expect(
      kit.auth.api.signInEmail({
        body: { email: m.email, password: m.password },
      }),
    ).rejects.toThrow();
  });

  it("removal deletes the member's team memberships", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    for (const teamId of [kit.teams.t1, kit.teams.t2]) {
      await kit.auth.api.addTeamMember({
        body: { teamId, userId: m.id },
        headers: kit.users.admin.headers,
      });
    }
    expect(await teamRowsOf(kit, m.id)).toBe(2);
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(await teamRowsOf(kit, m.id)).toBe(0);
    expect(await orgRoleOf(kit, m.email)).toBeNull();
  });

  it("removal is audited with the caller as actor", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await removeMember(kit.deps, kit.users.admin, m.id);
    const rows = auditRows(kit, "member.removed").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(kit.users.admin.id);
    expect(JSON.stringify(rows[0])).not.toContain(m.email);
  });

  it("a member cannot remove another member", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    for (const caller of [kit.users.bob, kit.users.alice]) {
      await expect(removeMember(kit.deps, caller, m.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(await orgRoleOf(kit, m.email)).toBe("member");
  });

  it("the last owner cannot be removed", async () => {
    const kit = get();
    await expect(
      removeMember(kit.deps, kit.users.owner, kit.users.owner.id),
    ).rejects.toMatchObject({ code: "LAST_OWNER" });
    expect(await orgRoleOf(kit, kit.users.owner.email)).toBe("owner");
  });

  it("an administrator cannot remove an owner", async () => {
    const kit = get();
    await expect(
      removeMember(kit.deps, kit.users.admin, kit.users.owner.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const second = await newMember(kit, "owner");
    await expect(
      removeMember(kit.deps, kit.users.admin, second.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await orgRoleOf(kit, second.email)).toBe("owner");
  });

  it("an owner can remove another owner", async () => {
    const kit = get();
    const second = await newMember(kit, "owner");
    await removeMember(kit.deps, kit.users.owner, second.id);
    expect(await orgRoleOf(kit, second.email)).toBeNull();
  });

  it("a caller cannot remove themselves", async () => {
    const kit = get();
    const a = await newMember(kit, "admin");
    await expect(removeMember(kit.deps, a, a.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await orgRoleOf(kit, a.email)).toBe("admin");
  });

  it("removing a user who is not a member is not found", async () => {
    const kit = get();
    await expect(
      removeMember(kit.deps, kit.users.admin, kit.users.mallory.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an administrator reset signs the user out, forces a password change, and drops the key", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const { temporaryPassword } = await adminResetPassword(
      kit.deps,
      kit.users.admin,
      m.id,
    );
    expect(temporaryPassword).toHaveLength(20);
    expect(await noSession(kit, m.headers)).toBe(true);
    expect((await findUser(kit, m.email))?.mustChangePassword).toBe(true);
    expect(kit.keyBus.droppedUsers).toContain(m.id);
    const fresh = await signIn(kit, m.email, temporaryPassword);
    expect(await noSession(kit, fresh)).toBe(false);
    await expect(
      kit.auth.api.signInEmail({
        body: { email: m.email, password: m.password },
      }),
    ).rejects.toThrow();
  });

  it("an administrator reset ends a session the cookie cache still carries", async () => {
    const kit = get();
    // Signed in after the member row was made, with the cache cookie kept.
    const m = await newMember(kit, "member");
    expect((await kit.request(m, "GET", "/api/me")).status).toBe(200);
    const r = await kit.request(
      kit.users.admin,
      "POST",
      `/api/admin/users/${m.id}/reset-password`,
    );
    expect(r.status).toBe(200);
    expect((await kit.request(m, "GET", "/api/me")).status).toBe(401);
  });

  it("a reset is audited and the temporary password is not logged", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const { temporaryPassword } = await adminResetPassword(
      kit.deps,
      kit.users.owner,
      m.id,
    );
    const rows = auditRows(kit, "admin.password-reset").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(kit.users.owner.id);
    expect(kit.log.text()).not.toContain(temporaryPassword);
  });

  it("removing a member ends their connections", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const client = testClient(kit);
    const { refreshToken } = await connect(kit, client, m, CONNECT);
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect((await refresh(kit, client, refreshToken ?? "")).status).toBe(400);
    expect(await listConnections(kit.deps, m.id)).toEqual([]);
    const rows = auditRows(kit, "connector.disconnected").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(kit.users.admin.id);
    expect(rows[0]?.data).toEqual({ by: "removal", count: 1 });
  });

  it("removing a member, by an administrator, deletes their schedules, answers and key", async () => {
    const kit = get();
    const [m, stays] = [
      await newMember(kit, "member"),
      await newMember(kit, "member"),
    ];
    for (const who of [m, stays]) await seedSchedule(kit, who);
    expect(await scheduleRows(kit, m.id)).toEqual([1, 1, 1]);
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(await scheduleRows(kit, m.id)).toEqual([0, 0, 0]);
    expect(await scheduleRows(kit, stays.id)).toEqual([1, 1, 1]);
  });

  it("removing a member, by an administrator, deletes the server's copy of their folder key", async () => {
    const kit = get();
    const [m, stays] = [
      await newMember(kit, "member"),
      await newMember(kit, "member"),
    ];
    for (const who of [m, stays]) await setupFolder(kit, who);
    expect(await serverHasFolderKey(kit, m.id)).toBe(true);
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(await serverHasFolderKey(kit, m.id)).toBe(false);
    expect(await serverHasFolderKey(kit, stays.id)).toBe(true);
  });

  it("a failed clear is made good by the next sweep", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await seedSchedule(kit, m);
    await asOwner(
      kit.deps.db,
      sql`revoke execute on function app.schedules_clear(text) from aios_app`,
    );
    const grant = () =>
      asOwner(
        kit.deps.db,
        sql`grant execute on function app.schedules_clear(text) to aios_app`,
      );
    onTestFinished(async () => {
      await grant();
    });
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(await orgRoleOf(kit, m.email)).toBeNull();
    expect(
      auditRows(kit, "member.removed").filter((r) => r.subjectId === m.id),
    ).toHaveLength(1);
    expect(await scheduleRows(kit, m.id)).toEqual([1, 1, 1]);
    expect(kit.log.lines).toContainEqual(
      expect.stringMatching(
        /^schedules: the schedules of a person who left were not deleted: \w+$/,
      ),
    );
    await withSystem(kit.deps.db, (trx) =>
      sweepSchedules(trx, kit.clock.now()),
    );
    expect(await scheduleRows(kit, m.id)).toEqual([0, 0, 0]);
  });

  it("schedules go also when the custodians' shares could not be deleted", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await seedSchedule(kit, m);
    const { db } = kit.deps;
    await asOwner(
      db,
      sql`alter function app.escrow_clear(text, text) rename to escrow_clear_away`,
    );
    onTestFinished(async () => {
      await asOwner(
        db,
        sql`alter function app.escrow_clear_away(text, text) rename to escrow_clear`,
      );
    });
    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(kit.log.lines).toContain(
      "escrow: the shares of a person who left were not deleted",
    );
    expect(await scheduleRows(kit, m.id)).toEqual([0, 0, 0]);
  });

  it("an administrator reset ends the user's connections", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const client = testClient(kit);
    const { refreshToken } = await connect(kit, client, m, CONNECT);
    await adminResetPassword(kit.deps, kit.users.admin, m.id);
    expect((await refresh(kit, client, refreshToken ?? "")).status).toBe(400);
    expect(await listConnections(kit.deps, m.id)).toEqual([]);
    const rows = auditRows(kit, "connector.disconnected").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(kit.users.admin.id);
    expect(rows[0]?.data).toEqual({ by: "reset", count: 1 });
  });

  it("an organization admin without the global admin role can remove and reset", async () => {
    const kit = get();
    const a = await newMember(kit, "admin");
    const m1 = await newMember(kit, "member");
    const m2 = await newMember(kit, "member");
    await removeMember(kit.deps, a, m1.id);
    expect(await orgRoleOf(kit, m1.email)).toBeNull();
    const { temporaryPassword } = await adminResetPassword(kit.deps, a, m2.id);
    await signIn(kit, m2.email, temporaryPassword);
  });

  it("a member cannot reset a password", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    for (const caller of [kit.users.bob, kit.users.alice]) {
      await expect(
        adminResetPassword(kit.deps, caller, m.id),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await noSession(kit, m.headers)).toBe(false);
  });

  it("an administrator cannot reset an owner's password", async () => {
    const kit = get();
    await expect(
      adminResetPassword(kit.deps, kit.users.admin, kit.users.owner.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await noSession(kit, kit.users.owner.headers)).toBe(false);
  });

  it("a caller cannot reset their own password", async () => {
    const kit = get();
    const a = await newMember(kit, "admin");
    await expect(adminResetPassword(kit.deps, a, a.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await noSession(kit, a.headers)).toBe(false);
  });

  it("a user with no password cannot be given one", async () => {
    const kit = get();
    const { user } = await kit.auth.api.createUser({
      body: { email: "sso-only@example.com", name: "sso only" },
    });
    await kit.auth.api.addMember({
      body: {
        userId: user.id,
        role: "member",
        organizationId: kit.organizationId,
      },
    });
    await expect(
      adminResetPassword(kit.deps, kit.users.admin, user.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("resetting a user who is not a member is not found", async () => {
    const kit = get();
    await expect(
      adminResetPassword(kit.deps, kit.users.admin, kit.users.mallory.id),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("adding a team member is audited with the team id", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await kit.auth.api.addTeamMember({
      body: { teamId: kit.teams.t1, userId: m.id },
      headers: kit.users.admin.headers,
    });
    const rows = auditRows(kit, "team.member-added").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data.teamId).toBe(kit.teams.t1);
    expect(rows[0]?.actorId).toBe(kit.users.admin.id);
  });

  it("removing a team member is audited with the team id", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await kit.auth.api.addTeamMember({
      body: { teamId: kit.teams.t2, userId: m.id },
      headers: kit.users.admin.headers,
    });
    await kit.auth.api.removeTeamMember({
      body: { teamId: kit.teams.t2, userId: m.id },
      headers: kit.users.owner.headers,
    });
    const rows = auditRows(kit, "team.member-removed").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toEqual({ teamId: kit.teams.t2 });
    expect(rows[0]?.actorId).toBe(kit.users.owner.id);
  });

  it("changing a role is audited with the old and new role", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await kit.auth.api.updateMemberRole({
      body: { memberId: m.memberId, role: "editor" },
      headers: kit.users.admin.headers,
    });
    const rows = auditRows(kit, "member.role-changed").filter(
      (r) => r.subjectId === m.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toEqual({ oldRole: "member", newRole: "editor" });
    expect(rows[0]?.actorId).toBe(kit.users.admin.id);
  });

  it("a refused role change is not audited", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    await expect(
      kit.auth.api.updateMemberRole({
        body: { memberId: m.memberId, role: "editor" },
        headers: kit.users.bob.headers,
      }),
    ).rejects.toMatchObject({
      body: { code: "YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER" },
    });
    expect(
      auditRows(kit, "member.role-changed").filter((r) => r.subjectId === m.id),
    ).toHaveLength(0);
  });

  it("a member cannot add themselves to a team", async () => {
    const kit = get();
    await expect(
      kit.auth.api.addTeamMember({
        body: { teamId: kit.teams.t1, userId: kit.users.bob.id },
        headers: kit.users.bob.headers,
      }),
    ).rejects.toMatchObject({
      body: { code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_TEAM_MEMBER" },
    });
    expect(
      auditRows(kit, "team.member-added").filter(
        (r) =>
          r.subjectId === kit.users.bob.id && r.data.teamId === kit.teams.t1,
      ),
    ).toHaveLength(0);
  });

  it("an administrator cannot demote a peer administrator, so cannot reset them after", async () => {
    const kit = get();
    const caller = await newMember(kit, "admin");
    const peer = await newMember(kit, "admin");
    await expect(
      kit.auth.api.updateMemberRole({
        body: { memberId: peer.memberId, role: "member" },
        headers: caller.headers,
      }),
    ).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await orgRoleOf(kit, peer.email)).toBe("admin");
    await expect(
      adminResetPassword(kit.deps, caller, peer.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(
      auditRows(kit, "member.role-changed").filter(
        (r) => r.subjectId === peer.id,
      ),
    ).toHaveLength(0);
  });

  it("an administrator cannot change the role of a member who holds the global admin role", async () => {
    const kit = get();
    const caller = await newMember(kit, "admin");
    const target = await newMember(kit, "member", true);
    await expect(
      kit.auth.api.updateMemberRole({
        body: { memberId: target.memberId, role: "editor" },
        headers: caller.headers,
      }),
    ).rejects.toMatchObject({ status: "FORBIDDEN" });
    expect(await orgRoleOf(kit, target.email)).toBe("member");
    expect(
      auditRows(kit, "member.role-changed").filter(
        (r) => r.subjectId === target.id,
      ),
    ).toHaveLength(0);
  });

  it("an owner can change a peer administrator's role and a global administrator's", async () => {
    const kit = get();
    const peer = await newMember(kit, "admin");
    const globalAdmin = await newMember(kit, "member", true);
    for (const [m, role] of [
      [peer, "member"],
      [globalAdmin, "editor"],
    ] as const) {
      await kit.auth.api.updateMemberRole({
        body: { memberId: m.memberId, role },
        headers: kit.users.owner.headers,
      });
      expect(await orgRoleOf(kit, m.email)).toBe(role);
    }
  });

  it("an administrator can still change a member to editor and to admin", async () => {
    const kit = get();
    const caller = await newMember(kit, "admin");
    const m = await newMember(kit, "member");
    for (const role of ["editor", "admin"] as const) {
      await kit.auth.api.updateMemberRole({
        body: { memberId: m.memberId, role },
        headers: caller.headers,
      });
      expect(await orgRoleOf(kit, m.email)).toBe(role);
    }
  });

  it("an administrator cannot raise a member to owner, and an editor or member cannot change any role", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const attempts: [Headers, string][] = [
      [kit.users.admin.headers, "owner"],
      [kit.users.alice.headers, "editor"],
      [kit.users.alice.headers, "admin"],
      [kit.users.bob.headers, "editor"],
      [kit.users.bob.headers, "owner"],
    ];
    for (const [headers, role] of attempts) {
      await expect(
        kit.auth.api.updateMemberRole({
          body: { memberId: m.memberId, role },
          headers,
        }),
      ).rejects.toMatchObject({
        body: { code: "YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER" },
      });
    }
    expect(await orgRoleOf(kit, m.email)).toBe("member");
  });

  it("deleting the organization is refused", async () => {
    const kit = get();
    await expect(
      kit.auth.api.deleteOrganization({
        body: { organizationId: kit.organizationId },
        headers: kit.users.owner.headers,
      }),
    ).rejects.toMatchObject({
      body: { code: "ORGANIZATION_DELETION_DISABLED" },
    });
    const org = await (await kit.auth.$context).adapter.findOne({
      model: "organization",
      where: [{ field: "id", value: kit.organizationId }],
    });
    expect(org).not.toBeNull();
  });

  const wrappers = [
    ["removeMember", removeMember],
    ["adminResetPassword", adminResetPassword],
  ] as const;

  for (const [name, wrapper] of wrappers) {
    it(`${name}: an administrator cannot act on a peer administrator`, async () => {
      const kit = get();
      const a = await newMember(kit, "admin");
      const peer = await newMember(kit, "admin");
      await expect(wrapper(kit.deps, a, peer.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await noSession(kit, peer.headers)).toBe(false);
      expect(await orgRoleOf(kit, peer.email)).toBe("admin");
    });

    it(`${name}: an administrator cannot act on a member who holds the global admin role`, async () => {
      const kit = get();
      const a = await newMember(kit, "admin");
      const m = await newMember(kit, "member", true);
      await expect(wrapper(kit.deps, a, m.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await noSession(kit, m.headers)).toBe(false);
      expect(await orgRoleOf(kit, m.email)).toBe("member");
    });

    it(`${name}: an owner can act on an administrator and on a global admin`, async () => {
      const kit = get();
      for (const target of [
        await newMember(kit, "admin"),
        await newMember(kit, "member", true),
      ]) {
        await wrapper(kit.deps, kit.users.owner, target.id);
        expect(await noSession(kit, target.headers)).toBe(true);
      }
    });

    it(`${name}: an administrator can act on a member and an editor`, async () => {
      const kit = get();
      const a = await newMember(kit, "admin");
      for (const target of [
        await newMember(kit, "member"),
        await newMember(kit, "editor"),
      ]) {
        await wrapper(kit.deps, a, target.id);
        expect(await noSession(kit, target.headers)).toBe(true);
      }
    });
  }

  it("an administrator cannot reach the owner through another administrator's password", async () => {
    const kit = get();
    const a = await newMember(kit, "admin");
    // kit.users.admin is an organization admin who also holds the global admin role.
    await expect(
      adminResetPassword(kit.deps, a, kit.users.admin.id),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      signIn(kit, kit.users.admin.email, "not-the-password-1"),
    ).rejects.toThrow();
    // The step the chain needed next is still refused for the admin's own session.
    await expect(
      kit.auth.api.setUserPassword({
        body: { userId: kit.users.owner.id, newPassword: "taken-over-pass-1" },
        headers: a.headers,
      }),
    ).rejects.toMatchObject({
      body: { code: "YOU_ARE_NOT_ALLOWED_TO_SET_USERS_PASSWORD" },
    });
    expect(await noSession(kit, kit.users.admin.headers)).toBe(false);
    await signIn(kit, kit.users.owner.email, kit.users.owner.password);
  });

  it("a removal that fails at Better Auth leaves a banned member, and a retry completes", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    const spy = vi
      .spyOn(kit.auth.api, "removeMember")
      .mockRejectedValueOnce(new Error("test: removeMember failed"));
    try {
      await expect(
        removeMember(kit.deps, kit.users.admin, m.id),
      ).rejects.toThrow("test: removeMember failed");
    } finally {
      spy.mockRestore();
    }
    const user = (await findUser(kit, m.email)) as { banned?: boolean } | null;
    expect(user?.banned).toBe(true);
    expect(await noSession(kit, m.headers)).toBe(true);
    expect(kit.keyBus.droppedUsers).toContain(m.id);
    expect(await orgRoleOf(kit, m.email)).toBe("member");
    expect(
      auditRows(kit, "member.removed").filter((r) => r.subjectId === m.id),
    ).toHaveLength(0);

    await removeMember(kit.deps, kit.users.admin, m.id);
    expect(await orgRoleOf(kit, m.email)).toBeNull();
    expect(
      auditRows(kit, "member.removed").filter((r) => r.subjectId === m.id),
    ).toHaveLength(1);
  });
});

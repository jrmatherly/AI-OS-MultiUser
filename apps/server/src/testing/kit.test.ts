import { expect, it } from "vitest";
import {
  countUsers,
  countUsersWithEmail,
  expireInvitation,
  forEachServerEngine,
  orgRoleOf,
  signIn,
} from "./kit.js";

forEachServerEngine("server test kit", (get) => {
  it("the kit seeds six users with the stated roles and teams", async () => {
    const kit = get();
    const { owner, admin, alice, bob, carol, mallory } = kit.users;
    const { t1, t2 } = kit.teams;
    const all = [owner, admin, alice, bob, carol, mallory];
    expect(await Promise.all(all.map((u) => orgRoleOf(kit, u.email)))).toEqual([
      "owner",
      "admin",
      "editor",
      "member",
      "member",
      null,
    ]);
    expect(all.map((u) => u.actor.teamIds)).toEqual([
      [],
      [],
      [t1],
      [t2],
      [t1],
      [],
    ]);
  });

  it("each user's headers return that user's session", async () => {
    const kit = get();
    for (const u of Object.values(kit.users)) {
      const s = await kit.auth.api.getSession({ headers: u.headers });
      expect(s?.user.id).toBe(u.id);
    }
  });

  it("signIn returns a session with a different id", async () => {
    const kit = get();
    const { alice } = kit.users;
    const s = await kit.auth.api.getSession({
      headers: await signIn(kit, alice.email, alice.password),
    });
    expect(s?.user.id).toBe(alice.id);
    expect(s?.session.id).not.toBe(alice.actor.sessionId);
    const first = await kit.auth.api.getSession({ headers: alice.headers });
    expect(first?.user.id).toBe(alice.id);
    expect(first?.session.id).toBe(alice.actor.sessionId);
  });

  it("expireInvitation makes an invitation unusable", async () => {
    const kit = get();
    const { admin, mallory } = kit.users;
    const invitation = await kit.auth.api.createInvitation({
      body: {
        email: mallory.email,
        role: "member",
        organizationId: kit.organizationId,
      },
      headers: admin.headers,
    });
    await expireInvitation(kit, invitation.id);
    await expect(
      kit.auth.api.acceptInvitation({
        body: { invitationId: invitation.id },
        headers: mallory.headers,
      }),
    ).rejects.toMatchObject({ body: { code: "INVITATION_NOT_FOUND" } });
  });
});

// Both suites create the same email. A shared database would refuse the second
// or count two, so each counting one proves neither sees the other's user.
for (const suite of ["first", "second"]) {
  forEachServerEngine(`kit isolation, ${suite} suite`, (get) => {
    it("a user made here is the only one with its email", async () => {
      const kit = get();
      await kit.auth.api.createUser({
        body: {
          email: "isolated@example.com",
          password: "isolated-pass1",
          name: "isolated",
        },
      });
      expect(await countUsersWithEmail(kit, "isolated@example.com")).toBe(1);
      expect(await countUsers(kit)).toBe(7);
    });
  });
}

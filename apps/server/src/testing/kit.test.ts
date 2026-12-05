import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collect, localSandbox } from "./assistant.js";
import {
  countUsers,
  countUsersWithEmail,
  expireInvitation,
  forEachServerEngine,
  orgRoleOf,
  signIn,
} from "./kit.js";
import { startFakeModel } from "./model.js";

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

it("the local sandbox writes placed files where claude can read them, and a second place replaces the folder", async () => {
  const model = await startFakeModel([]);
  const runtime = localSandbox(model);
  const sandbox = await runtime.start("u1");
  try {
    const d1 = await sandbox.place("d1", { "a/b.md": "x" });
    expect(readFileSync(join(d1, "a/b.md"), "utf8")).toBe("x");
    expect(await sandbox.place("d1", { "c.md": "y" })).toBe(d1);
    expect(existsSync(join(d1, "a/b.md"))).toBe(false);
    expect(readFileSync(join(d1, "c.md"), "utf8")).toBe("y");
    const d2 = await sandbox.place("d2", { "e.md": "z" });
    expect(existsSync(d1)).toBe(false);
    expect(readFileSync(join(d2, "e.md"), "utf8")).toBe("z");
    expect(runtime.placed).toEqual([
      { userId: "u1", name: "d1", dir: d1, files: { "a/b.md": "x" } },
      { userId: "u1", name: "d1", dir: d1, files: { "c.md": "y" } },
      { userId: "u1", name: "d2", dir: d2, files: { "e.md": "z" } },
    ]);
    expect(runtime.roots).toHaveLength(1);
    const [root] = runtime.roots;
    expect(root?.userId).toBe("u1");
    expect(existsSync(root?.home ?? "")).toBe(true);
    expect(existsSync(root?.work ?? "")).toBe(true);
    expect(await collect(sandbox.log(new AbortController().signal))).toEqual(
      [],
    );
  } finally {
    await sandbox.stop();
    await model.close();
  }
});

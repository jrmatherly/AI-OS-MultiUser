import { expect, it } from "vitest";
import { removeMember } from "../../auth/membership.js";
import { forEachServerEngine, type Kit, newMember } from "../../testing/kit.js";

type People = {
  members: {
    id: string;
    name: string;
    email: string;
    role: string;
    teamIds: string[];
  }[];
  removed: { id: string; name: string; email: string }[];
};

const people = async (kit: Kit) => {
  const r = await kit.request(kit.users.admin, "GET", "/api/admin/members");
  expect(r.status).toBe(200);
  // It carries every member's and removed person's email.
  expect(r.headers.get("cache-control")).toBe("no-store");
  return (await r.json()) as People;
};

forEachServerEngine("the administrators' member list", (get) => {
  it("lists the members with their roles and teams", async () => {
    const kit = get();
    const { members } = await people(kit);
    const { alice, bob, carol, owner, admin } = kit.users;
    expect(members).toEqual(
      expect.arrayContaining([
        {
          id: owner.id,
          name: "owner",
          email: owner.email,
          role: "owner",
          teamIds: [],
          directory: false,
        },
        {
          id: admin.id,
          name: "admin",
          email: admin.email,
          role: "admin",
          teamIds: [],
          directory: false,
        },
        {
          id: alice.id,
          name: "alice",
          email: alice.email,
          role: "editor",
          teamIds: [kit.teams.t1],
          directory: false,
        },
        {
          id: bob.id,
          name: "bob",
          email: bob.email,
          role: "member",
          teamIds: [kit.teams.t2],
          directory: false,
        },
        {
          id: carol.id,
          name: "carol",
          email: carol.email,
          role: "member",
          teamIds: [kit.teams.t1],
          directory: false,
        },
      ]),
    );
    // Never a member, so neither list.
    const ids = (p: People) => [...p.members, ...p.removed].map((m) => m.id);
    expect(ids(await people(kit))).not.toContain(kit.users.mallory.id);
  });

  it("a removed member moves to the removed list", async () => {
    const kit = get();
    const m = await newMember(kit, "member");
    expect((await people(kit)).members.map((x) => x.id)).toContain(m.id);
    await removeMember(kit.deps, kit.users.admin, m.id);
    const after = await people(kit);
    expect(after.members.map((x) => x.id)).not.toContain(m.id);
    expect(after.removed).toContainEqual({
      id: m.id,
      name: m.email.replace(/^fresh-(\d+)@.*/, "fresh $1"),
      email: m.email,
      directory: false,
      byDirectory: false,
    });
  });

  it("anyone else is told the route is not there", async () => {
    const kit = get();
    for (const user of [kit.users.alice, kit.users.bob, kit.users.mallory]) {
      const r = await kit.request(user, "GET", "/api/admin/members");
      expect(r.status).toBe(user === kit.users.mallory ? 403 : 404);
    }
    expect((await kit.request(null, "GET", "/api/admin/members")).status).toBe(
      401,
    );
  });
});

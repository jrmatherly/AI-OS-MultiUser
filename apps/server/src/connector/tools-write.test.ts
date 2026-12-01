import { getNote, listNotes, listRevisions, withUser } from "@aios/core";
import { beforeAll, expect, it } from "vitest";
import {
  forEachServerEngine,
  type Kit,
  type TestUser,
} from "../testing/kit.js";
import { callTool } from "../testing/mcp.js";
import { connect, testClient } from "../testing/oauth.js";

const ORG = "notes:org:read";
const TEAM = "notes:team:read";
const WRITE = "notes:write";
const MIB = 1_048_576;

const tokenFor = async (kit: Kit, user: TestUser, scopes: string[]) =>
  (await connect(kit, testClient(kit), user, scopes)).accessToken;

forEachServerEngine("the connector's write tools", (get) => {
  // Alice is an editor in t1, bob a member in t2.
  let aliceAll: string;
  let aliceRead: string;
  let aliceOrgWrite: string;
  let bobAll: string;
  let t1Note: string;

  const as = <T>(user: TestUser, fn: Parameters<typeof withUser<T>>[2]) =>
    withUser(get().deps.db, user.id, fn);

  const pathsIn = async (
    target: { scope: "org" } | { scope: "team"; teamId: string },
  ) =>
    (
      await as(get().users.alice, (trx) =>
        listNotes(trx, get().users.alice.actor, target),
      )
    ).map((n) => n.path);

  const create = (token: string, args: Record<string, unknown>) =>
    callTool(get(), token, "create_note", {
      title: "Title",
      body: "text",
      ...args,
    });

  beforeAll(async () => {
    const { users } = get();
    aliceAll = await tokenFor(get(), users.alice, [ORG, TEAM, WRITE]);
    aliceRead = await tokenFor(get(), users.alice, [ORG, TEAM]);
    aliceOrgWrite = await tokenFor(get(), users.alice, [ORG, WRITE]);
    bobAll = await tokenFor(get(), users.bob, [ORG, TEAM, WRITE]);
    const r = await create(aliceAll, {
      scope: "team",
      teamId: get().teams.t1,
      path: "t1.md",
      title: "Secret title",
    });
    t1Note = (r.structured as { id: string }).id;
  });

  it("create_note in the caller's team succeeds and records the client", async () => {
    const { users, teams } = get();
    const r = await create(aliceAll, {
      scope: "team",
      teamId: teams.t1,
      path: "made.md",
      title: "Made",
    });
    expect(r.isError).toBe(false);
    const made = r.structured as Record<string, unknown>;
    expect(made).toEqual({
      id: made.id,
      path: "made.md",
      title: "Made",
      revision: 1,
    });
    const revisions = await as(users.alice, (trx) =>
      listRevisions(trx, users.alice.actor, String(made.id)),
    );
    expect(revisions.map((v) => v.client)).toEqual([
      testClient(get()).clientId,
    ]);
  });

  it("create_note without the write scope is refused", async () => {
    const r = await create(aliceRead, {
      scope: "team",
      teamId: get().teams.t1,
      path: "unwritten.md",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      "This connection may not change notes. Reconnect and approve that permission.",
    );
    expect(
      await pathsIn({ scope: "team", teamId: get().teams.t1 }),
    ).not.toContain("unwritten.md");
  });

  it("update_note without the write scope is refused and leaves the note", async () => {
    const r = await callTool(get(), aliceRead, "update_note", {
      id: t1Note,
      baseRevision: 1,
      body: "unwritten",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      "This connection may not change notes. Reconnect and approve that permission.",
    );
    const note = await as(get().users.alice, (trx) =>
      getNote(trx, get().users.alice.actor, t1Note),
    );
    expect(note.body).not.toBe("unwritten");
  });

  it("bob, a member and not an editor, cannot update an organization note", async () => {
    const made = (
      await create(aliceAll, { scope: "org", path: "bob-update.md" })
    ).structured as { id: string };
    const r = await callTool(get(), bobAll, "update_note", {
      id: made.id,
      baseRevision: 1,
      body: "bob was here",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("You may read this note but not change it.");
    const note = await as(get().users.alice, (trx) =>
      getNote(trx, get().users.alice.actor, made.id),
    );
    expect([note.revision, note.body]).toEqual([1, "text"]);
  });

  it("bob, a member and not an editor, cannot create an organization note", async () => {
    const r = await create(bobAll, { scope: "org", path: "bob-org.md" });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("You may read this note but not change it.");
    expect(await pathsIn({ scope: "org" })).not.toContain("bob-org.md");
  });

  it("create_note in another team is not found", async () => {
    const r = await create(bobAll, {
      scope: "team",
      teamId: get().teams.t1,
      path: "bob-t1.md",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Not found.");
    expect(
      await pathsIn({ scope: "team", teamId: get().teams.t1 }),
    ).not.toContain("bob-t1.md");
  });

  it("update_note without the team read scope is not found", async () => {
    const r = await callTool(get(), aliceOrgWrite, "update_note", {
      id: t1Note,
      baseRevision: 1,
      body: "changed",
    });
    expect(r).toEqual({
      status: 200,
      isError: true,
      structured: undefined,
      text: "Not found.",
    });
  });

  it("update_note with a stale base is refused and names the current revision", async () => {
    const { users, teams } = get();
    const made = (
      await create(aliceAll, {
        scope: "team",
        teamId: teams.t1,
        path: "stale.md",
      })
    ).structured as { id: string };
    const web = await get().request(
      users.alice,
      "PUT",
      `/api/notes/${made.id}`,
      {
        baseRevision: 1,
        body: "from the web",
      },
    );
    expect(web.status).toBe(200);
    const r = await callTool(get(), aliceAll, "update_note", {
      id: made.id,
      baseRevision: 1,
      body: "from the connector",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(
      "The note changed since revision 1. It is now at revision 2. Read it again before saving.",
    );
    expect(r.structured).toEqual({ currentRevision: 2 });
    const stored = await as(users.alice, (trx) =>
      getNote(trx, users.alice.actor, made.id),
    );
    expect(stored.body).toBe("from the web");
  });

  it("update_note saves on top of the base and records the client", async () => {
    const { users } = get();
    const r = await callTool(get(), aliceAll, "update_note", {
      id: t1Note,
      baseRevision: 1,
      body: "second",
      title: "Second",
    });
    expect(r.isError).toBe(false);
    expect(r.structured).toEqual({
      id: t1Note,
      path: "t1.md",
      title: "Second",
      revision: 2,
    });
    const revisions = await as(users.alice, (trx) =>
      listRevisions(trx, users.alice.actor, t1Note),
    );
    expect(revisions.map((v) => v.client)).toEqual([
      testClient(get()).clientId,
      testClient(get()).clientId,
    ]);
  });

  it("update_note on another team's note is not found", async () => {
    const r = await callTool(get(), bobAll, "update_note", {
      id: t1Note,
      baseRevision: 1,
      body: "bob",
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Not found.");
  });

  it("a 1 MiB + 1 byte body is refused", async () => {
    const r = await create(aliceAll, {
      scope: "team",
      teamId: get().teams.t1,
      path: "big.md",
      body: "a".repeat(MIB + 1),
    });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("A note is at most 1 MiB.");
  });

  it("a 1 MiB body of characters that each take six bytes as a JSON escape is accepted", async () => {
    const r = await create(aliceAll, {
      scope: "team",
      teamId: get().teams.t1,
      path: "escaped.md",
      body: "\u0001".repeat(MIB),
    });
    expect(r.isError).toBe(false);
    expect(r.structured).toMatchObject({ path: "escaped.md", revision: 1 });
  });

  it('create_note with scope "personal" is an input error', async () => {
    const r = await create(aliceAll, { scope: "personal", path: "mine.md" });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("The input is not valid: scope.");
  });

  it("a taken path and an invalid path answer with their own texts", async () => {
    const t1 = { scope: "team", teamId: get().teams.t1 };
    const taken = await create(aliceAll, { ...t1, path: "t1.md" });
    expect(taken.text).toBe("A note already exists at that path.");
    const invalid = await create(aliceAll, { ...t1, path: "../x.md" });
    expect(invalid.text).toBe("The path is not valid.");
  });
});

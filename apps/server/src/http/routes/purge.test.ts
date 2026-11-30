import { randomBytes } from "node:crypto";
import { lockPersonalSpace, withSystem, withUser } from "@aios/core";
import { asOwner, sql, withOwnerTx } from "@aios/core/testing";
import { expect, it } from "vitest";
import { removeMember } from "../../auth/membership.js";
import {
  auditRows,
  callerOf,
  forEachServerEngine,
  type Kit,
  newMember,
  setupPersonal,
  storedAuditRows,
  type TestUser,
  unlockAs,
} from "../../testing/kit.js";

const codeOf = async (r: Response) =>
  ((await r.json()) as { error?: { code: string } }).error?.code;

const purge = (kit: Kit, caller: TestUser, userId: string) =>
  kit.request(caller, "DELETE", `/api/admin/users/${userId}/personal`);

/** The user's rows in the four tables a purge empties. A personal revision is the one with ciphertext. */
async function personalRows(kit: Kit, userId: string) {
  const r = await asOwner(
    kit.deps.db,
    sql<{ notes: number; revisions: number; keys: number; codes: number }>`
      select
        (select count(*)::int from app.notes
          where scope = 'personal' and owner_id = ${userId}) as notes,
        (select count(*)::int from app.note_revisions
          where author_id = ${userId} and ciphertext is not null) as revisions,
        (select count(*)::int from app.user_keys where user_id = ${userId}) as keys,
        (select count(*)::int from app.recovery_codes where user_id = ${userId}) as codes`,
  );
  return r.rows[0];
}

/** A new member with an unlocked personal space holding two notes, three revisions. */
async function withPersonalNotes(kit: Kit): Promise<TestUser> {
  const m = await newMember(kit, "editor");
  const { dek } = await setupPersonal(kit, m);
  await unlockAs(kit, m, dek);
  const ids: string[] = [];
  for (const path of ["a.md", "b.md"]) {
    const r = await kit.request(m, "POST", "/api/notes", {
      scope: "personal",
      path,
      title: path,
      body: "secret",
    });
    expect(r.status).toBe(201);
    ids.push(((await r.json()) as { id: string }).id);
  }
  const saved = await kit.request(m, "PUT", `/api/notes/${ids[0]}`, {
    baseRevision: 1,
    body: "secret two",
  });
  expect(saved.status).toBe(200);
  expect(await personalRows(kit, m.id)).toEqual({
    notes: 2,
    revisions: 3,
    keys: 1,
    codes: 8,
  });
  return m;
}

const departed = async (kit: Kit) => {
  const m = await withPersonalNotes(kit);
  await removeMember(kit.deps, kit.users.admin, m.id);
  return m;
};

forEachServerEngine("purging a departed member's personal space", (get) => {
  it("a current member cannot be purged", async () => {
    const kit = get();
    const m = await withPersonalNotes(kit);
    const r = await purge(kit, kit.users.admin, m.id);
    expect([r.status, await codeOf(r)]).toEqual([409, "STILL_A_MEMBER"]);
    expect(await personalRows(kit, m.id)).toEqual({
      notes: 2,
      revisions: 3,
      keys: 1,
      codes: 8,
    });
    expect(await storedAuditRows(kit, "personal.purged")).not.toContainEqual(
      expect.objectContaining({ subjectId: m.id }),
    );
  });

  it("a removed member's personal notes, key and recovery codes are purged", async () => {
    const kit = get();
    const m = await departed(kit);
    expect((await purge(kit, kit.users.admin, m.id)).status).toBe(204);
    expect(await personalRows(kit, m.id)).toEqual({
      notes: 0,
      revisions: 0,
      keys: 0,
      codes: 0,
    });
  });

  it("an owner can purge too, and a second purge finds nothing", async () => {
    const kit = get();
    const m = await departed(kit);
    expect((await purge(kit, kit.users.owner, m.id)).status).toBe(204);
    expect((await purge(kit, kit.users.owner, m.id)).status).toBe(204);
    expect(
      (await storedAuditRows(kit, "personal.purged"))
        .filter((row) => row.subjectId === m.id)
        .map((row) => row.data),
    ).toEqual([{ count: 2 }, { count: 0 }]);
  });

  it("the purge leaves the org and team notes and revisions the member wrote", async () => {
    const kit = get();
    const m = await withPersonalNotes(kit);
    await kit.auth.api.addTeamMember({
      body: { teamId: kit.teams.t1, userId: m.id },
      headers: kit.users.admin.headers,
    });
    const created = async (body: object) => {
      const r = await kit.request(m, "POST", "/api/notes", {
        title: "Shared",
        body: "shared",
        ...body,
      });
      expect(r.status).toBe(201);
      return ((await r.json()) as { id: string }).id;
    };
    const org = await created({ scope: "org", path: "purge-org.md" });
    const team = await created({
      scope: "team",
      teamId: kit.teams.t1,
      path: "purge-team.md",
    });
    // A revision the member wrote on a note someone else created.
    const r = await kit.request(kit.users.alice, "POST", "/api/notes", {
      scope: "org",
      path: "purge-alice.md",
      title: "Alice's",
      body: "one",
    });
    const alices = ((await r.json()) as { id: string }).id;
    const saved = await kit.request(m, "PUT", `/api/notes/${alices}`, {
      baseRevision: 1,
      body: "two",
    });
    expect(saved.status).toBe(200);
    const shared = async () =>
      (
        await asOwner(
          kit.deps.db,
          sql<{ note_id: string; revision: number; author_id: string }>`
            select note_id, revision, author_id from app.note_revisions
            where note_id in (${org}, ${team}, ${alices}) order by note_id, revision`,
        )
      ).rows;
    const before = await shared();
    expect(before).toHaveLength(4);

    await removeMember(kit.deps, kit.users.admin, m.id);
    expect((await purge(kit, kit.users.admin, m.id)).status).toBe(204);
    expect(await shared()).toEqual(before);
    const notes = await asOwner(
      kit.deps.db,
      sql<{ n: number }>`
        select count(*)::int as n from app.notes where id in (${org}, ${team}, ${alices})`,
    );
    expect(notes.rows).toEqual([{ n: 3 }]);
  });

  it("a member cannot purge anyone", async () => {
    const kit = get();
    const m = await departed(kit);
    const r = await purge(kit, kit.users.bob, m.id);
    expect([r.status, await codeOf(r)]).toEqual([404, "NOT_FOUND"]);
    expect((await personalRows(kit, m.id))?.notes).toBe(2);
  });

  it("calling the function directly as a member raises", async () => {
    const kit = get();
    const m = await departed(kit);
    const call = sql`select app.purge_personal(${m.id})`;
    await expect(
      withUser(kit.deps.db, kit.users.bob.id, (trx) => call.execute(trx)),
    ).rejects.toMatchObject({ code: "AIO01" });
    await expect(
      withSystem(kit.deps.db, (trx) => call.execute(trx)),
    ).rejects.toMatchObject({ code: "AIO01" });
    await expect(
      withUser(kit.deps.db, kit.users.admin.id, (trx) =>
        sql`select app.purge_personal(${kit.users.alice.id})`.execute(trx),
      ),
    ).rejects.toMatchObject({ code: "AIO02" });
    expect((await personalRows(kit, m.id))?.notes).toBe(2);
  });

  it("the purge is audited with a count and no content", async () => {
    const kit = get();
    const m = await departed(kit);
    expect((await purge(kit, kit.users.admin, m.id)).status).toBe(204);
    const row = {
      actorId: kit.users.admin.id,
      subjectId: m.id,
      data: { count: 2 },
    };
    expect(await storedAuditRows(kit, "personal.purged")).toContainEqual(row);
    expect(auditRows(kit, "personal.purged")).toContainEqual(
      expect.objectContaining(row),
    );
  });

  it("the purge drops any key still held for the member", async () => {
    const kit = get();
    const m = await departed(kit);
    kit.unlock.set(callerOf(m), randomBytes(32));
    expect((await purge(kit, kit.users.admin, m.id)).status).toBe(204);
    expect(kit.unlock.has(callerOf(m))).toBe(false);
  });

  it("an id that names no user answers 404 and writes no audit row", async () => {
    const kit = get();
    const before = await storedAuditRows(kit, "personal.purged");
    const r = await purge(kit, kit.users.admin, "no-such-user");
    expect([r.status, await r.json()]).toEqual([
      404,
      { error: { code: "NOT_FOUND", message: "Not found" } },
    ]);
    expect(await storedAuditRows(kit, "personal.purged")).toEqual(before);
  });

  it("a purge behind a held personal lock answers PERSONAL_BUSY and deletes nothing", async (t) => {
    const kit = get();
    // PostgreSQL only: on PGlite an open transaction holds the whole instance.
    if (kit.deps.config.engine !== "postgres") t.skip();
    const m = await departed(kit);
    let held!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((r) => {
      held = r;
    });
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const blocker = withOwnerTx(kit.deps.db, async (trx) => {
      await lockPersonalSpace(trx, m.id);
      held();
      await gate;
    });
    await ready;
    try {
      const r = await purge(kit, kit.users.admin, m.id);
      expect([r.status, await codeOf(r)]).toEqual([409, "PERSONAL_BUSY"]);
      // The function takes the same lock itself, so a direct call waits too.
      await expect(
        withUser(kit.deps.db, kit.users.admin.id, async (trx) => {
          await sql`set local lock_timeout = '200ms'`.execute(trx);
          return sql`select app.purge_personal(${m.id})`.execute(trx);
        }),
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      release();
      await blocker;
    }
    expect((await personalRows(kit, m.id))?.notes).toBe(2);
  }, 10_000);
});

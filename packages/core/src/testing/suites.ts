import { randomUUID } from "node:crypto";
import { beforeAll, expect, it } from "vitest";
import { asOwner, asRawApp, sql, withSystem, withUser } from "../db/tx.js";
import type { EngineCtx } from "./engines.js";

/**
 * Creates the users and teams in schema auth and returns their ids. Alice is
 * an editor in team t1, bob a member in team t2, mallory has no member row,
 * and carol is a member with role "editor,admin" in no team.
 */
export type RlsSeed = () => Promise<{
  alice: string;
  bob: string;
  mallory: string;
  carol: string;
  t1: string;
  t2: string;
}>;

const ids = (r: { rows: { id: string }[] }) =>
  new Set(r.rows.map((row) => row.id));

const appTables = sql<{ name: string }>`
  select c.relname as name from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'app' and c.relkind = 'r' order by 1`;

/** Row-level security alone: every query bypasses the policy code. */
export function rlsSuite(ctx: EngineCtx, seed: RlsSeed): void {
  let u: Awaited<ReturnType<RlsSeed>>;
  const note = {
    org: randomUUID(),
    t1: randomUUID(),
    t2: randomUUID(),
    alice: randomUUID(),
    bob: randomUUID(),
  };

  beforeAll(async () => {
    u = await seed();
    await asOwner(
      ctx.db,
      sql`
        insert into app.notes (id, scope, team_id, owner_id, tier, path, title, head_revision) values
          (${note.org}, 'org', null, null, null, 'org.md', 'Org', 1),
          (${note.t1}, 'team', ${u.t1}, null, null, 't1.md', 'T1', 1),
          (${note.t2}, 'team', ${u.t2}, null, null, 't2.md', 'T2', 1),
          (${note.alice}, 'personal', null, ${u.alice}, 'standard', null, null, 1),
          (${note.bob}, 'personal', null, ${u.bob}, 'standard', null, null, 1)`,
    );
    await asOwner(
      ctx.db,
      sql`
        insert into app.note_revisions (note_id, revision, author_id, body, ciphertext, nonce, size) values
          (${note.org}, 1, ${u.alice}, 'org', null, null, 3),
          (${note.t1}, 1, ${u.alice}, 't1', null, null, 2),
          (${note.t2}, 1, ${u.bob}, 't2', null, null, 2),
          (${note.alice}, 1, ${u.alice}, null, decode('00', 'hex'), decode('01', 'hex'), 1),
          (${note.bob}, 1, ${u.bob}, null, decode('00', 'hex'), decode('01', 'hex'), 1)`,
    );
  });

  const visible = (userId: string) =>
    withUser(ctx.db, userId, (trx) =>
      sql<{ id: string }>`select id from app.notes`.execute(trx),
    );

  // Fails on the first table that shows a row, naming it.
  const expectNoRows = async (
    count: (table: string) => Promise<{ rows: { n: number }[] }>,
  ) => {
    const tables = (await asOwner(ctx.db, appTables)).rows.map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["note_revisions", "notes"]));
    for (const t of tables) {
      expect({ [t]: (await count(t)).rows[0]?.n }).toEqual({ [t]: 0 });
    }
  };

  it("alice sees 3 notes", async () => {
    expect(ids(await visible(u.alice))).toEqual(
      new Set([note.org, note.t1, note.alice]),
    );
  });

  it("bob sees no t1 note and none of alice's", async () => {
    expect(ids(await visible(u.bob))).toEqual(
      new Set([note.org, note.t2, note.bob]),
    );
  });

  it("a non-member sees 0 notes", async () => {
    expect((await visible(u.mallory)).rows).toEqual([]);
  });

  it("an empty user id sees 0 rows in every app table", async () => {
    await expectNoRows((t) =>
      withSystem(ctx.db, (trx) =>
        sql<{
          n: number;
        }>`select count(*)::int as n from ${sql.table(`app.${t}`)}`.execute(
          trx,
        ),
      ),
    );
  });

  it("a raw aios_app query with no setting sees 0 rows in every app table", async () => {
    await expectNoRows((t) =>
      asRawApp(
        ctx.db,
        sql<{
          n: number;
        }>`select count(*)::int as n from ${sql.table(`app.${t}`)}`,
      ),
    );
  });

  it("bob cannot insert an org note", async () => {
    await expect(
      withUser(ctx.db, u.bob, (trx) =>
        sql`
          insert into app.notes (scope, path, title, head_revision)
          values ('org', 'bob.md', 'Bob', 1)`.execute(trx),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("bob cannot read alice's revisions by note id", async () => {
    const r = await withUser(ctx.db, u.bob, (trx) =>
      sql`select * from app.note_revisions where note_id = ${note.alice}`.execute(
        trx,
      ),
    );
    expect(r.rows).toEqual([]);
  });

  it("alice cannot insert a personal note owned by bob", async () => {
    await expect(
      withUser(ctx.db, u.alice, (trx) =>
        sql`
          insert into app.notes (scope, owner_id, tier, head_revision)
          values ('personal', ${u.bob}, 'standard', 1)`.execute(trx),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("withUser cannot write auth.member", async () => {
    await expect(
      withUser(ctx.db, u.mallory, (trx) =>
        sql`
          insert into auth.member (id, "organizationId", "userId", role)
          values (${randomUUID()}, 'org', ${u.mallory}, 'owner')`.execute(trx),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('a member with role "editor,admin" may write an org note', async () => {
    const id = randomUUID();
    // Deleted again in the same transaction, so the other tests' counts hold.
    const r = await withUser(ctx.db, u.carol, async (trx) => {
      const inserted = await sql<{ id: string }>`
        insert into app.notes (id, scope, path, title, head_revision)
        values (${id}, 'org', ${`${id}.md`}, 'New', 1) returning id`.execute(
        trx,
      );
      await sql`delete from app.notes where id = ${id}`.execute(trx);
      return inserted;
    });
    expect(r.rows).toEqual([{ id }]);
  });
}

/** Catalog rules that keep row-level security from being bypassed by new objects. */
export function catalogSuite(
  ctx: EngineCtx,
  allow: { definerFunctions: string[]; views: string[] },
): void {
  it("every app table has forced row-level security and a policy", async () => {
    const r = await asOwner(
      ctx.db,
      sql`
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind = 'r'
          and (not c.relrowsecurity or not c.relforcerowsecurity
               or not exists (select 1 from pg_policy p where p.polrelid = c.oid))`,
    );
    expect(r.rows).toEqual([]);
  });

  it("aios_app has no BYPASSRLS and is not superuser", async () => {
    const r = await asOwner(
      ctx.db,
      sql`select rolbypassrls, rolsuper from pg_roles where rolname = 'aios_app'`,
    );
    expect(r.rows).toEqual([{ rolbypassrls: false, rolsuper: false }]);
  });

  it("security definer functions in app match the allowlist", async () => {
    const r = await asOwner(
      ctx.db,
      sql<{ proname: string }>`
        select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app' and p.prosecdef order by 1`,
    );
    expect(r.rows.map((row) => row.proname)).toEqual(
      [...allow.definerFunctions].sort(),
    );
  });

  it("views in app match the allowlist and run as the caller", async () => {
    // Materialized views are listed too: they cannot run as the caller, so any fails.
    const r = await asOwner(
      ctx.db,
      sql<{ name: string; invoker: boolean }>`
        select c.relname as name,
               coalesce(c.reloptions @> array['security_invoker=true'], false) as invoker
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind in ('v', 'm') order by 1`,
    );
    expect(r.rows).toEqual(
      [...allow.views].sort().map((name) => ({ name, invoker: true })),
    );
  });
}

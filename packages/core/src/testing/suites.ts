import { randomUUID } from "node:crypto";
import { beforeAll, expect, it } from "vitest";
import {
  asBareApp,
  asOwner,
  asRawApp,
  type RawBuilder,
  sql,
  type Tx,
  withSystem,
  withUser,
} from "../db/tx.js";
import type { EngineCtx } from "./engines.js";

/**
 * Creates the users and teams in schema auth and returns their ids. Alice is
 * an editor in team t1, bob a member in team t2, mallory has no member row,
 * carol is a member with role "editor,admin" in no team, and dave is in team
 * t1 with no member row.
 */
export type RlsSeed = () => Promise<{
  alice: string;
  bob: string;
  mallory: string;
  carol: string;
  dave: string;
  t1: string;
  t2: string;
}>;

const ids = (r: { rows: { id: string }[] }) =>
  new Set(r.rows.map((row) => row.id));

// bootstrap_state holds no user data, and every caller reads its one row.
// attempt_counts holds sign-in counters under keyed hashes, and the system
// context (no user id) is the one that reads and writes them.
// A table the role cannot read is covered by "the application role cannot read a share".
const appTables = sql<{ name: string }>`
  select c.relname as name from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'app' and c.relkind in ('r', 'p')
    and c.relname not in ('bootstrap_state', 'attempt_counts')
    and has_table_privilege('aios_app', c.oid, 'SELECT') order by 1`;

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
          (${note.alice}, 1, ${u.alice}, null, decode('00', 'hex'), decode(repeat('01', 12), 'hex'), 1),
          (${note.bob}, 1, ${u.bob}, null, decode('00', 'hex'), decode(repeat('01', 12), 'hex'), 1)`,
    );
  });

  const as = <T>(userId: string, query: RawBuilder<T>) =>
    withUser(ctx.db, userId, (trx) => query.execute(trx));

  // Runs as the user and rolls back, so the seeded rows stay as the other tests expect.
  const rolledBack = async <T>(userId: string, fn: (trx: Tx) => Promise<T>) => {
    const undo = new Error("rollback");
    let result: T | undefined;
    await withUser(ctx.db, userId, async (trx) => {
      result = await fn(trx);
      throw undo;
    }).catch((e) => {
      if (e !== undo) throw e;
    });
    return result;
  };

  const visible = (userId: string) =>
    as(userId, sql<{ id: string }>`select id from app.notes`);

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

  it("a team member with no member row sees 0 notes", async () => {
    expect((await visible(u.dave)).rows).toEqual([]);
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

  it("an aios_app query outside a transaction sees 0 rows in every app table", async () => {
    await expectNoRows((table) =>
      asBareApp(
        ctx.db,
        sql<{
          n: number;
        }>`select count(*)::int as n from ${sql.table(`app.${table}`)}`,
      ),
    );
  });

  it("bob cannot insert an org note", async () => {
    await expect(
      as(
        u.bob,
        sql`
          insert into app.notes (scope, path, title, head_revision)
          values ('org', 'bob.md', 'Bob', 1)`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("bob cannot insert a revision on the org note", async () => {
    await expect(
      as(
        u.bob,
        sql`
          insert into app.note_revisions (note_id, revision, author_id, body, size)
          values (${note.org}, 2, ${u.bob}, 'x', 1)`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("the application cannot hard-delete a note or a revision", async () => {
    for (const [userId, query] of [
      [u.bob, sql`delete from app.notes where id = ${note.org}`],
      [u.alice, sql`delete from app.notes where id = ${note.t1}`],
      [u.alice, sql`delete from app.notes where id = ${note.alice}`],
      [u.alice, sql`delete from app.note_revisions where note_id = ${note.t1}`],
      [
        u.alice,
        sql`delete from app.note_revisions where note_id = ${note.alice}`,
      ],
    ] as const) {
      await expect(
        rolledBack(userId, (trx) => query.execute(trx)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("bob's update of the org note affects 0 rows", async () => {
    const r = await as(
      u.bob,
      sql`update app.notes set title = 'Bob' where id = ${note.org} returning id`,
    );
    expect(r.rows).toEqual([]);
  });

  it("alice can soft-delete her t1 note", async () => {
    const r = await rolledBack(u.alice, (trx) =>
      sql`update app.notes set deleted_at = now() where id = ${note.t1} returning id`.execute(
        trx,
      ),
    );
    expect(r?.rows).toEqual([{ id: note.t1 }]);
  });

  it("bob cannot read alice's revisions by note id", async () => {
    const r = await as(
      u.bob,
      sql`select * from app.note_revisions where note_id = ${note.alice}`,
    );
    expect(r.rows).toEqual([]);
  });

  it("alice cannot insert a personal note owned by bob", async () => {
    await expect(
      as(
        u.alice,
        sql`
          insert into app.notes (scope, owner_id, tier, head_revision)
          values ('personal', ${u.bob}, 'standard', 1)`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("alice cannot insert a t2 note", async () => {
    await expect(
      as(
        u.alice,
        sql`
          insert into app.notes (scope, team_id, path, title, head_revision)
          values ('team', ${u.t2}, 'alice.md', 'Alice', 1)`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("alice can insert a t1 note and a revision on it", async () => {
    const id = randomUUID();
    const r = await rolledBack(u.alice, async (trx) => [
      ...(
        await sql<{ id: string }>`
          insert into app.notes (id, scope, team_id, path, title, head_revision)
          values (${id}, 'team', ${u.t1}, ${`${id}.md`}, 'New', 1) returning id`.execute(
          trx,
        )
      ).rows,
      ...(
        await sql<{ id: string }>`
          insert into app.note_revisions (note_id, revision, author_id, body, size)
          values (${id}, 1, ${u.alice}, 'x', 1) returning note_id as id`.execute(
          trx,
        )
      ).rows,
    ]);
    expect(r).toEqual([{ id }, { id }]);
  });

  it("alice can update her t1 note's title", async () => {
    const r = await rolledBack(u.alice, (trx) =>
      sql`update app.notes set title = 'Renamed' where id = ${note.t1} returning id`.execute(
        trx,
      ),
    );
    expect(r?.rows).toEqual([{ id: note.t1 }]);
  });

  it("alice cannot move a t1 note into her personal scope", async () => {
    await expect(
      as(
        u.alice,
        sql`
          update app.notes set scope = 'personal', team_id = null, owner_id = ${u.alice},
            tier = 'standard', path = null, title = null
          where id = ${note.t1}`,
      ),
    ).rejects.toThrow(/cannot change/);
  });

  it("alice cannot move a t1 note to t2", async () => {
    await expect(
      as(
        u.alice,
        sql`update app.notes set team_id = ${u.t2} where id = ${note.t1}`,
      ),
    ).rejects.toThrow(/cannot change/);
  });

  it("alice cannot give her personal note to bob", async () => {
    await expect(
      as(
        u.alice,
        sql`update app.notes set owner_id = ${u.bob} where id = ${note.alice}`,
      ),
    ).rejects.toThrow(/cannot change/);
  });

  it("alice cannot insert a t1 revision authored by bob", async () => {
    await expect(
      as(
        u.alice,
        sql`
          insert into app.note_revisions (note_id, revision, author_id, body, size)
          values (${note.t1}, 2, ${u.bob}, 'x', 1)`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("alice's update of a t1 revision affects 0 rows", async () => {
    const r = await as(
      u.alice,
      sql`update app.note_revisions set body = 'x' where note_id = ${note.t1} returning note_id`,
    );
    expect(r.rows).toEqual([]);
  });

  it("a revision's note, number, author and time cannot change", async () => {
    for (const set of [
      sql`note_id = ${note.bob}`,
      sql`revision = 2`,
      sql`author_id = ${u.bob}`,
      sql`created_at = created_at - interval '1 day'`,
    ]) {
      await expect(
        rolledBack(u.alice, (trx) =>
          sql`update app.note_revisions set ${set} where note_id = ${note.alice}`.execute(
            trx,
          ),
        ),
      ).rejects.toThrow(/cannot change/);
    }
    const r = await rolledBack(u.alice, (trx) =>
      sql`
        update app.note_revisions
        set ciphertext = decode('02', 'hex'), nonce = decode(repeat('03', 12), 'hex')
        where note_id = ${note.alice} returning note_id`.execute(trx),
    );
    expect(r?.rows).toEqual([{ note_id: note.alice }]);
  });

  it("a revision's body and size cannot change", async () => {
    for (const set of [
      sql`body = 'plain', ciphertext = null, nonce = null, size = 999`,
      sql`size = 2`,
    ]) {
      await expect(
        rolledBack(u.alice, (trx) =>
          sql`update app.note_revisions set ${set} where note_id = ${note.alice}`.execute(
            trx,
          ),
        ),
      ).rejects.toThrow(/cannot change/);
    }
  });

  it("revision 0 and a negative size are refused", async () => {
    for (const [revision, size] of [
      [0, 1],
      [2, -1],
    ]) {
      await expect(
        rolledBack(u.alice, (trx) =>
          sql`
            insert into app.note_revisions (note_id, revision, author_id, body, size)
            values (${note.t1}, ${revision}, ${u.alice}, 'x', ${size})`.execute(
            trx,
          ),
        ),
      ).rejects.toThrow(/violates check constraint/);
    }
  });

  it("a personal revision is ciphertext only and a shared one a body only", async () => {
    const ct = sql`decode('00', 'hex')`;
    const nonce = sql`decode(repeat('01', 12), 'hex')`;
    const kinds = {
      body: [sql`'x'`, sql`null`, sql`null`],
      sealed: [sql`null`, ct, nonce],
      both: [sql`'x'`, ct, nonce],
      noNonce: [sql`null`, ct, sql`null`],
      neither: [sql`null`, sql`null`, sql`null`],
    };
    const insert = (noteId: string, kind: keyof typeof kinds) => {
      const [body, ciphertext, n] = kinds[kind];
      return rolledBack(u.alice, (trx) =>
        sql`
          insert into app.note_revisions (note_id, revision, author_id, body, ciphertext, nonce, size)
          values (${noteId}, 2, ${u.alice}, ${body}, ${ciphertext}, ${n}, 1)
          returning note_id`.execute(trx),
      );
    };
    for (const [noteId, valid] of [
      [note.alice, "sealed"],
      [note.org, "body"],
      [note.t1, "body"],
    ] as const) {
      for (const kind of Object.keys(kinds) as (keyof typeof kinds)[]) {
        const result =
          kind === valid
            ? await insert(noteId, kind).then((r) => r?.rows)
            : await insert(noteId, kind).catch((e: unknown) => ({
                code: (e as { code?: unknown }).code,
              }));
        expect({ noteId, kind, result }).toEqual({
          noteId,
          kind,
          result: kind === valid ? [{ note_id: noteId }] : { code: "23514" },
        });
      }
    }
  });

  it("a personal note cannot carry a search vector", async () => {
    await expect(
      rolledBack(u.alice, (trx) =>
        sql`
          insert into app.notes (scope, owner_id, tier, head_revision, search)
          values ('personal', ${u.alice}, 'standard', 1, to_tsvector('simple', 'plain'))`.execute(
          trx,
        ),
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("a deleted note cannot be restored", async () => {
    await expect(
      rolledBack(u.carol, async (trx) => {
        await sql`update app.notes set deleted_at = now() where id = ${note.org}`.execute(
          trx,
        );
        await sql`update app.notes set deleted_at = null where id = ${note.org}`.execute(
          trx,
        );
      }),
    ).rejects.toThrow(/cannot be restored/);
  });

  it("an org note without a path is rejected", async () => {
    await expect(
      asOwner(
        ctx.db,
        sql`
          insert into app.notes (scope, title, head_revision)
          values ('org', 'No path', 1)`,
      ),
    ).rejects.toThrow(/violates check constraint/);
  });

  it("withUser cannot write auth.member", async () => {
    await expect(
      as(
        u.mallory,
        sql`
          insert into auth.member (id, "organizationId", "userId", role)
          values (${randomUUID()}, 'org', ${u.mallory}, 'owner')`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('a member with role "editor,admin" may write an org note', async () => {
    const id = randomUUID();
    const r = await rolledBack(u.carol, (trx) =>
      sql`
        insert into app.notes (id, scope, path, title, head_revision)
        values (${id}, 'org', ${`${id}.md`}, 'New', 1) returning id`.execute(
        trx,
      ),
    );
    expect(r?.rows).toEqual([{ id }]);
  });

  const completedAt = async () =>
    (
      await asOwner(
        ctx.db,
        sql<{
          at: Date | null;
        }>`select completed_at as at from app.bootstrap_state where id = 1`,
      )
    ).rows[0]?.at;

  it("a signed-in user context cannot update bootstrap_state", async () => {
    const before = await completedAt();
    const r = await as(
      u.alice,
      sql`
        update app.bootstrap_state set completed_at = null, claimed_at = null
        where id = 1 returning id`,
    );
    expect(r.rows).toEqual([]);
    expect(await completedAt()).toEqual(before);
  });

  it("the system context can update bootstrap_state", async () => {
    const r = await withSystem(ctx.db, (trx) =>
      sql`
        update app.bootstrap_state set claimed_at = claimed_at
        where id = 1 returning id`.execute(trx),
    );
    expect(r.rows).toEqual([{ id: 1 }]);
  });
}

/** Catalog rules that keep row-level security from being bypassed by new objects. */
export function catalogSuite(
  ctx: EngineCtx,
  allow: {
    definerFunctions: string[];
    views: string[];
    /** Privileges aios_app holds on each table in schema app, by table name. */
    appGrants: Record<string, string[]>;
  },
): void {
  it("every app table has forced row-level security and a policy", async () => {
    const r = await asOwner(
      ctx.db,
      sql`
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'app' and c.relkind in ('r', 'p')
          and (not c.relrowsecurity or not c.relforcerowsecurity
               or not exists (select 1 from pg_policy p where p.polrelid = c.oid))`,
    );
    expect(r.rows).toEqual([]);
  });

  it("aios_app holds exactly the listed grants", async () => {
    // Grantee 0 is PUBLIC, whose privileges aios_app also holds.
    const r = await asOwner(
      ctx.db,
      sql<{ g: string }>`
        select n.nspname || '.' || c.relname || ' ' || a.privilege_type as g
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        cross join lateral aclexplode(c.relacl) a
        where n.nspname in ('app', 'auth')
          and a.grantee in (0, 'aios_app'::regrole::oid)`,
    );
    const expected = [
      ...Object.entries(allow.appGrants).flatMap(([table, privileges]) =>
        privileges.map((p) => `app.${table} ${p}`),
      ),
      "auth.member SELECT",
      "auth.team SELECT",
      "auth.teamMember SELECT",
    ];
    expect(r.rows.map((row) => row.g).sort()).toEqual(expected.sort());
  });

  it("aios_auth cannot create schemas in the database", async () => {
    const r = await asOwner(
      ctx.db,
      sql`select has_database_privilege('aios_auth', current_database(), 'CREATE') as create`,
    );
    expect(r.rows).toEqual([{ create: false }]);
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

  it("a bare schema change is refused", async () => {
    await expect(
      asBareApp(ctx.db, sql`create table app.x (a int)`),
    ).rejects.toThrow(/permission denied/);
  });
}

import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Config } from "../config/config.js";
import {
  asOwner,
  catalogSuite,
  createTestDatabase,
  forEachEngine,
  sql,
  stubAuthTables,
  testEnv,
} from "../testing/index.js";
import { openDatabase } from "./connect.js";
import { migrate } from "./migrate.js";

forEachEngine(
  "catalog",
  (ctx) => {
    const write = ["SELECT", "INSERT", "UPDATE"];
    catalogSuite(ctx, {
      definerFunctions: [
        "audit_head",
        "purge_personal",
        "escrow_enrol",
        "escrow_set_shares",
        "escrow_clear",
        "escrow_sweep",
        "escrow_usable_shares",
        "escrow_open_request",
        "escrow_open_requests",
        "escrow_release",
        "escrow_store_resealed",
        "escrow_close_request",
        "escrow_seen",
        "escrow_context",
        "escrow_counts",
        "vault_delete",
        "schedules_claim",
        "schedules_interrupt",
        "schedules_sweep",
        "schedules_clear",
        "schedules_overview",
        "schedules_skip_missed",
      ],
      views: [],
      appGrants: {
        notes: write,
        note_revisions: write,
        bootstrap_state: ["SELECT", "UPDATE"],
        audit_log: ["INSERT", "SELECT"],
        user_keys: write,
        recovery_codes: write,
        attempt_counts: ["SELECT", "INSERT", "UPDATE", "DELETE"],
        escrow_custodians: ["SELECT"],
        escrow_members: ["SELECT"],
        escrow_requests: ["SELECT"],
        escrow_releases: ["SELECT"],
        vault_keys: ["SELECT", "INSERT"],
        assistant_notices: write,
        skill_versions: ["SELECT", "INSERT"],
        skills: write,
        assistant_usage: ["SELECT", "INSERT"],
        assistant_limits: ["SELECT", "INSERT", "UPDATE", "DELETE"],
        model_prices: ["SELECT", "INSERT", "UPDATE", "DELETE"],
        schedule_keys: ["SELECT", "INSERT"],
        schedules: ["SELECT", "INSERT", "UPDATE", "DELETE"],
        schedule_runs: write,
        schedule_settings: ["SELECT", "UPDATE"],
        automation_keys: write,
      },
    });

    it("aios_app may run each definer function and schedule_near, and nobody else may", async () => {
      const r = await asOwner(
        ctx.db,
        sql`
          select p.proname, a.grantee::regrole::text as may
          from pg_proc p left join lateral aclexplode(p.proacl) a on a.grantee <> p.proowner
          where p.pronamespace = 'app'::regnamespace
            and (p.prosecdef or p.proname = 'schedule_near')
            and a.grantee is distinct from 'aios_app'::regrole::oid`,
      );
      expect(r.rows).toEqual([]);
    });

    it("a database at 0015 that holds runs takes 0016, which changes no grant, policy or function and names a first part on a finish alone", async () => {
      const superUrl = testEnv("TEST_PG_URL");
      const pg =
        ctx.config.engine === "postgres" && superUrl
          ? await createTestDatabase(superUrl)
          : undefined;
      const config: Config = pg
        ? { ...ctx.config, ...pg.config }
        : { ...ctx.config, pgliteDir: `memory://${randomUUID()}` };
      // On PGlite, opened first so migrate shares the in-memory instance.
      const lite = pg === undefined ? await openDatabase(config) : undefined;
      const opts = { authMigrations: stubAuthTables };
      const rights = sql`select
        (select jsonb_agg(p order by p.tablename, p.policyname)
          from pg_policies p where p.schemaname = 'app') as policies,
        (select jsonb_agg(array[c.relname, c.relacl::text] order by c.relname)
          from pg_class c where c.relnamespace = 'app'::regnamespace) as grants,
        (select jsonb_agg(array[c.relname, a.attname, a.attacl::text]
            order by c.relname, a.attname)
          from pg_attribute a join pg_class c on c.oid = a.attrelid
          where c.relnamespace = 'app'::regnamespace and a.attacl is not null) as columns,
        (select jsonb_agg(array[p.oid::regprocedure::text, p.proacl::text,
            pg_get_functiondef(p.oid)] order by p.oid::regprocedure::text)
          from pg_proc p where p.pronamespace = 'app'::regnamespace) as functions`;
      try {
        await migrate(config, { ...opts, until: "0015_automation" });
        const older = lite ?? (await openDatabase(config));
        await asOwner(
          older,
          sql`with s as (
              insert into app.schedules (user_id, sealed, nonce, at_time, days, zone, next_due_at)
              values ('ann', '', decode(repeat('00', 12), 'hex'), '07:00', '{1}', 'UTC', now())
              returning id)
            insert into app.schedule_runs (schedule_id, user_id, kind, due_at,
              claimed_at, boot, ended_at, outcome)
            select id, 'ann', kind, now(), now(), gen_random_uuid(), ended,
              case when ended is not null then 'done' end
            from s, (values ('due', now()), ('now', null)) v (kind, ended)`,
        );
        const before = (await asOwner(older, rights)).rows;
        if (lite === undefined) await older.close();

        await migrate(config, { ...opts, until: "0016_finish" });
        const db = lite ?? (await openDatabase(config));
        try {
          expect((await asOwner(db, rights)).rows).toEqual(before);
          const held = await asOwner(
            db,
            sql`select r.kind, r.outcome, r.part_of, s.personal
              from app.schedule_runs r join app.schedules s on s.id = r.schedule_id
              order by r.kind`,
          );
          expect(held.rows).toEqual([
            { kind: "due", outcome: "done", part_of: null, personal: false },
            { kind: "now", outcome: null, part_of: null, personal: false },
          ]);
          const set = (kind: string, partOf: string | null) =>
            asOwner(
              db,
              sql`update app.schedule_runs set kind = ${kind}, part_of = ${partOf}
                where outcome = 'done'`,
            );
          for (const [kind, partOf, constraint] of [
            ["finish", null, "schedule_runs_part_check"],
            ["due", randomUUID(), "schedule_runs_part_check"],
            ["later", null, "schedule_runs_kind_check"],
          ] as const) {
            await expect(set(kind, partOf)).rejects.toMatchObject({
              code: "23514",
              constraint,
            });
          }
          await set("finish", randomUUID());
        } finally {
          if (lite === undefined) await db.close();
        }
      } finally {
        await lite?.close();
        await pg?.drop();
      }
    }, 60_000);

    it("the clear, the sweep and the purge change the folder key after they lock the schedules", async () => {
      const r = await asOwner(
        ctx.db,
        sql`
          select proname, strpos(prosrc, 'app.automation_keys') >
            strpos(prosrc, 'for update') and strpos(prosrc, 'for update') > 0 as after
          from pg_proc where pronamespace = 'app'::regnamespace
            and prosrc ~ 'automation_keys' order by 1`,
      );
      expect(r.rows).toEqual(
        ["purge_personal", "schedules_clear", "schedules_sweep"].map(
          (proname) => ({ proname, after: true }),
        ),
      );
    });
  },
  { authMigrations: stubAuthTables },
);

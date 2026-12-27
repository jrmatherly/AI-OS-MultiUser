import { expect, it } from "vitest";
import {
  asOwner,
  catalogSuite,
  forEachEngine,
  sql,
  stubAuthTables,
} from "../testing/index.js";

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

    it("the folder key's writes test membership in with check and not in using, and nobody deletes a row", async () => {
      const r = await asOwner(
        ctx.db,
        sql`
          select cmd, qual ~ 'is_member' as in_using, with_check ~ 'is_member' as in_check
          from pg_policies where schemaname = 'app' and tablename = 'automation_keys'
          order by cmd`,
      );
      expect(r.rows).toEqual([
        { cmd: "INSERT", in_using: null, in_check: true },
        { cmd: "SELECT", in_using: false, in_check: null },
        { cmd: "UPDATE", in_using: false, in_check: true },
      ]);
    });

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

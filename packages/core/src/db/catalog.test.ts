import {
  catalogSuite,
  forEachEngine,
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
      },
    });
  },
  { authMigrations: stubAuthTables },
);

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
      definerFunctions: ["audit_head", "purge_personal"],
      views: [],
      appGrants: {
        notes: write,
        note_revisions: write,
        bootstrap_state: ["SELECT", "UPDATE"],
        audit_log: ["INSERT", "SELECT"],
        user_keys: write,
        recovery_codes: write,
        attempt_counts: ["SELECT", "INSERT", "UPDATE", "DELETE"],
      },
    });
  },
  { authMigrations: stubAuthTables },
);

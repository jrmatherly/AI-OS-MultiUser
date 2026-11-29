import {
  catalogSuite,
  forEachEngine,
  stubAuthTables,
} from "../testing/index.js";

forEachEngine(
  "catalog",
  (ctx) => {
    const all = ["DELETE", "INSERT", "SELECT", "UPDATE"];
    catalogSuite(ctx, {
      definerFunctions: ["audit_head"],
      views: [],
      appGrants: {
        notes: all,
        note_revisions: all,
        bootstrap_state: ["SELECT", "UPDATE"],
        audit_log: ["INSERT", "SELECT"],
        audit_log_seq_seq: ["USAGE"],
      },
    });
  },
  { authMigrations: stubAuthTables },
);

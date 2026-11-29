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
      definerFunctions: ["audit_head"],
      views: [],
      appGrants: {
        notes: write,
        note_revisions: write,
        bootstrap_state: ["SELECT", "UPDATE"],
        audit_log: ["INSERT", "SELECT"],
        audit_log_seq_seq: ["USAGE"],
      },
    });
  },
  { authMigrations: stubAuthTables },
);

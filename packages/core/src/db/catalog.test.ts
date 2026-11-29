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
      definerFunctions: [],
      views: [],
      appGrants: {
        notes: all,
        note_revisions: all,
        bootstrap_state: ["SELECT", "UPDATE"],
      },
    });
  },
  { authMigrations: stubAuthTables },
);

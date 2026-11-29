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
      appGrants: { notes: all, note_revisions: all },
    });
  },
  { authMigrations: stubAuthTables },
);

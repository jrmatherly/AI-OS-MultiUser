import {
  catalogSuite,
  forEachEngine,
  stubAuthTables,
} from "../testing/index.js";

forEachEngine(
  "catalog",
  (ctx) => catalogSuite(ctx, { definerFunctions: [], views: [] }),
  { authMigrations: stubAuthTables },
);

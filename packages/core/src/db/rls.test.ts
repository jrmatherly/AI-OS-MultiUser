import { Kysely } from "kysely";
import {
  type EngineCtx,
  forEachEngine,
  rlsSuite,
  sql,
  stubAuthTables,
} from "../testing/index.js";

/** Writes the stub auth tables as their owner: aios_auth on PostgreSQL, the superuser on PGlite. */
async function seedStubAuth(ctx: EngineCtx) {
  // Not destroyed: the dialect's pool or instance belongs to `db`.
  const auth = new Kysely<unknown>({ dialect: ctx.db.authDialect });
  for (const insert of [
    sql`insert into auth."user" (id, email) values
      ('alice', 'alice@example.com'), ('bob', 'bob@example.com'),
      ('mallory', 'mallory@example.com'), ('carol', 'carol@example.com'),
      ('dave', 'dave@example.com')`,
    sql`insert into auth.member (id, "organizationId", "userId", role) values
      ('m-alice', 'o1', 'alice', 'editor'),
      ('m-bob', 'o1', 'bob', 'member'),
      ('m-carol', 'o1', 'carol', 'editor,admin')`,
    sql`insert into auth.team (id, "organizationId", name) values
      ('t1', 'o1', 'Team 1'), ('t2', 'o1', 'Team 2')`,
    sql`insert into auth."teamMember" (id, "teamId", "userId") values
      ('tm-alice', 't1', 'alice'), ('tm-bob', 't2', 'bob'),
      ('tm-dave', 't1', 'dave')`,
  ]) {
    await insert.execute(auth);
  }
  return {
    alice: "alice",
    bob: "bob",
    mallory: "mallory",
    carol: "carol",
    dave: "dave",
    t1: "t1",
    t2: "t2",
  };
}

forEachEngine(
  "row-level security",
  (ctx) => rlsSuite(ctx, () => seedStubAuth(ctx)),
  {
    authMigrations: stubAuthTables,
  },
);

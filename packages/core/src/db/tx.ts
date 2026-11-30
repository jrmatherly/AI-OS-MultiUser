import {
  type Kysely,
  type QueryResult,
  type RawBuilder,
  sql,
  type Transaction,
} from "kysely";
import { type Db, handlesOf } from "./connect.js";
import type { AppSchema } from "./schema.js";

export type { Dialect, QueryResult, RawBuilder } from "kysely";
export { sql };

export type Tx = Transaction<AppSchema>;

export async function withUser<T>(
  db: Db,
  userId: string,
  fn: (trx: Tx) => Promise<T>,
): Promise<T> {
  // An empty id is how withSystem says "no user", so a user must have a real one.
  if (userId === "") throw new Error("withUser needs a user id");
  return asApp(db, userId, fn);
}

export function withSystem<T>(db: Db, fn: (trx: Tx) => Promise<T>): Promise<T> {
  return asApp(db, "", fn);
}

function asApp<T>(
  db: Db,
  userId: string,
  fn: (trx: Tx) => Promise<T>,
): Promise<T> {
  return handlesOf(db)
    .app.transaction()
    .execute(async (trx) => {
      // On PGlite this drops the superuser. On PostgreSQL the pool is already
      // aios_app. A pool on aios_owner's or aios_auth's URL fails here; a
      // superuser's passes, and the transaction then runs as aios_app.
      await sql`set local role aios_app`.execute(trx);
      await sql`select set_config('app.user_id', ${userId}, true)`.execute(trx);
      return fn(trx);
    });
}

/** Test and migration support: runs `query` as `aios_owner`. Exported through `@aios/core/testing` only. */
export function asOwner<T>(
  db: Db,
  query: RawBuilder<T>,
): Promise<QueryResult<T>> {
  return withOwnerTx(db, (trx) => query.execute(trx));
}

/** Test support: a transaction as `aios_owner`, where row-level security is bypassed. Exported through `@aios/core/testing` only. */
export function withOwnerTx<T>(
  db: Db,
  fn: (trx: Tx) => Promise<T>,
): Promise<T> {
  const { owner } = handlesOf(db);
  if (owner === undefined)
    throw new Error("withOwnerTx needs MIGRATE_DATABASE_URL");
  return (owner as Kysely<AppSchema>).transaction().execute(async (trx) => {
    await sql`set local role aios_owner`.execute(trx);
    return fn(trx);
  });
}

/** Test helper: runs `query` as `aios_app` with no user setting and no withUser. */
export function asRawApp<T>(
  db: Db,
  query: RawBuilder<T>,
): Promise<QueryResult<T>> {
  return handlesOf(db)
    .app.transaction()
    .execute(async (trx) => {
      await sql`set local role aios_app`.execute(trx);
      return query.execute(trx);
    });
}

/** Test helper: runs `query` on the app handle with no transaction and no role change. */
export function asBareApp<T>(
  db: Db,
  query: RawBuilder<T>,
): Promise<QueryResult<T>> {
  return query.execute(handlesOf(db).app);
}

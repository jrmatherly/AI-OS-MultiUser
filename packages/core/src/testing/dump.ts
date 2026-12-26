import { pgDump } from "@electric-sql/pglite-tools";
import { type Db, EMBEDDED_ROLE, handlesOf } from "../db/connect.js";

/**
 * A PGlite database's rows as SQL, as `pg_dump --data-only --inserts` writes them.
 * Call it with no request in flight: it runs on the instance outside Kysely's lock, as the superuser until it returns.
 */
export async function dumpSql(db: Db): Promise<string> {
  const { pglite } = handlesOf(db);
  if (pglite === undefined) throw new Error("dumpSql is for PGlite");
  // pg_dump fails as the session role, which cannot read every table.
  await pglite.exec("reset role");
  try {
    const file = await pgDump({ pg: pglite, args: ["--data-only"] });
    return await file.text();
  } finally {
    // pg_dump leaves its read-only transaction open on the one connection, aborted if it failed, and row_security off.
    await pglite.exec("commit");
    await pglite.exec(`reset row_security; set role ${EMBEDDED_ROLE}`);
  }
}

import { sql, type Tx } from "../db/tx.js";
import { modernZone } from "./renamed-zones.js";

/** The message names the field, never what was in it. */
export class ScheduleInputError extends Error {
  constructor(
    readonly field: "name" | "prompt" | "at" | "days" | "zone" | "settings",
  ) {
    super(`The ${field} does not fit`);
  }
}

/** The zone's modern name, or ScheduleInputError for one the database does not list or Node cannot use. */
export async function zoneOf(trx: Tx, zone: string): Promise<string> {
  const name = modernZone(zone);
  // The runner writes the date in it, and PostgreSQL also lists `posixrules`,
  // `localtime` and `Factory`. A NUL stops here too: in a query it would end the transaction.
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
  } catch {
    throw new ScheduleInputError("zone");
  }
  // `at time zone` also takes nonsense such as Foo5, so the name is looked up.
  const r = await sql`
    select 1 from pg_catalog.pg_timezone_names where name = ${name}`.execute(
    trx,
  );
  if (r.rows.length === 0) throw new ScheduleInputError("zone");
  return name;
}

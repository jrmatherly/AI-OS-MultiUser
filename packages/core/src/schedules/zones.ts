import { sql, type Tx } from "../db/tx.js";

/** The message names the field, never what was in it. */
export class ScheduleInputError extends Error {
  constructor(
    readonly field: "name" | "prompt" | "at" | "days" | "zone" | "settings",
  ) {
    super(`The ${field} does not fit`);
  }
}

// Names that Node and browsers still list and PostgreSQL's image does not have.
const RENAMED = new Map([
  ["Africa/Asmera", "Africa/Asmara"],
  ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
  ["America/Catamarca", "America/Argentina/Catamarca"],
  ["America/Cordoba", "America/Argentina/Cordoba"],
  ["America/Godthab", "America/Nuuk"],
  ["America/Indianapolis", "America/Indiana/Indianapolis"],
  ["America/Jujuy", "America/Argentina/Jujuy"],
  ["America/Louisville", "America/Kentucky/Louisville"],
  ["America/Mendoza", "America/Argentina/Mendoza"],
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Atlantic/Faeroe", "Atlantic/Faroe"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["Pacific/Enderbury", "Pacific/Kanton"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["Pacific/Truk", "Pacific/Chuuk"],
]);

/** The zone's modern name, or ScheduleInputError for one the database does not list. */
export async function zoneOf(trx: Tx, zone: string): Promise<string> {
  const name = RENAMED.get(zone) ?? zone;
  // PostgreSQL refuses a NUL in any text, which would end the transaction.
  if (name.includes("\0")) throw new ScheduleInputError("zone");
  // `at time zone` also takes nonsense such as Foo5, so the name is looked up.
  const r = await sql`
    select 1 from pg_catalog.pg_timezone_names where name = ${name}`.execute(
    trx,
  );
  if (r.rows.length === 0) throw new ScheduleInputError("zone");
  return name;
}

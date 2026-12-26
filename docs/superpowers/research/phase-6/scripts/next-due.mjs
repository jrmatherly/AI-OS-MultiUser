// Run with --harmony-temporal so Temporal can serve as the reference. Without the flag Node 24 has none.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, createPg, dropPg, openDatabase, pgConfig, setUp, sql, withSystem } from "./lib.mjs";
const T = globalThis.Temporal;
console.log(`node ${process.version}, tz ${process.versions.tz}, Temporal ${typeof T}`);

// Node with no Temporal: the offset read back through Intl.
const fmts = new Map();
const wallAt = (zone, ms) => {
  let f = fmts.get(zone);
  if (!f) fmts.set(zone, (f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })));
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
};
const viaIntl = (zone, wall) => {
  const off = (ms) => wallAt(zone, ms) - ms;
  const t = wall - off(wall);
  return wall - off(t);
};
const viaTemporal = (zone, date, time) => T.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(zone).epochMilliseconds; // "compatible"

const CASES = [
  ["07:00 weekdays New York, spring", "07:00", [1, 2, 3, 4, 5], "America/New_York", "2027-03-11T17:00:00Z", 4],
  ["07:00 weekdays New York, autumn", "07:00", [1, 2, 3, 4, 5], "America/New_York", "2027-11-04T17:00:00Z", 4],
  ["02:30 daily New York, 14 March does not have it", "02:30", [1, 2, 3, 4, 5, 6, 7], "America/New_York", "2027-03-12T17:00:00Z", 4],
  ["02:30 daily New York, 7 November", "02:30", [1, 2, 3, 4, 5, 6, 7], "America/New_York", "2027-11-05T17:00:00Z", 4],
  ["01:30 daily New York, 7 November has it twice", "01:30", [1, 2, 3, 4, 5, 6, 7], "America/New_York", "2027-11-05T17:00:00Z", 4],
  ["02:30 daily Berlin, 31 October has it twice", "02:30", [1, 2, 3, 4, 5, 6, 7], "Europe/Berlin", "2027-10-29T12:00:00Z", 4],
];
const local = (iso, zone) => new Date(iso).toLocaleString("en-GB", { timeZone: zone, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" });
const zones = Intl.supportedValuesOf("timeZone");
const times = ["00:30", "01:30", "02:30", "07:00"];

const points = []; let changing = 0;
for (const z of zones) {
  const days = new Set(["2027-01-15"]);
  let any = 0, was;
  for (let ms = Date.UTC(2027, 0, 1, 12); ms < Date.UTC(2028, 0, 1); ms += 864e5) {
    const off = wallAt(z, ms) - ms;
    if (was !== undefined && off !== was) { any = 1; for (const k of [-2, -1, 0, 1]) days.add(new Date(ms + k * 864e5).toISOString().slice(0, 10)); }
    was = off;
  }
  changing += any;
  for (const d of days) points.push({ z, d });
}

async function suite(config) {
  const db = await setUp(config);
  const q = (s) => withSystem(db, async (t) => (await s.execute(t)).rows);
  console.log(`\n== ${config.engine}`);
  for (const [name, at, days, zone, after, n] of CASES) {
    const got = []; let t = after;
    for (let i = 0; i < n; i++) { t = (await q(sql`select app.next_due(${at}::time, ${`{${days}}`}::int[], ${zone}, ${t}::timestamptz) d`))[0].d.toISOString(); got.push(t); }
    console.log(`${name}\n     ${got.map((g) => `${local(g, zone)} (${g.slice(5, 16)}Z)`).join("\n     ")}`);
    const dates = got.map((g) => new Date(g).toLocaleDateString("en-CA", { timeZone: zone }));
    check("one run per date", new Set(dates).size, n);
  }
  // Every zone Node knows: the day of each 2027 clock change, the days beside it and 15 January, four times of day.
  const names = new Set((await q(sql`select name from pg_timezone_names`)).map((r) => r.name));
  console.log(`zones Node knows and this engine does not: ${zones.filter((z) => !names.has(z)).join(" ") || "none"} (of ${zones.length}; ${changing} change their clocks in 2027)`);
  const rows = await q(sql`select z, d, t, (extract(epoch from (d::date + t::time) at time zone z) * 1000)::float8 ms
    from jsonb_to_recordset(${JSON.stringify(points.filter((p) => names.has(p.z)))}::jsonb) as p(z text, d text), unnest(${`{${times}}`}::text[]) t`);
  const tally = { rows: rows.length, "engine = Temporal": 0, "day has it twice, engine takes the later": 0, "other difference": 0, "Intl <> Temporal": 0 };
  const odd = [];
  for (const r of rows) {
    const ref = viaTemporal(r.z, r.d, r.t), wall = Date.parse(`${r.d}T${r.t}:00Z`);
    if (viaIntl(r.z, wall) !== ref) tally["Intl <> Temporal"]++;
    if (r.ms === ref) tally["engine = Temporal"]++;
    else if (r.ms > ref && wallAt(r.z, r.ms) === wall && wallAt(r.z, ref) === wall) tally["day has it twice, engine takes the later"]++;
    else { tally["other difference"]++; odd.push(`${r.z} ${r.d} ${r.t}: engine ${(r.ms - ref) / 6e4} min from Temporal`); }
  }
  console.log(JSON.stringify(tally));
  if (odd.length) console.log(`     ${new Set(odd.map((o) => o.split(" ")[0])).size} zones differ otherwise, for example\n     ${odd.filter((_, i) => i % Math.ceil(odd.length / 8) === 0).join("\n     ")}`);
  // Spellings the engine takes though no such zone exists.
  for (const z of ["America/New_Yrok", "Mars/Base", "EST", "Foo5", "america/new_york", ""])
    console.log(`     zone ${JSON.stringify(z)}: engine ${(await q(sql`select app.next_due('07:00', '{1,2,3,4,5,6,7}', ${z}, '2027-01-15T12:00Z') d`))[0].d?.toISOString() ?? "refused (null)"}, Intl ${(() => { try { return new Intl.DateTimeFormat("en", { timeZone: z }).resolvedOptions().timeZone; } catch { return "refused"; } })()}`);
  await db.close();
}
{ // Node's Intl alone on the cases' special days
  console.log("\n== Node, Intl only");
  for (const [z, d, t] of [["America/New_York", "2027-03-14", "02:30"], ["America/New_York", "2027-11-07", "01:30"], ["Europe/Berlin", "2027-03-28", "02:30"], ["Europe/Berlin", "2027-10-31", "02:30"], ["America/New_York", "2027-03-15", "07:00"], ["America/New_York", "2027-11-08", "07:00"]])
    console.log(`${z} ${d} ${t}: Intl ${local(viaIntl(z, Date.parse(`${d}T${t}:00Z`)), z)}, Temporal ${local(viaTemporal(z, d, t), z)}`);
}
const t0 = Date.now();
const dir = mkdtempSync(join(tmpdir(), "aios-p6-pglite-"));
try { await suite({ engine: "pglite", pgliteDir: dir }); } finally { rmSync(dir, { recursive: true, force: true }); }
await createPg();
try { await suite(pgConfig); } finally { await dropPg(); console.log("dropped aios_p6_proto"); }
console.log(`${Date.now() - t0} ms, exit ${process.exitCode ?? 0}`);

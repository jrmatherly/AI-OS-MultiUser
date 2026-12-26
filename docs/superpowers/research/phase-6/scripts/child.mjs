// Claims 5 rows, then hangs, before or after the commit, until the parent kills it.
import { claim, openDatabase, sql, withSystem } from "./lib.mjs";
const [cfg, now, boot, when] = process.argv.slice(2);
const db = await openDatabase(JSON.parse(cfg));
const hang = () => new Promise(() => setInterval(() => {}, 1e3));
if (when === "before") await withSystem(db, async (trx) => {
  const { rows } = await sql`select * from app.claim_due(${now}, ${boot}, 5)`.execute(trx);
  console.log(rows.length); await hang();
});
else { console.log((await claim(db, now, boot, 5)).length); await hang(); }

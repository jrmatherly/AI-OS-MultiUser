// Rerun: cd <this folder> && rm -rf data-src data-restored data-from-sql && node pglite-backup.mjs
// Checks PGlite backup/restore (dumpDataDir/loadDataDir and pg_dump) and two processes on one data folder.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pgDump } from "@electric-sql/pglite-tools/pg_dump";

const here = new URL(".", import.meta.url).pathname;
const dir = (n) => `${here}data-${n}`;
const rows = async (db) =>
  (await db.query("select id, body from notes order by id")).rows;

if (process.argv[2] === "holder") {
  // Child: holds the folder open and keeps writing until told to stop.
  const db = new PGlite(dir("src"));
  await db.waitReady;
  process.send("ready");
  let n = 1000;
  const t = setInterval(
    () => db.query("insert into notes values ($1, 'holder')", [n++]).catch((e) => process.send(`holder write failed: ${e.message}`)),
    20,
  );
  process.on("message", async () => {
    clearInterval(t);
    process.send(`holder rows: ${(await rows(db)).length}`);
    await db.close();
    process.exit(0);
  });
} else {
  const src = new PGlite(dir("src"));
  console.log("version:", (await src.query("select version()")).rows[0].version);
  await src.exec("create table notes (id int primary key, body text)");
  for (let i = 0; i < 100; i++)
    await src.query("insert into notes values ($1, $2)", [i, `row ${i}`]);
  const want = await rows(src);

  // 1. Data-folder dump, restored into a fresh folder.
  const tarball = await src.dumpDataDir("gzip");
  writeFileSync(`${here}backup.tar.gz`, Buffer.from(await tarball.arrayBuffer()));
  const restored = new PGlite(dir("restored"), {
    loadDataDir: new Blob([readFileSync(`${here}backup.tar.gz`)]),
  });
  assert.deepEqual(await rows(restored), want);
  await restored.close();
  const reopened = new PGlite(dir("restored"));
  assert.deepEqual(await rows(reopened), want);
  await reopened.close();
  console.log(`1. dumpDataDir -> loadDataDir: ${want.length} rows match, also after reopen (${tarball.size} bytes)`);

  // 2. pg_dump through @electric-sql/pglite-tools, replayed into a fresh folder.
  const dump = await pgDump({ pg: src });
  const sqlText = await dump.text();
  writeFileSync(`${here}backup.sql`, sqlText);
  assert.equal((await src.query("select 1 as ok")).rows[0].ok, 1); // source still usable after the dump
  const fromSql = new PGlite(dir("from-sql"));
  await fromSql.exec(sqlText);
  await fromSql.exec("set search_path to public");
  assert.deepEqual(await rows(fromSql), want);
  await fromSql.close();
  console.log(`2. pg_dump -> exec: ${want.length} rows match (${sqlText.length} chars)`);
  await src.close();

  // 3. Two processes on one folder.
  console.log("3. lock files in folder:", readdirSync(dir("src")).filter((f) => /pid|lock/i.test(f)));
  const child = fork(new URL(import.meta.url).pathname, ["holder"]);
  const said = [];
  child.on("message", (m) => said.push(m));
  await new Promise((r) => child.once("message", r));
  console.log("   while held:", readdirSync(dir("src")).filter((f) => /pid|lock/i.test(f)));
  try {
    const second = new PGlite(dir("src"));
    await second.waitReady;
    console.log("   second open: SUCCEEDED (no lock)");
    try {
      const seen = (await rows(second)).length;
      await second.query("insert into notes values (5000, 'second')");
      console.log(`   second process read ${seen} rows and wrote one`);
      await new Promise((r) => setTimeout(r, 300));
      await second.close();
    } catch (e) {
      console.log("   second process query failed:", e.message);
    }
  } catch (e) {
    console.log("   second open: REFUSED:", String(e.message).split("\n")[0]);
  }
  child.send("stop");
  await new Promise((r) => child.once("exit", r));
  console.log("  ", said.filter((m) => m !== "ready").join(" | "));
  try {
    const after = new PGlite(dir("src"));
    const all = await rows(after);
    console.log(`   reopen after both closed: ${all.length} rows, original 100 intact: ${want.every((w) => all.some((a) => a.id === w.id && a.body === w.body))}, second's row present: ${all.some((a) => a.id === 5000)}`);
    await after.close();
  } catch (e) {
    console.log("   reopen after both closed FAILED:", String(e.message).split("\n")[0]);
  }
}

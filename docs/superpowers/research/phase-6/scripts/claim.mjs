import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO, check, claim, createPg, dropPg, handlesOf, openDatabase, pgConfig, setUp, sql, withOwnerTx, withSystem, withUser } from "./lib.mjs";

const NOW = "2027-01-15T12:00:00.000Z"; // a Friday, 07:00 in New York
const q = async (trx, s) => (await s.execute(trx)).rows;
const refused = (p) => p.then((r) => `allowed ${JSON.stringify(r)}`, (e) => e.code ?? e.message);
const until = async (fn) => { for (let i = 0; i < 100; i++) { const r = await fn(); if (r) return r; await new Promise((r) => setTimeout(r, 50)); } };

async function killed(config, now, boot, when) {
  const c = spawn(process.execPath, [new URL("child.mjs", import.meta.url).pathname, JSON.stringify(config), now, boot, when], { stdio: ["ignore", "pipe", "inherit"] });
  const n = await new Promise((res) => c.stdout.once("data", (d) => res(Number(d))));
  const gone = new Promise((res) => c.once("exit", (_, sig) => res(sig)));
  c.kill("SIGKILL");
  return `claimed ${n}, ${await gone}`;
}

async function suite(config) {
  console.log(`\n== ${config.engine}`);
  let db = await setUp(config);
  console.log((await withSystem(db, (t) => q(t, sql`select version() v`)))[0].v.slice(0, 60));
  const owner = (s) => withOwnerTx(db, (t) => q(t, s));
  const seed = (n, due) => owner(sql`insert into app.schedules (user_id, prompt, at_time, days, zone, next_due_at)
    select case when g % 2 = 0 then 'alice' else 'bob' end, 'secret prompt ' || g, '07:00', '{1,2,3,4,5}', 'America/New_York', ${due}::timestamptz from generate_series(1, ${n}::int) g`);
  const wipe = () => owner(sql`delete from app.schedules`);

  // 20 claimers, each on its own connection on PostgreSQL. PGlite has one connection, so they queue.
  const dbs = config.engine === "postgres" ? await Promise.all(Array.from({ length: 20 }, () => openDatabase(config))) : Array(20).fill(db);
  await Promise.all(dbs.map((d) => withSystem(d, (t) => q(t, sql`select 1`)))); // connect first, so the race is real
  for (let round = 1; round <= 5; round++) {
    await wipe(); await seed(200, NOW);
    const got = await Promise.all(dbs.map(async (d) => {
      const mine = [];
      for (;;) { const r = await claim(d, NOW, randomUUID(), 7); if (!r.length) return mine; mine.push(...r.map((x) => x.schedule_id)); }
    }));
    const all = got.flat();
    check(`round ${round}: 20 claimers, 200 due [claimed, distinct, run rows, still due]; ${got.filter((g) => g.length).length} got some`,
      [all.length, new Set(all).size, (await owner(sql`select count(*)::int n from app.schedule_runs`))[0].n,
       (await owner(sql`select count(*)::int n from app.schedules where next_due_at <= ${NOW}`))[0].n], [200, 200, 200, 0]);
  }
  // Control: the same race with a read and then a separate update must double, or the race above shows nothing.
  await wipe(); await seed(200, NOW);
  const naive = (await Promise.all(dbs.map((d) => withOwnerTx(d, async (t) => {
    const r = await q(t, sql`select id from app.schedules where next_due_at <= ${NOW}`);
    await q(t, sql`update app.schedules set next_due_at = '2027-01-18T12:00Z' where next_due_at <= ${NOW}`);
    return r; })))).flat();
  console.log(`     control, read then update: ${naive.length} claims of 200 rows`);
  if (config.engine === "postgres") await Promise.all(dbs.map((d) => d.close()));

  // A killed claimer.
  for (const when of ["before", "after"]) {
    await wipe(); await seed(5, NOW);
    const dead = randomUUID(), next = randomUUID();
    if (config.engine === "pglite") await db.close(); // one process holds the folder at a time
    const said = await killed(config, NOW, dead, when);
    if (config.engine === "pglite") db = await openDatabase(config);
    // On PostgreSQL the dead backend holds its row locks until the server sees the socket close.
    if (when === "before") {
      const again = await until(async () => { const r = await claim(db, NOW, next, 50); return r.length && r; });
      check(`killed before commit (${said}): the next claimer gets them, one run row each`, [again?.length, (await owner(sql`select count(*)::int n from app.schedule_runs`))[0].n], [5, 5]);
    } else {
      check(`killed after commit (${said}): the next claimer gets none`, (await claim(db, NOW, next, 50)).length, 0);
      const alice = () => withUser(db, "alice", (t) => q(t, sql`select outcome, count(*)::int n from app.schedule_runs group by 1`));
      check("  before the start-up sweep alice sees unended runs", await alice(), [{ outcome: null, n: 2 }]);
      const n = await withSystem(db, async (t) => (await q(t, sql`select app.interrupt_runs(${NOW}, ${next}) n`))[0].n);
      check("  the start-up sweep marks", n, 5);
      check("  after it alice sees", await alice(), [{ outcome: "interrupted", n: 2 }]);
      check("  a second sweep marks", await withSystem(db, async (t) => (await q(t, sql`select app.interrupt_runs(${NOW}, ${next}) n`))[0].n), 0);
    }
  }

  // A long gap: due 2026-12-01, server back 2027-01-15.
  await wipe(); await seed(1, "2026-12-01T12:00:00Z");
  const boot = randomUUID();
  const counts = []; for (let i = 0; i < 3; i++) counts.push((await claim(db, NOW, boot, 50)).length);
  check("45-day gap: three claims in a row give", counts, [1, 0, 0]);
  check("  next due", (await owner(sql`select next_due_at from app.schedules`))[0].next_due_at.toISOString(), "2027-01-18T12:00:00.000Z");

  // One row whose zone the engine does not know must not stop the others.
  await seed(3, NOW);
  await owner(sql`insert into app.schedules (user_id, prompt, at_time, days, zone, next_due_at) values ('eve', 'x', '07:00', '{1}', 'Mars/Base', ${NOW})`);
  check("a row with an unknown zone among 4: claimed, then paused", [(await claim(db, NOW, boot, 50)).length, (await owner(sql`select count(*)::int n from app.schedules where next_due_at is null`))[0].n], [4, 1]);

  // What the calling role can see.
  await wipe(); await seed(4, NOW);
  const rows = await claim(db, NOW, boot, 50);
  check("claim_due's columns", Object.keys(rows[0]).sort(), ["run_id", "schedule_id", "user_id"]);
  check("no prompt text in what it returned", JSON.stringify(rows).includes("secret"), false);
  check("no user: schedules, runs visible", await withSystem(db, async (t) => [(await q(t, sql`select prompt from app.schedules`)).length, (await q(t, sql`select id from app.schedule_runs`)).length]), [0, 0]);
  check("control, alice: her 2 prompts, and none of bob's", await withUser(db, "alice", async (t) => [(await q(t, sql`select prompt from app.schedules`)).length, (await q(t, sql`select prompt from app.schedules where user_id = 'bob'`)).length]), [2, 0]);
  check("no user: moving a due time", await refused(withSystem(db, (t) => q(t, sql`update app.schedules set next_due_at = null`))), "42501");
  check("no user: writing a run row", await refused(withSystem(db, (t) => q(t, sql`insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot) values (${rows[0].schedule_id}, 'alice', now(), now(), ${boot})`))), "42501");
  check("no user: ending every run changes", await withSystem(db, async (t) => (await q(t, sql`update app.schedule_runs set outcome = 'x' returning id`)).length), 0);
  const { Kysely } = createRequire(`${REPO}/packages/core/package.json`)("kysely");
  const auth = new Kysely({ dialect: db.authDialect });
  check("aios_auth calling the claim", await refused(auth.transaction().execute(async (t) => { await sql`set local role aios_auth`.execute(t); return q(t, sql`select * from app.claim_due(now(), ${boot}, 1)`); })), "42501");
  await db.close();
}

const t0 = Date.now();
const dir = mkdtempSync(join(tmpdir(), "aios-p6-pglite-"));
try { await suite({ engine: "pglite", pgliteDir: dir }); } finally { rmSync(dir, { recursive: true, force: true }); }
await createPg();
try { await suite(pgConfig); } finally { await dropPg(); console.log("dropped aios_p6_proto"); }
console.log(`${Date.now() - t0} ms, exit ${process.exitCode ?? 0}`);

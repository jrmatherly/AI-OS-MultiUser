// PostgreSQL only: PGlite has one connection. Each pair of writers, with the run's row first and with the schedule's row first.
import { randomUUID } from "node:crypto";
import { CLAIM, NEAR } from "./claim-one-each.mjs";
import { check, createPg, dropPg, openDatabase, pgConfig, setUp, sql, withOwnerTx, withSystem, withUser } from "./lib.mjs";

const NOW = "2027-01-15T12:00:00Z", PEOPLE = 400;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const codeOf = (p) => p.then(() => "ok", (e) => e.code ?? e.message);
await createPg();
try {
  const db = await setUp(pgConfig);
  const owner = (s) => withOwnerTx(db, async (t) => (await s.execute(t)).rows);
  for (const s of [NEAR, CLAIM, "create unique index one_each on app.schedule_runs (user_id) where ended_at is null"]) await owner(sql.raw(s));
  const seed = (n) => owner(sql`insert into app.schedules (user_id, prompt, at_time, days, zone, next_due_at)
    select 'u' || p, 'x', '07:00', '{1,2,3,4,5,6,7}', 'America/New_York', ${NOW}::timestamptz from generate_series(1, ${n}::int) p returning id, user_id`);
  const dbs = await Promise.all(Array.from({ length: 8 }, () => openDatabase(pgConfig)));

  for (const first of [false, true]) {
    let deadlocks = 0, other = 0, twice = 0;
    for (let round = 0; round < 12; round++) {
      await owner(sql`delete from app.schedules`);
      const rows = await seed(PEOPLE);
      const byHand = (d, r) => withOwnerTx(d, async (t) => {
        if (first) await sql`select 1 from app.schedules where id = ${r.id} for update`.execute(t);
        await sql`insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot)
          values (${r.id}, ${r.user_id}, '2027-01-15T12:00:01Z', ${NOW}, ${randomUUID()}) on conflict do nothing`.execute(t);
      });
      const codes = await Promise.all(dbs.map(async (d, i) => {
        if (i === 0) return [await codeOf(withSystem(d, (t) => sql`select * from app.claim_each(${NOW}, ${randomUUID()}, ${PEOPLE})`.execute(t)))];
        const out = []; for (let k = PEOPLE - i; k >= 0; k -= 7) out.push(await codeOf(byHand(d, rows[k])));
        return out;
      }));
      for (const c of codes.flat()) if (c === "40P01") deadlocks++; else if (c !== "ok") other++;
      twice += (await owner(sql`select user_id from app.schedule_runs where ended_at is null group by 1 having count(*) > 1`)).length;
    }
    console.log(`run now against the claim, schedule locked ${first ? "first" : "never"}: ${deadlocks} deadlocks`);
    if (first) check("  with the schedule first: deadlocks, other errors, people with two runs", [deadlocks, other, twice], [0, 0, 0]);
  }

  for (const first of [false, true]) {
    await owner(sql`delete from app.schedules`);
    const [r] = await seed(1);
    const [run] = await owner(sql`insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot) values (${r.id}, 'u1', ${NOW}, ${NOW}, ${randomUUID()}) returning id`);
    const finish = withOwnerTx(dbs[0], async (t) => {
      if (first) await sql`select 1 from app.schedules where id = ${r.id} for update`.execute(t);
      await sql`update app.schedule_runs set ended_at = ${NOW}, outcome = 'done' where id = ${run.id}`.execute(t);
      await wait(300);
      await sql`update app.schedules set prompt = 'y' where id = ${r.id}`.execute(t);
    });
    await wait(100);
    const remove = withOwnerTx(dbs[1], (t) => sql`delete from app.schedules where id = ${r.id}`.execute(t));
    const got = await Promise.all([codeOf(finish), codeOf(remove)]);
    console.log(`finish against delete, schedule ${first ? "first" : "last"}: ${got}`);
    if (first) check("  with the schedule first", got, ["ok", "ok"]);
  }

  // A write by someone who is no longer a member: refused, or silently nothing.
  for (const [name, using, withCheck] of [["membership in USING", "app.is_member()", "true"], ["membership in WITH CHECK", "true", "app.is_member()"]]) {
    await owner(sql`delete from app.schedules`);
    const [r] = await seed(1);
    await owner(sql`insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot) values (${r.id}, 'u1', ${NOW}, ${NOW}, ${randomUUID()})`);
    await owner(sql.raw(`drop policy if exists schedule_runs_own on app.schedule_runs`));
    for (const p of ["r", "w"]) await owner(sql.raw(`drop policy if exists p_${p} on app.schedule_runs`));
    await owner(sql.raw(`create policy p_r on app.schedule_runs for select using (user_id = app.current_user_id())`));
    await owner(sql.raw(`create policy p_w on app.schedule_runs for update using (user_id = app.current_user_id() and ${using}) with check (user_id = app.current_user_id() and ${withCheck})`));
    const got = await withUser(db, "u1", async (t) => Number((await sql`update app.schedule_runs set outcome = 'done'`.execute(t)).numAffectedRows)).then((n) => `${n} rows, no error`, (e) => e.code);
    console.log(`a finish after the member row has gone, ${name}: ${got}`);
    if (withCheck !== "true") check("  it is refused", got, "42501");
  }
  await Promise.all([...dbs, db].map((d) => d.close()));
} finally { await dropPg(); console.log("dropped aios_p6_proto"); }

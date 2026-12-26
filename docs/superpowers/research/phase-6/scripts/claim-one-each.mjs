// The claim as plan 1 uses it: one run at a time for each person, the latest missed time, and a skip when it is late.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, createPg, dropPg, openDatabase, pgConfig, setUp, sql, withOwnerTx, withSystem } from "./lib.mjs";

export const NEAR = `create function app.near(p_at time, p_days int[], p_zone text, p_now timestamptz)
  returns table (prev timestamptz, next timestamptz) language plpgsql stable set search_path = '' as $$ begin
    return query select max(t.i) filter (where t.i <= p_now), min(t.i) filter (where t.i > p_now)
      from (select (d + p_at) at time zone p_zone as i
        from (select (p_now at time zone p_zone)::date + g as d from generate_series(-8, 8) g) x
        where extract(isodow from d)::int = any (p_days)) t;
  exception when invalid_parameter_value then return query select null::timestamptz, null::timestamptz; end $$`;
// The insert comes first: a person who got a run meanwhile keeps their schedule due.
export const CLAIM = `create function app.claim_each(p_now timestamptz, p_boot uuid, p_slots int)
  returns table (run_id uuid, schedule_id uuid, user_id text) language sql volatile security definer set search_path = '' as $$
  with locked as (
    select s.* from app.schedules s where s.next_due_at <= p_now
      and not exists (select 1 from app.schedule_runs r where r.user_id = s.user_id and r.ended_at is null)
    order by s.next_due_at, s.id for update skip locked),
  due as (
    select l.*, n.prev, n.next, coalesce(n.next - p_now < (n.next - n.prev) / 2, true) as late,
      row_number() over (partition by l.user_id, coalesce(n.next - p_now < (n.next - n.prev) / 2, true) order by l.next_due_at, l.id) as mine
    from locked l cross join lateral app.near(l.at_time, l.days, l.zone, p_now) n),
  picked as (
    (select * from due where not late and mine = 1 order by next_due_at, id limit p_slots) union all select * from due where late),
  made as (
    insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot, ended_at, outcome)
    select id, user_id, coalesce(prev, next_due_at), p_now, p_boot, case when late then p_now end, case when late then 'late' end from picked
    on conflict do nothing returning id, schedule_id, user_id, ended_at),
  moved as (
    update app.schedules s set next_due_at = d.next from due d join made m on m.schedule_id = d.id where s.id = d.id returning s.id)
  select m.id, m.schedule_id, m.user_id from made m where m.ended_at is null and (select count(*) from moved) >= 0 $$`;
const NOW = "2027-01-15T12:00:00Z"; // a Friday, 07:00 in New York

async function suite(config) {
  const db = await setUp(config);
  console.log(`\n== ${config.engine}`);
  const owner = (s) => withOwnerTx(db, async (t) => (await s.execute(t)).rows);
  for (const s of [NEAR, CLAIM, "create unique index one_each on app.schedule_runs (user_id) where ended_at is null"]) await owner(sql.raw(s));
  const each = (d, now, slots) => withSystem(d, async (t) => (await sql`select * from app.claim_each(${now}, ${randomUUID()}, ${slots})`.execute(t)).rows);
  const seed = (people, mine, due, days = "{1,2,3,4,5,6,7}") => owner(sql`insert into app.schedules (user_id, prompt, at_time, days, zone, next_due_at)
    select 'u' || p, 'x', '07:00', ${days}::int[], 'America/New_York', ${due}::timestamptz from generate_series(1, ${people}::int) p, generate_series(1, ${mine}::int)`);
  const wipe = () => owner(sql`delete from app.schedules`);
  const end = () => owner(sql`update app.schedule_runs set ended_at = ${NOW} where ended_at is null`);
  const runs = () => owner(sql`select due_at, outcome from app.schedule_runs order by due_at`);

  await seed(4, 5, NOW);
  const first = await each(db, NOW, 50);
  check("4 people with 5 due each: claimed, people", [first.length, new Set(first.map((r) => r.user_id)).size], [4, 4]);
  check("  again while they run", (await each(db, NOW, 50)).length, 0);
  await end();
  check("  after they end, with 3 slots", (await each(db, NOW, 3)).length, 3);
  await wipe();

  await seed(200, 2, NOW);
  const dbs = config.engine === "postgres" ? await Promise.all(Array.from({ length: 20 }, () => openDatabase(config))) : Array(20).fill(db);
  await Promise.all(dbs.map((d) => withSystem(d, (t) => sql`select 1`.execute(t))));
  // Ten claim, and ten start a run by hand for the same people, as "run now" does.
  const now = (d, u) => withOwnerTx(d, async (t) => (await sql`insert into app.schedule_runs (schedule_id, user_id, due_at, claimed_at, boot)
    select id, user_id, '2027-01-15T12:00:01Z', ${NOW}, ${randomUUID()} from app.schedules where user_id = ${u} limit 1 on conflict do nothing returning id`.execute(t)).rows.length);
  const got = await Promise.all(dbs.map(async (d, i) => {
    let n = 0;
    if (i % 2) { for (let u = i; u <= 200; u += 20) n += await now(d, `u${u}`); return n; }
    for (let r; (r = (await each(d, NOW, 7)).length); ) n += r;
    return n;
  }));
  if (config.engine === "postgres") await Promise.all(dbs.map((d) => d.close()));
  const [t] = await owner(sql`select count(*)::int as runs, count(distinct user_id)::int as people from app.schedule_runs`);
  const [left] = await owner(sql`select count(*)::int n from app.schedules where next_due_at <= ${NOW}`);
  const [byHand] = await owner(sql`select count(*)::int n from app.schedule_runs where due_at = '2027-01-15T12:00:01Z'`);
  check("200 people, claims and runs by hand at once: runs, people", [t.runs, t.people, got.reduce((a, b) => a + b)], [200, 200, 200]);
  check(`  none lost: still due is 400 less the claimed (${byHand.n} by hand)`, left.n, 400 - (200 - byHand.n));
  await wipe();

  await seed(1, 1, "2026-12-01T12:00:00Z");
  check("45 days down, back at 07:00: one run", (await each(db, NOW, 9)).length, 1);
  check("  for the latest time", (await runs())[0].due_at.toISOString(), "2027-01-15T12:00:00.000Z");
  await wipe();
  await seed(1, 1, "2027-01-14T12:00:00Z");
  check("daily, back 4 hours before the next: runs", (await each(db, "2027-01-15T08:00:00Z", 9)).length, 0);
  check("  and one skip", (await runs()).map((r) => r.outcome), ["late"]);
  await wipe();
  await seed(1, 1, "2027-01-15T12:00:00Z", "{1,2,3,4,5}");
  check("weekdays, Friday's run on Saturday morning: runs", (await each(db, "2027-01-16T12:00:00Z", 9)).length, 1);
  await wipe();
  await seed(1, 1, "2027-01-11T12:00:00Z", "{1}");
  check("weekly on Monday, back on Tuesday, then Saturday", [(await each(db, "2027-01-12T12:00:00Z", 9)).length], [1]);
  await wipe();
  await seed(1, 1, "2027-01-11T12:00:00Z", "{1}");
  check("  Saturday", (await each(db, "2027-01-16T12:00:00Z", 9)).length, 0);
  await wipe();
  await owner(sql`insert into app.schedules (user_id, prompt, at_time, days, zone, next_due_at) values ('eve', 'x', '07:00', '{1}', 'Mars/Base', ${NOW})`);
  check("an unknown zone: runs, and next due", [(await each(db, NOW, 9)).length, (await owner(sql`select next_due_at from app.schedules`))[0].next_due_at], [0, null]);
  await db.close();
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
const dir = mkdtempSync(join(tmpdir(), "aios-p6-pglite-"));
try { await suite({ engine: "pglite", pgliteDir: dir }); } finally { rmSync(dir, { recursive: true, force: true }); }
await createPg();
try { await suite(pgConfig); } finally { await dropPg(); console.log("dropped aios_p6_proto"); }
}

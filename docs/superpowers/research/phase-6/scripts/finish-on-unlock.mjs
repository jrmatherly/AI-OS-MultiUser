// Plan 3. What waits for an unlock, on both engines, and three lock orders, on PostgreSQL. Uses the repo's own migrations through 0015.
import { randomBytes, randomUUID } from "node:crypto";
import { check, createPg, dropPg, migrate, openDatabase, pgConfig, sql, withOwnerTx, withUser } from "./lib.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const codeOf = (p) => p.then(() => "ok", (e) => e.code ?? e.message);
const auth = async () => [
  `create table auth."user" (id text primary key, email text, role text, banned boolean, "createdAt" timestamptz default now())`,
  `create table auth.member (id text primary key, "organizationId" text, "userId" text, role text)`,
  `create table auth.team (id text primary key, "organizationId" text, name text)`,
  `create table auth."teamMember" (id text primary key, "teamId" text, "userId" text)`,
  `insert into auth.member values ('m1', 'o', 'ann', 'member'), ('m2', 'o', 'bob', 'member')`,
];
const MIGRATION = [
  `alter table app.schedules add column personal boolean not null default false`,
  `alter table app.schedule_runs add column part_of uuid`,
  `alter table app.schedule_runs drop constraint schedule_runs_kind_check`,
  `alter table app.schedule_runs add constraint schedule_runs_kind_check check (kind in ('due', 'now', 'finish'))`,
  `alter table app.schedule_runs add constraint schedule_runs_part_check check ((kind = 'finish') = (part_of is not null))`,
];
const WAITS = sql`
  select r.id from app.schedule_runs r join app.schedules s on s.id = r.schedule_id
  where s.personal and r.kind <> 'finish' and r.outcome = 'done' and r.sealed is not null
    and not exists (select 1 from app.schedule_runs n where n.schedule_id = r.schedule_id
      and n.kind <> 'finish' and n.outcome = 'done' and n.ended_at > r.ended_at)
    and not exists (select 1 from app.schedule_runs f where f.part_of = r.id
      and (f.ended_at is null or f.outcome = 'done'))`;

async function both(name, config) {
  let db;
  if (config.engine === "pglite") db = await openDatabase(config);
  await migrate(config, { authMigrations: auth, until: "0015_automation" });
  db ??= await openDatabase(config);
  const owner = (s) => withOwnerTx(db, async (t) => (await s.execute(t)).rows);
  for (const s of MIGRATION) await owner(sql.raw(s));
  const schedule = async (personal, user = "ann") => (await owner(sql`
    insert into app.schedules (user_id, sealed, nonce, at_time, days, zone, next_due_at, personal)
    values (${user}, ${randomBytes(9)}, ${randomBytes(12)}, '07:00', '{1}', 'UTC', '2100-01-01', ${personal}) returning id`))[0].id;
  let day = 0;
  const run = async (s, { kind = "due", outcome = "done", partOf = null, sealed = outcome === "done", user = "ann" } = {}) => {
    const at = new Date(Date.UTC(2027, 0, ++day));
    return (await owner(sql`
      insert into app.schedule_runs (schedule_id, user_id, kind, due_at, claimed_at, boot, ended_at, outcome, sealed, nonce, part_of)
      values (${s}, ${user}, ${kind}, ${at}, ${at}, ${randomUUID()}, ${outcome && at}, ${outcome},
        ${sealed ? randomBytes(9) : null}, ${sealed ? randomBytes(12) : null}, ${partOf}) returning id`))[0].id;
  };
  const waiting = (user = "ann") => withUser(db, user, async (t) => (await WAITS.execute(t)).rows.map((r) => r.id));
  console.log(`-- ${name}`);
  const s = await schedule(true);
  const plain = await schedule(false);
  await run(plain);
  check("a schedule without the box leaves nothing waiting", await waiting(), []);
  const first = await run(s);
  check("a finished first part waits", await waiting(), [first]);
  const second = await run(s);
  check("only the newest of a schedule waits", await waiting(), [second]);
  await run(s, { outcome: "failed" });
  check("a later failure leaves the last answer waiting", await waiting(), [second]);
  await run(s, { kind: "finish", outcome: "interrupted", partOf: second });
  check("a second part that was stopped waits again", await waiting(), [second]);
  const going = await run(s, { kind: "finish", outcome: null, partOf: second });
  check("one that is going does not", await waiting(), []);
  await owner(sql`update app.schedule_runs set ended_at = now(), outcome = 'done', sealed = ${randomBytes(9)}, nonce = ${randomBytes(12)} where id = ${going}`);
  check("nor one that is done", await waiting(), []);
  const third = await run(s);
  check("the next first part waits", await waiting(), [third]);
  check("another member sees none of it", await waiting("bob"), []);
  await owner(sql`update app.schedule_runs set sealed = null, nonce = null where id = ${third}`);
  check("an answer past the kept days does not wait", await waiting(), []);
  check("a finish names its first part", await codeOf(run(s, { kind: "finish" })), "23514");
  return { db, owner, schedule, run };
}

const lite = await both("PGlite", { engine: "pglite", pgliteDir: `memory://${randomUUID()}`, connectTimeoutMs: 10000 });
await lite.db.close();
await createPg();
try {
  const { db, owner, schedule, run } = await both("PostgreSQL", pgConfig);
  const other = await openDatabase(pgConfig);
  const s = await schedule(true, "bob");
  const [a, b] = [await run(s, { user: "bob" }), await run(s, { user: "bob" })];
  await owner(sql`insert into app.automation_keys (user_id, own, own_nonce, server) values ('bob', ${randomBytes(48)}, ${randomBytes(12)}, ${randomBytes(60)})`);
  const P = sql`select pg_advisory_xact_lock(7301016, hashtext('bob'))`;
  const S = sql`select 1 from app.schedules where user_id = 'bob' order by id for update`;
  const K = sql`update app.automation_keys set created_at = now() where user_id = 'bob'`;
  const R = (id) => sql`update app.schedule_runs set opened_at = now() where id = ${id}`;
  /** Two transactions, each a list of statements with a pause after the first. */
  const race = async (x, y) => {
    const go = (d, [head, ...rest]) => withOwnerTx(d, async (t) => { for (const q of [].concat(head)) await q.execute(t); await wait(250); for (const q of rest) await q.execute(t); });
    return (await Promise.all([codeOf(go(db, x)), codeOf(go(other, y))])).sort();
  };
  const DEAD = ["40P01", "ok"], FINE = ["ok", "ok"];
  // Someone who leaves: schedules_clear locks the schedules, then changes the folder's key.
  check("new personal key, folder key before the schedules, against a clear", await race([[P, K], S, R(a)], [S, K]), DEAD);
  check("  the schedules first", await race([[P, S], K, R(a)], [S, K]), FINE);
  // The sweep locks every schedule, then empties old answers in any order.
  check("new personal key without the schedules, against a sweep", await race([[P, R(a)], R(b)], [[S, R(b)], R(a)]), DEAD);
  check("  the schedules first", await race([[P, S], R(a), R(b)], [[S, R(b)], R(a)]), FINE);
  // purge_personal takes the person's lock, then the schedules.
  check("a finish with the schedule before the person's lock, against a purge", await race([[S], P, R(a)], [[P], S]), DEAD);
  check("  the person's lock first", await race([[P], S, R(a)], [[P], S]), FINE);
  await Promise.all([db.close(), other.close()]);
} finally { await dropPg(); console.log("dropped aios_p6_proto"); }

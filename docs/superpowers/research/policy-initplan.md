# Policy functions as an InitPlan: measurement

Date: 2026-11-29. Task 12b, step 4. Ran it: every number below came from the script at the end of this page.

## Question

The row-level security policies of migrations 0002 and 0004 called `app.current_user_id()`, `app.is_member()` and `app.org_roles()` directly. Does writing each as a scalar subquery, `(select app.is_member())`, move it out of the per-row filter into an `InitPlan` that runs once per query, and does that make reads faster?

## Result

Kept. The plan moved each call to an `InitPlan`, and every median dropped by more than its run-to-run spread.

| Reader | Query | Before: median (spread) | After: median (spread) |
|---|---|---|---|
| member, role `member` | `select count(*) from app.notes` | 94.994 ms (3.791) | 3.530 ms (0.798) |
| admin, role `admin` | `select count(*) from app.notes` | 124.905 ms (20.535) | 3.404 ms (0.085) |
| member, role `member` | `select count(*) from app.audit_log` | 1491.748 ms (211.207) | 1261.603 ms (103.651) |
| admin, role `admin` | `select count(*) from app.audit_log` | 192.409 ms (7.223) | 4.694 ms (0.077) |

Execution time from `explain (analyze, buffers)`, one warm-up run and then five, median and spread (largest minus smallest) of the five. Before and after ran in one session with the same settings and the same rows, with the policies changed by `alter policy` in between.

Raw runs, in milliseconds:

| Reader, table | Before | After |
|---|---|---|
| member, notes | 94.949, 96.861, 93.070, 94.994, 95.230 | 4.137, 3.686, 3.530, 3.379, 3.339 |
| member, audit_log | 1487.003, 1491.748, 1557.380, 1486.175, 1697.382 | 1328.935, 1360.172, 1261.603, 1256.521, 1258.801 |
| admin, notes | 134.070, 124.905, 113.535, 122.716, 125.150 | 3.381, 3.417, 3.419, 3.404, 3.334 |
| admin, audit_log | 197.413, 193.947, 192.409, 190.198, 190.190 | 4.721, 4.694, 4.671, 4.644, 4.696 |

A second run on a fresh database, migrated with the rewritten 0002 and 0004 as committed, planned all four queries with an `InitPlan`: member notes 4.035 ms (0.172), member audit_log 1300.778 ms (162.089), admin notes 3.332 ms (0.026), admin audit_log 4.644 ms (0.113).

## Where the function sits in the plan

- Before: in the `Filter` of the `Seq Scan`, so it runs once per row. `app.is_member()` and `app.org_roles()` carry `set search_path`, which stops PostgreSQL from inlining them, so each row pays a function call and a scan of `auth.member`. Buffers show it: 50,569 shared hits for 50,000 notes before, 570 after, which is the table's own pages.
- After: as `InitPlan 1` and `InitPlan 2`, referenced in the filter as `(InitPlan n).col1`. `app.current_user_id()` was inlined before (`NULLIF(current_setting(...))` per row) and is an `InitPlan` after.

## What limits the number

- It measures per-row function overhead, not a production workload: 50,000 rows, all in shared buffers, on a laptop container. Measured on this machine only: PostgreSQL 18.7 (Debian, aarch64) in a local `postgres:18` container on an Apple M3 Pro.
- Schema `auth` held the core test stubs, with no index on `auth.member`. Better Auth's real tables have other indexes, so the per-call cost before the rewrite would differ. The rewrite removes the calls, so the direction holds.
- A member who is not an admin still pays about 25 µs per audit row after the rewrite. That cost is `app.in_team(data->>'teamId')`, which takes a column and stays in the row filter as the brief says. The member's audit read dropped only by the share `app.org_roles()` had (230 ms, larger than the 211 ms spread before and the 104 ms after). Closing the rest needs a different policy shape, such as the reader's team ids computed once and compared with `= any(...)`. Not done here.
- Every audit row in the seed had empty `data`, so no row was team-visible and the member's count was 0.

## Commands

Run from the repository root after `pnpm --filter @aios/core build`, against the test server's superuser URL. The script creates a database named `policy_initplan_<uuid>`, migrates it with `migrate` from `@aios/core` and the core stub auth tables, seeds as `aios_owner`, measures as `aios_app` with `app.user_id` set to a member, and drops the database in `finally`.

```sh
node measure.mjs "$PWD" postgres://postgres:test@localhost:54329/postgres > measure.json
```

The seed, as `aios_owner` (the audit rows through the head check, each chaining onto the last):

```sql
insert into app.notes (scope, path, title, head_revision)
  select 'org', 'n' || g || '.md', 'N', 1 from generate_series(1, 50000) g;
do $$ declare h bytea; begin
  for i in 1..50000 loop
    h := coalesce(app.audit_head(), decode(repeat('00', 32), 'hex'));
    insert into app.audit_log (seq, at, type, data, prev_hash, hash)
    values (nextval('app.audit_log_seq_seq'), now(), 'import', '{}', h, sha256(h));
  end loop; end $$;
analyze app.notes;
analyze app.audit_log;
```

## Plans

One run of each, from the first measurement.

### Before, member user, app.notes

```text
Aggregate  (cost=26860.67..26860.68 rows=1 width=8) (actual time=94.941..94.941 rows=1.00 loops=1)
  Buffers: shared hit=50569
  ->  Seq Scan on notes  (cost=0.00..26819.00 rows=16667 width=0) (actual time=0.017..93.802 rows=50000.00 loops=1)
        Filter: (((scope = 'team'::text) AND app.in_team(team_id)) OR ((scope = 'personal'::text) AND (owner_id = NULLIF(current_setting('app.user_id'::text, true), ''::text))) OR ((scope = 'org'::text) AND app.is_member()))
        Buffers: shared hit=50569
Planning Time: 0.062 ms
Execution Time: 94.949 ms
```

### After, member user, app.notes

```text
Aggregate  (cost=14131.77..14131.78 rows=1 width=8) (actual time=4.127..4.128 rows=1.00 loops=1)
  Buffers: shared hit=570
  InitPlan 1
    ->  Result  (cost=0.00..0.01 rows=1 width=32) (never executed)
  InitPlan 2
    ->  Result  (cost=0.00..0.26 rows=1 width=1) (actual time=0.012..0.012 rows=1.00 loops=1)
          Buffers: shared hit=1
  ->  Seq Scan on notes  (cost=0.00..14069.00 rows=25000 width=0) (actual time=0.016..2.981 rows=50000.00 loops=1)
        Filter: (((scope = 'team'::text) AND app.in_team(team_id)) OR ((scope = 'personal'::text) AND (owner_id = (InitPlan 1).col1)) OR ((scope = 'org'::text) AND (InitPlan 2).col1))
        Buffers: shared hit=570
Planning Time: 0.049 ms
Execution Time: 4.137 ms
```

### Before, member user, app.audit_log

```text
Aggregate  (cost=26562.50..26562.51 rows=1 width=8) (actual time=1486.996..1486.996 rows=1.00 loops=1)
  Buffers: shared hit=150770
  ->  Seq Scan on audit_log  (cost=0.00..26520.00 rows=17000 width=0) (actual time=1486.995..1486.995 rows=0.00 loops=1)
        Filter: ((app.org_roles() && '{owner,admin}'::text[]) OR app.in_team((data ->> 'teamId'::text)))
        Rows Removed by Filter: 50000
        Buffers: shared hit=150770
Planning Time: 0.026 ms
Execution Time: 1487.003 ms
```

### After, member user, app.audit_log

```text
Aggregate  (cost=14062.76..14062.77 rows=1 width=8) (actual time=1328.924..1328.924 rows=1.00 loops=1)
  Buffers: shared hit=100771
  InitPlan 1
    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.022..0.022 rows=1.00 loops=1)
          Buffers: shared hit=1
  ->  Seq Scan on audit_log  (cost=0.00..14020.00 rows=17000 width=0) (actual time=1328.922..1328.922 rows=0.00 loops=1)
        Filter: (((InitPlan 1).col1 && '{owner,admin}'::text[]) OR app.in_team((data ->> 'teamId'::text)))
        Rows Removed by Filter: 50000
        Buffers: shared hit=100771
Planning Time: 0.028 ms
Execution Time: 1328.935 ms
```

### Before, admin user, app.audit_log

```text
Aggregate  (cost=26562.50..26562.51 rows=1 width=8) (actual time=197.404..197.404 rows=1.00 loops=1)
  Buffers: shared hit=50770
  ->  Seq Scan on audit_log  (cost=0.00..26520.00 rows=17000 width=0) (actual time=0.037..196.058 rows=50000.00 loops=1)
        Filter: ((app.org_roles() && '{owner,admin}'::text[]) OR app.in_team((data ->> 'teamId'::text)))
        Buffers: shared hit=50770
Planning Time: 0.042 ms
Execution Time: 197.413 ms
```

### After, admin user, app.audit_log

```text
Aggregate  (cost=14062.76..14062.77 rows=1 width=8) (actual time=4.716..4.717 rows=1.00 loops=1)
  Buffers: shared hit=771
  InitPlan 1
    ->  Result  (cost=0.00..0.26 rows=1 width=32) (actual time=0.013..0.013 rows=1.00 loops=1)
          Buffers: shared hit=1
  ->  Seq Scan on audit_log  (cost=0.00..14020.00 rows=17000 width=0) (actual time=0.015..3.680 rows=50000.00 loops=1)
        Filter: (((InitPlan 1).col1 && '{owner,admin}'::text[]) OR app.in_team((data ->> 'teamId'::text)))
        Buffers: shared hit=771
Planning Time: 0.017 ms
Execution Time: 4.721 ms
```

## Script

```js
// Measures the policy rewrite of Task 12b step 4 in a throwaway database.
// Usage: node measure.mjs <repo> <superuser url>
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const [repo, superUrl] = process.argv.slice(2);
const require = createRequire(`${repo}/packages/core/package.json`);
const pg = require("pg");
const { migrate } = await import(`${repo}/packages/core/dist/index.js`);

const database = `policy_initplan_${randomUUID().replaceAll("-", "")}`;
const urlAs = (user, password) => {
  const u = new URL(superUrl);
  u.pathname = `/${database}`;
  if (user) {
    u.username = user;
    u.password = password;
  }
  return u.toString();
};
const run = async (url, statements) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    for (const s of statements) await c.query(s);
  } finally {
    await c.end();
  }
};

// Same roles and passwords as packages/core/src/testing/engines.ts.
await run(superUrl, [`create database "${database}" owner aios_owner`]);
const out = { database };
try {
  await run(urlAs(), ["create schema auth authorization aios_auth"]);
  const config = {
    publicUrl: "http://localhost:8787",
    authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
    passwordLogin: true,
    oidcProviders: [],
    personalKeyPepper: Buffer.alloc(32),
    personalIdleSeconds: 900,
    clientIpHeader: "x-real-ip",
    engine: "postgres",
    databaseUrl: urlAs("aios_app", "aios-app-test"),
    authDatabaseUrl: urlAs("aios_auth", "aios-auth-test"),
    migrateDatabaseUrl: urlAs("aios_owner", "aios-owner-test"),
  };
  // The stub auth tables of engines.ts, which imports vitest and so is not loaded here.
  await migrate(config, {
    authMigrations: async () => [
      `create table if not exists auth."user" (id text primary key, email text)`,
      `create table if not exists auth.member (id text primary key, "organizationId" text, "userId" text, role text)`,
      `create table if not exists auth.team (id text primary key, "organizationId" text, name text)`,
      `create table if not exists auth."teamMember" (id text primary key, "teamId" text, "userId" text)`,
    ],
  });

  const c = new pg.Client({ connectionString: urlAs() });
  await c.connect();
  const q = (s) => c.query(s);
  out.version = (await q("select version() as v")).rows[0].v;
  await q(`set role aios_auth`);
  await q(`insert into auth.member (id, "organizationId", "userId", role) values
    ('m1', 'o1', 'member-user', 'member'), ('m2', 'o1', 'admin-user', 'admin')`);
  await q(`reset role`);
  await q(`set role aios_owner`);
  await q(`insert into app.notes (scope, path, title, head_revision)
    select 'org', 'n' || g || '.md', 'N', 1 from generate_series(1, 50000) g`);
  await q(`do $$ declare h bytea; begin
    for i in 1..50000 loop
      h := coalesce(app.audit_head(), decode(repeat('00', 32), 'hex'));
      insert into app.audit_log (seq, at, type, data, prev_hash, hash)
      values (nextval('app.audit_log_seq_seq'), now(), 'import', '{}', h, sha256(h));
    end loop; end $$`);
  await q(`analyze app.notes`);
  await q(`analyze app.audit_log`);
  await q(`reset role`);

  const queries = {
    notes: "explain (analyze, buffers) select count(*) from app.notes",
    audit_log: "explain (analyze, buffers) select count(*) from app.audit_log",
  };
  const measure = async (label) => {
    const result = {};
    await q("set role aios_app");
    for (const user of ["member-user", "admin-user"]) {
      await q(`select set_config('app.user_id', '${user}', false)`);
      for (const [table, sql] of Object.entries(queries)) {
        await q(sql); // warm-up
        const times = [];
        let plan;
        for (let i = 0; i < 5; i++) {
          const lines = (await q(sql)).rows.map((r) => r["QUERY PLAN"]);
          plan ??= lines.join("\n");
          const m = lines.join("\n").match(/Execution Time: ([\d.]+) ms/);
          times.push(Number(m[1]));
        }
        const sorted = [...times].sort((a, b) => a - b);
        result[`${user} ${table}`] = {
          times,
          median: sorted[2],
          spread: Number((sorted[4] - sorted[0]).toFixed(3)),
          plan,
        };
      }
    }
    await q("reset role");
    out[label] = result;
  };

  await measure("before");
  // Owner-made, as the migrations do; the same session runs both sets.
  await q("set role aios_owner");
  for (const s of [
    `alter policy org_read on app.notes using (scope = 'org' and (select app.is_member()))`,
    `alter policy org_insert on app.notes with check (scope = 'org' and (select app.org_roles()) && array['owner', 'admin', 'editor'])`,
    `alter policy org_update on app.notes using (scope = 'org' and (select app.org_roles()) && array['owner', 'admin', 'editor'])`,
    `alter policy personal_read on app.notes using (scope = 'personal' and owner_id = (select app.current_user_id()))`,
    `alter policy personal_insert on app.notes with check (scope = 'personal' and owner_id = (select app.current_user_id()))`,
    `alter policy personal_update on app.notes using (scope = 'personal' and owner_id = (select app.current_user_id()))`,
    `alter policy audit_read on app.audit_log using ((select app.org_roles()) && array['owner', 'admin'] or app.in_team(data->>'teamId'))`,
  ])
    await q(s);
  await q("reset role");
  await measure("after");
  await c.end();
} finally {
  await run(superUrl, [`drop database if exists "${database}" with (force)`]);
}
console.log(JSON.stringify(out, null, 2));
```

import { sql, type Transaction } from "kysely";

// Runs as aios_owner. Lock order: whatever touches a schedule and its run locks
// the schedule's row first, and whatever waits for several locks them by id. The
// claim skips a locked one instead. A run row's id is the meter's run id. The
// time is always the caller's. Errcode AIO03: not allowed. No function returns a
// prompt, a name or an answer.

const me = sql`(select app.current_user_id())`;

const refuse = `raise exception 'Not allowed' using errcode = 'AIO03';`;
const systemOnly = `if app.current_user_id() is not null then ${refuse} end if;`;
const adminOnly = `if app.current_user_id() is null
        or not (app.org_roles() && array['owner', 'admin']) then ${refuse} end if;`;

/** Locks the rows of app.schedules `s` that `where` names. */
const lockSchedules = (where: string) =>
  `perform 1 from app.schedules s where ${where} order by s.id for update;`;

/** Deletes the schedules and the schedule key of the person `id` names. The runs go by cascade. */
const purge = (id: string) => `${lockSchedules(`s.user_id = ${id}`)}
      delete from app.schedule_keys k where k.user_id = ${id};
      delete from app.schedules s where s.user_id = ${id};`;

type Fn = { name: string; args: string; returns: string; body: string };

/** Each is `security definer`, and `aios_app` alone may run it. */
const functions: Fn[] = [
  {
    // One statement. Only the schedules whose run was inserted move, so a person
    // who got a run meanwhile keeps theirs due.
    name: "schedules_claim",
    args: "p_now timestamptz, p_boot uuid, p_slots int",
    returns: "table (run_id uuid, schedule_id uuid, user_id text)",
    body: `begin
      ${systemOnly}
      return query
      with locked as (
        select s.* from app.schedules s
        where s.next_due_at <= p_now
          and exists (select 1 from app.schedule_settings c
            where not c.stopped and c.month_micros is not null)
          and not exists (select 1 from app.schedule_runs r
            where r.user_id = s.user_id and r.ended_at is null)
        order by s.next_due_at, s.id for update of s skip locked),
      due as (
        select l.id, l.user_id, l.next_due_at, n.prev, n.next,
          -- Nearer the next time than the last: too late to run, so it is recorded as skipped.
          n.next - p_now < (n.next - n.prev) / 2 as late
        from locked l
        cross join lateral app.schedule_near(l.at_time, l.days, l.zone, p_now) n),
      ranked as (
        select d.*, row_number() over (
          partition by d.user_id, d.late order by d.next_due_at, d.id) as nth
        from due d where d.next is not null),
      made as (
        insert into app.schedule_runs
          (schedule_id, user_id, kind, due_at, claimed_at, boot, ended_at, outcome, reason)
        (select k.id, k.user_id, 'due', k.prev, p_now, p_boot, null::timestamptz, null, null
          from (select * from ranked k where not k.late and k.nth = 1
            order by k.next_due_at, k.id limit p_slots) k
          -- In one order, so two claims that insert runs for the same people cannot deadlock.
          order by k.user_id)
        union all
        select k.id, k.user_id, 'due', k.prev, p_now, p_boot, p_now, 'skipped', 'late'
          from ranked k where k.late
        on conflict do nothing
        returning id, schedule_id, user_id, ended_at),
      moved as (
        update app.schedules s set next_due_at = d.next
        from due d join made m on m.schedule_id = d.id where s.id = d.id),
      lost as (
        update app.schedules s set paused = 'zone', next_due_at = null
        from due d where s.id = d.id and d.next is null)
      select m.id, m.schedule_id, m.user_id from made m where m.ended_at is null;
    end`,
  },
  {
    name: "schedules_interrupt",
    args: "p_now timestamptz, p_boot uuid",
    returns: "int",
    body: `declare
      n int;
    begin
      ${systemOnly}
      -- Every schedule, and before any run changes: a claim can hold one of these
      -- and wait for a run that ends here. A run that began meanwhile ends too.
      ${lockSchedules("true")}
      update app.schedule_runs r
        set ended_at = p_now, outcome = 'interrupted', reason = 'restart'
        where r.ended_at is null and r.boot <> p_boot;
      get diagnostics n = row_count;
      return n;
    end`,
  },
  {
    name: "schedules_sweep",
    args: "p_now timestamptz",
    returns: "int",
    body: `declare
      keep int;
      n int;
    begin
      ${systemOnly}
      -- Every schedule, for a moment: any of them may change below.
      ${lockSchedules("true")}
      delete from app.schedules s
        where not exists (select 1 from auth.member m where m."userId" = s.user_id);
      delete from app.schedule_keys k
        where not exists (select 1 from auth.member m where m."userId" = k.user_id);
      -- A turn is at most an hour and a start takes minutes, so nobody runs one this old.
      update app.schedule_runs r
        set ended_at = p_now, outcome = 'interrupted', reason = 'restart'
        where r.ended_at is null and r.claimed_at < p_now - interval '2 hours';
      -- Before the deletion below, which takes the runs this reads.
      update app.schedules s set paused = 'unread', next_due_at = null
        where s.paused is null and exists (select 1 from app.schedule_runs r
          where r.schedule_id = s.id and r.outcome = 'done' and r.opened_at is null
            and r.ended_at > s.last_opened_at
            and r.ended_at < p_now - interval '30 days');
      get diagnostics n = row_count;
      select c.keep_days into keep from app.schedule_settings c;
      update app.schedule_runs r set sealed = null, nonce = null
        where r.sealed is not null and r.ended_at < p_now - make_interval(days => keep);
      -- Two months, so that a month's cost stays whole.
      delete from app.schedule_runs r where r.ended_at < p_now - interval '62 days';
      return n;
    end`,
  },
  {
    // Returns how many schedules went.
    name: "schedules_clear",
    args: "p_user text",
    returns: "int",
    body: `declare
      n int;
    begin
      ${systemOnly}
      if p_user is null
        or exists (select 1 from auth.member m where m."userId" = p_user) then
        ${refuse}
      end if;
      ${purge("p_user")}
      get diagnostics n = row_count;
      return n;
    end`,
  },
  {
    name: "schedules_overview",
    args: "p_from timestamptz, p_to timestamptz",
    returns: `table (id uuid, user_id text, at_time time, days int[], zone text,
      paused text, next_due_at timestamptz, last_outcome text, last_reason text,
      last_ended_at timestamptz, spent bigint)`,
    body: `begin
      ${adminOnly}
      return query
      select s.id, s.user_id, s.at_time, s.days, s.zone, s.paused, s.next_due_at,
        l.outcome, l.reason, l.ended_at,
        (select coalesce(sum(u.cost_micros), 0)::bigint
          from app.schedule_runs r join app.assistant_usage u on u.run_id = r.id
          where r.schedule_id = s.id and u.user_id = s.user_id
            and u.at >= p_from and u.at < p_to)
      from app.schedules s
      left join lateral (select r.outcome, r.reason, r.ended_at
        from app.schedule_runs r
        where r.schedule_id = s.id and r.ended_at is not null
        order by r.ended_at desc limit 1) l on true
      order by s.user_id, s.created_at, s.id;
    end`,
  },
  {
    name: "schedules_skip_missed",
    args: "p_now timestamptz",
    returns: "void",
    body: `begin
      ${adminOnly}
      ${lockSchedules("s.next_due_at <= p_now")}
      update app.schedules s set next_due_at = d.next,
          paused = case when d.next is null then 'zone' end
        from (select o.id, n.next from app.schedules o
          cross join lateral app.schedule_near(o.at_time, o.days, o.zone, p_now) n
          where o.next_due_at <= p_now) d
        where s.id = d.id;
    end`,
  },
];

const micros = "between 0 and 1000000000000";

const statements = [
  sql`
    create table app.schedule_keys (
      user_id text primary key,
      wrapped bytea not null check (octet_length(wrapped) = 60),
      created_at timestamptz not null default now()
    )`,
  sql`
    create table app.schedules (
      id uuid primary key default gen_random_uuid(),
      user_id text not null,
      sealed bytea not null,
      nonce bytea not null check (octet_length(nonce) = 12),
      at_time time not null,
      days int[] not null, -- 1 is Monday, 7 is Sunday
      zone text not null,
      mail boolean not null default true,
      next_due_at timestamptz,
      paused text check (paused in ('person', 'failures', 'unread', 'zone')),
      failures int not null default 0 check (failures >= 0),
      last_opened_at timestamptz not null default now(),
      created_at timestamptz not null default now(),
      unique (id, user_id), -- for the runs' foreign key
      check ((next_due_at is null) = (paused is not null)),
      -- As many days as there are different ones, so none comes twice.
      check (cardinality(days) > 0 and days <@ array[1, 2, 3, 4, 5, 6, 7]
        and cardinality(days) = ${sql.raw(
          [1, 2, 3, 4, 5, 6, 7]
            .map((d) => `(${d} = any (days))::int`)
            .join(" + "),
        )})
    )`,
  sql`create index schedules_due on app.schedules (next_due_at)`,
  sql`
    create table app.schedule_runs (
      id uuid primary key default gen_random_uuid(),
      schedule_id uuid not null,
      user_id text not null,
      kind text not null check (kind in ('due', 'now')),
      due_at timestamptz not null,
      claimed_at timestamptz not null,
      boot uuid not null, -- the start of the server that claimed it
      started_at timestamptz,
      ended_at timestamptz,
      outcome text check (outcome in ('done', 'failed', 'skipped', 'interrupted')),
      reason text,
      team_ids text[],
      sealed bytea,
      nonce bytea check (octet_length(nonce) = 12),
      opened_at timestamptz,
      unique (schedule_id, kind, due_at), -- kind: one by hand never holds up a due one
      -- With the person, since a foreign key's check goes round row-level security.
      foreign key (schedule_id, user_id) references app.schedules (id, user_id)
        on delete cascade,
      check ((ended_at is null) = (outcome is null)),
      check ((sealed is null) = (nonce is null)),
      -- Not a plain "=", which a run still going, with no outcome, would pass.
      check (sealed is null or outcome is not distinct from 'done')
    )`,
  sql`
    create unique index schedule_runs_one_going on app.schedule_runs (user_id)
    where ended_at is null`,
  sql`
    create table app.schedule_settings (
      id boolean primary key default true check (id),
      stopped boolean not null default false,
      month_micros bigint check (month_micros ${sql.raw(micros)}), -- null: nothing runs yet
      run_micros bigint not null default 1000000 check (run_micros ${sql.raw(micros)}),
      keep_days int not null default 30 check (keep_days between 1 and 30),
      set_by text,
      set_at timestamptz not null default now()
    )`,
  sql`insert into app.schedule_settings default values`,
  sql`alter table app.assistant_usage add column background boolean not null default false`,
  ...[
    "schedule_keys",
    "schedules",
    "schedule_runs",
    "schedule_settings",
  ].flatMap((t) => [
    sql`alter table ${sql.table(`app.${t}`)} enable row level security`,
    sql`alter table ${sql.table(`app.${t}`)} force row level security`,
  ]),
  ...["schedule_keys", "schedules", "schedule_runs"].flatMap((t) => [
    sql`
      create policy ${sql.ref(`${t}_read`)} on ${sql.table(`app.${t}`)} for select
      using (user_id = ${me})`,
    sql`
      create policy ${sql.ref(`${t}_insert`)} on ${sql.table(`app.${t}`)} for insert
      with check (user_id = ${me} and (select app.is_member()))`,
  ]),
  // Membership is in the check and not in using, where a write by someone who has
  // left would change nothing and look like a success.
  ...["schedules", "schedule_runs"].map(
    (t) => sql`
      create policy ${sql.ref(`${t}_update`)} on ${sql.table(`app.${t}`)} for update
      using (user_id = ${me})
      with check (user_id = ${me} and (select app.is_member()))`,
  ),
  sql`
    create policy schedules_delete on app.schedules for delete
    using (user_id = ${me} and (select app.is_member()))`,
  sql`
    create policy schedule_settings_read on app.schedule_settings for select
    using (${me} is not null)`,
  sql`
    create policy schedule_settings_update on app.schedule_settings for update
    using ((select app.org_roles()) && array['owner', 'admin'])
    with check (set_by = ${me}
      and (select app.org_roles()) && array['owner', 'admin'])`,
  sql`grant select, insert on app.schedule_keys to aios_app`,
  sql`grant select, insert, update, delete on app.schedules to aios_app`,
  sql`grant select, insert, update on app.schedule_runs to aios_app`,
  sql`grant select, update on app.schedule_settings to aios_app`,
  // The last due time not after p_now and the first after it, both null for an
  // unknown zone. Eight days each way hold a weekly schedule's two.
  // `rows 1` is the truth. At the default of 1000 PostgreSQL compiles the claim
  // (JIT) each time, which costs more than the claim.
  sql`
    create function app.schedule_near(p_at time, p_days int[], p_zone text, p_now timestamptz)
    returns table (prev timestamptz, next timestamptz)
    language plpgsql stable rows 1 set search_path = ''
    as $$ begin
      return query
      select max(t.i) filter (where t.i <= p_now), min(t.i) filter (where t.i > p_now)
      from (
        select (x.d + p_at) at time zone p_zone as i
        from (select (p_now at time zone p_zone)::date + g as d
          from generate_series(-8, 8) g) x
        where extract(isodow from x.d)::int = any (p_days)) t;
    exception when invalid_parameter_value then
      return query select null::timestamptz, null::timestamptz;
    end $$`,
  ...functions.map(({ name, args, returns, body }) =>
    sql.raw(`
      create function app.${name}(${args}) returns ${returns}
      language plpgsql security definer set search_path = ''
      as $$ #variable_conflict use_column
      ${body} $$`),
  ),
  ...["schedule_near", ...functions.map((f) => f.name)].flatMap((name) => [
    sql.raw(`revoke execute on function app.${name} from public`),
    sql.raw(`grant execute on function app.${name} to aios_app`),
  ]),
  // As in 0011, and the schedules, their runs and their key go too.
  sql.raw(`
    create or replace function app.purge_personal(target_user_id text) returns int
    language plpgsql security definer set search_path = ''
    as $$ declare
      purged int;
    begin
      if app.current_user_id() is null
        or not (app.org_roles() && array['owner', 'admin']) then
        raise exception 'Only an owner or admin may purge' using errcode = 'AIO01';
      end if;
      if exists (select 1 from auth.member m where m."userId" = target_user_id) then
        raise exception 'The user is still a member' using errcode = 'AIO02';
      end if;
      perform pg_advisory_xact_lock(7301016, hashtext(target_user_id));
      delete from app.notes n where n.scope = 'personal' and n.owner_id = target_user_id;
      get diagnostics purged = row_count;
      delete from app.user_keys k where k.user_id = target_user_id;
      delete from app.vault_keys k where k.user_id = target_user_id;
      delete from app.assistant_notices a where a.user_id = target_user_id;
      ${purge("target_user_id")}
      return purged;
    end $$`),
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

import { sql, type Transaction } from "kysely";

// Runs as aios_owner. The lock order is 0014's: every function below has its
// schedule locks before it changes a folder key. The other way deadlocks with
// the sweep, which holds every schedule first.

const me = sql`(select app.current_user_id())`;

const refuse = `raise exception 'Not allowed' using errcode = 'AIO03';`;
const systemOnly = `if app.current_user_id() is not null then ${refuse} end if;`;

/** Locks the rows of app.schedules `s` that `where` names. */
const lockSchedules = (where: string) =>
  `perform 1 from app.schedules s where ${where} order by s.id for update;`;

/** Deletes the schedules and the schedule key of the person `id` names. The runs go by cascade. */
const purge = (id: string) => `${lockSchedules(`s.user_id = ${id}`)}
      delete from app.schedule_keys k where k.user_id = ${id};
      delete from app.schedules s where s.user_id = ${id};`;

const statements = [
  sql`
    create table app.automation_keys (
      user_id text primary key,
      -- The folder's key sealed under the person's own, with its tag.
      own bytea not null check (octet_length(own) = 48),
      own_nonce bytea not null check (octet_length(own_nonce) = 12),
      server bytea check (octet_length(server) = 60), -- null: the folder is off
      created_at timestamptz not null default now()
    )`,
  sql`alter table app.automation_keys enable row level security`,
  sql`alter table app.automation_keys force row level security`,
  sql`
    create policy automation_keys_read on app.automation_keys for select
    using (user_id = ${me})`,
  sql`
    create policy automation_keys_insert on app.automation_keys for insert
    with check (user_id = ${me} and (select app.is_member()))`,
  // Membership is in the check and not in using, as in 0014.
  sql`
    create policy automation_keys_update on app.automation_keys for update
    using (user_id = ${me})
    with check (user_id = ${me} and (select app.is_member()))`,
  sql`grant select, insert, update on app.automation_keys to aios_app`,
  sql`alter table app.schedule_runs add column read_folder boolean not null default false`,
  // As in 0014, and the server's copy of a folder key goes with the member.
  sql.raw(`
    create or replace function app.schedules_sweep(p_now timestamptz) returns int
    language plpgsql security definer set search_path = ''
    as $$ #variable_conflict use_column
    declare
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
      -- Their own copy stays, for someone who comes back. A purge takes it.
      update app.automation_keys k set server = null
        where k.server is not null
          and not exists (select 1 from auth.member m where m."userId" = k.user_id);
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
    end $$`),
  sql.raw(`
    create or replace function app.schedules_clear(p_user text) returns int
    language plpgsql security definer set search_path = ''
    as $$ #variable_conflict use_column
    declare
      n int;
    begin
      ${systemOnly}
      if p_user is null
        or exists (select 1 from auth.member m where m."userId" = p_user) then
        ${refuse}
      end if;
      ${lockSchedules("s.user_id = p_user")}
      update app.automation_keys k set server = null where k.user_id = p_user;
      ${purge("p_user")}
      get diagnostics n = row_count;
      return n;
    end $$`),
  // As in 0014, and both copies of the folder key go.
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
      delete from app.automation_keys k where k.user_id = target_user_id;
      return purged;
    end $$`),
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

import { sql, type Transaction } from "kysely";

// Runs as aios_owner. The policy functions are security invoker, so they read
// schema auth with aios_app's own grant, and each fails closed without a user.
// search_path is pinned so a caller's path cannot reroute a name or operator.
const statements = [
  sql`
    create function app.is_member() returns boolean
    language sql stable security invoker set search_path = ''
    as $$
      select app.current_user_id() is not null and exists (
        select 1 from auth.member m where m."userId" = app.current_user_id())
    $$`,
  sql`
    create function app.org_roles() returns text[]
    language sql stable security invoker set search_path = ''
    as $$
      select coalesce(array_agg(r), '{}') from auth.member m
      cross join unnest(string_to_array(m.role, ',')) as r
      where app.current_user_id() is not null and m."userId" = app.current_user_id()
    $$`,
  sql`
    create function app.in_team(team_id text) returns boolean
    language sql stable security invoker set search_path = ''
    as $$
      select app.current_user_id() is not null and exists (
        select 1 from auth."teamMember" tm
        join auth.team t on t.id = tm."teamId"
        join auth.member m
          on m."organizationId" = t."organizationId" and m."userId" = tm."userId"
        where tm."teamId" = in_team.team_id and tm."userId" = app.current_user_id())
    $$`,
  sql`
    create table app.notes (
      id uuid primary key default gen_random_uuid(),
      scope text not null check (scope in ('org', 'team', 'personal')),
      team_id text,
      owner_id text,
      tier text check (tier in ('standard', 'automation', 'vault')),
      path text,
      title text,
      head_revision int not null,
      search tsvector,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      deleted_at timestamptz,
      check (case scope
        when 'org' then team_id is null and owner_id is null and tier is null
          and path is not null and title is not null
        when 'team' then team_id is not null and owner_id is null and tier is null
          and path is not null and title is not null
        when 'personal' then team_id is null and owner_id is not null
          and tier is not null and path is null and title is null and search is null
      end)
    )`,
  sql`
    create unique index notes_path on app.notes (scope, team_id, path) nulls not distinct
    where scope <> 'personal' and deleted_at is null`,
  sql`create index notes_owner on app.notes (owner_id) where scope = 'personal'`,
  sql`create index notes_search on app.notes using gin (search)`,
  sql`
    create table app.note_revisions (
      note_id uuid not null references app.notes (id) on delete cascade,
      revision int not null,
      author_id text not null,
      created_at timestamptz not null default now(),
      body text,
      ciphertext bytea,
      nonce bytea,
      size int not null check (size >= 0),
      primary key (note_id, revision),
      check (revision >= 1),
      check ((body is null) <> (ciphertext is null)),
      check ((ciphertext is null) = (nonce is null)),
      check (nonce is null or octet_length(nonce) = 12)
    )`,
  // With the checks above, a personal revision is ciphertext only and a shared
  // one a body only, so no code path stores a personal note in the clear. A
  // note the inserter cannot see is left to the insert policy, which refuses it.
  sql`
    create function app.revisions_match_scope() returns trigger
    language plpgsql security invoker set search_path = ''
    as $$
    declare personal boolean;
    begin
      select n.scope = 'personal' into personal from app.notes n where n.id = new.note_id;
      if personal <> (new.ciphertext is not null) then
        raise exception 'A personal revision must be ciphertext and a shared one plaintext'
          using errcode = 'check_violation';
      end if;
      return new;
    end $$`,
  sql`
    create trigger revisions_match_scope before insert on app.note_revisions
    for each row execute function app.revisions_match_scope()`,
  // Moving a note would carry its revisions, plaintext included, to readers of
  // the new scope, so scope, team and owner are fixed at insert.
  sql`
    create function app.notes_keep_scope() returns trigger
    language plpgsql security invoker set search_path = ''
    as $$ begin
      if new.scope is distinct from old.scope
        or new.team_id is distinct from old.team_id
        or new.owner_id is distinct from old.owner_id then
        raise exception 'A note''s scope, team and owner cannot change';
      end if;
      if old.deleted_at is not null and new.deleted_at is null then
        raise exception 'A deleted note cannot be restored';
      end if;
      return new;
    end $$`,
  sql`
    create trigger notes_keep_scope before update on app.notes
    for each row execute function app.notes_keep_scope()`,
  // Re-encryption rewrites ciphertext and nonce only.
  sql`
    create function app.revisions_keep_identity() returns trigger
    language plpgsql security invoker set search_path = ''
    as $$ begin
      if new.note_id is distinct from old.note_id
        or new.revision is distinct from old.revision
        or new.author_id is distinct from old.author_id
        or new.created_at is distinct from old.created_at
        or new.body is distinct from old.body
        or new.size is distinct from old.size then
        raise exception 'A revision''s note, number, author, time, body and size cannot change';
      end if;
      return new;
    end $$`,
  sql`
    create trigger revisions_keep_identity before update on app.note_revisions
    for each row execute function app.revisions_keep_identity()`,
  sql`alter table app.notes enable row level security`,
  sql`alter table app.notes force row level security`,
  sql`alter table app.note_revisions enable row level security`,
  sql`alter table app.note_revisions force row level security`,
  // Permissive policies, so a row passes if any one does. aios_app holds no
  // DELETE, so notes are soft-deleted through deleted_at, and only aios_owner
  // removes a row. A function in a scalar subquery runs once per query, not
  // once per row (docs/superpowers/research/policy-initplan.md).
  sql`
    create policy org_read on app.notes for select
    using (scope = 'org' and (select app.is_member()))`,
  sql`
    create policy org_insert on app.notes for insert
    with check (scope = 'org' and (select app.org_roles()) && array['owner', 'admin', 'editor'])`,
  sql`
    create policy org_update on app.notes for update
    using (scope = 'org' and (select app.org_roles()) && array['owner', 'admin', 'editor'])`,
  sql`
    create policy team_read on app.notes for select
    using (scope = 'team' and app.in_team(team_id))`,
  sql`
    create policy team_insert on app.notes for insert
    with check (scope = 'team' and app.in_team(team_id))`,
  sql`
    create policy team_update on app.notes for update
    using (scope = 'team' and app.in_team(team_id))`,
  sql`
    create policy personal_read on app.notes for select
    using (scope = 'personal' and owner_id = (select app.current_user_id()))`,
  sql`
    create policy personal_insert on app.notes for insert
    with check (scope = 'personal' and owner_id = (select app.current_user_id()))`,
  sql`
    create policy personal_update on app.notes for update
    using (scope = 'personal' and owner_id = (select app.current_user_id()))`,
  // The subquery on app.notes runs under its policies, so a revision is visible
  // exactly when its note is.
  sql`
    create policy revisions_read on app.note_revisions for select
    using (exists (select 1 from app.notes n where n.id = note_id))`,
  // Team and personal notes are writable by whoever can read them, so only
  // org scope adds the editor check.
  sql`
    create policy revisions_insert on app.note_revisions for insert
    with check (author_id = (select app.current_user_id()) and exists (
      select 1 from app.notes n where n.id = note_id
        and (n.scope <> 'org' or (select app.org_roles()) && array['owner', 'admin', 'editor'])))`,
  // Revisions are append-only, except that an owner rewrites their own personal
  // revisions when re-encrypting.
  sql`
    create policy revisions_update on app.note_revisions for update
    using (exists (
      select 1 from app.notes n where n.id = note_id
        and n.scope = 'personal' and n.owner_id = (select app.current_user_id())))
    with check (exists (
      select 1 from app.notes n where n.id = note_id
        and n.scope = 'personal' and n.owner_id = (select app.current_user_id())))`,
  sql`
    grant select, insert, update on app.notes, app.note_revisions to aios_app`,
  sql`grant select on auth.member, auth.team, auth."teamMember" to aios_app`,
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

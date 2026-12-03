import { sql, type Transaction } from "kysely";

// Runs as aios_owner. aios_app reads four of these tables under row-level
// security and holds nothing on escrow_shares: every write, and every read of
// a share, goes through the definer functions below. Errcodes, mapped in
// keys/escrow.ts: AIO03 not allowed, AIO04 the request is closed, AIO05 too
// many in a day. The lock is lockPersonalSpace's (PERSONAL_LOCK).

const me = sql`(select app.current_user_id())`;

/** Takes the personal lock of the person `id` names. */
const lock = (id: string) =>
  `perform pg_advisory_xact_lock(7301016, hashtext(${id}));`;

const refuse = (code: "AIO03" | "AIO04" | "AIO05", why: string) =>
  `raise exception '${why}' using errcode = '${code}';`;

/**
 * True when `id` names a current custodian: a pinned row with a key in use, a
 * member who is neither owner nor admin, and a user who is neither an
 * administrator nor banned.
 */
const current = (id: string) => `exists (
    select 1 from app.escrow_custodians c join auth."user" u on u.id = c.user_id
    where c.user_id = ${id} and c.pinned and c.public_key is not null
      and exists (select 1 from auth.member m where m."userId" = c.user_id)
      and not exists (select 1 from auth.member m where m."userId" = c.user_id
        and string_to_array(m.role, ',') && array['owner', 'admin'])
      and not ('admin' = any(string_to_array(coalesce(u.role, ''), ',')))
      and not coalesce(u.banned, false))`;

const isAdmin = `app.org_roles() && array['owner', 'admin']`;

/** What `left` does for `id`, who is no longer a member. */
const leave = (id: string) => `
      delete from app.escrow_shares s where s.user_id = ${id};
      delete from app.escrow_members em where em.user_id = ${id};
      update app.escrow_releases rl set resealed = null
        from app.escrow_requests q
        where q.id = rl.request_id and q.user_id = ${id} and q.status = 'open';
      update app.escrow_requests q set status = 'cancelled', closed_at = now()
        where q.user_id = ${id} and q.status = 'open';`;

type Fn = { name: string; args: string; returns: string; body: string };

const functions: Fn[] = [
  {
    name: "escrow_enrol",
    args: "p_key bytea",
    returns: "void",
    body: `declare
      caller text := app.current_user_id();
      times timestamptz[];
    begin
      if caller is null or not app.is_member() or ${isAdmin} then
        ${refuse("AIO03", "Not allowed")}
      end if;
      ${lock("caller")}
      insert into app.escrow_custodians (user_id) values (caller) on conflict do nothing;
      select array(select t from unnest(c.enrol_times) t where t > now() - interval '24 hours')
        into times from app.escrow_custodians c where c.user_id = caller;
      if cardinality(times) >= 3 then
        ${refuse("AIO05", "Too many new keys today")}
      end if;
      update app.escrow_custodians c
        set pending_key = p_key, enrolled_at = now(), enrol_times = times || now()
        where c.user_id = caller;
    end`,
  },
  {
    name: "escrow_set_shares",
    args: "p_list_hash text, p_threshold int, p_custodians text[], p_sealed bytea[]",
    returns: "void",
    body: `declare
      caller text := app.current_user_id();
      n int := coalesce(cardinality(p_custodians), 0);
      closed uuid;
    begin
      if caller is null
        or not exists (select 1 from app.user_keys k where k.user_id = caller) then
        ${refuse("AIO03", "Not allowed")}
      end if;
      ${lock("caller")}
      if p_threshold is null or p_threshold < 2 or n < p_threshold
        or n is distinct from coalesce(cardinality(p_sealed), 0)
        or (select count(distinct t.cid) from unnest(p_custodians) t(cid)) <> n
        or exists (select 1 from unnest(p_custodians) t(cid)
          where t.cid is null or t.cid = caller or not ${current("t.cid")})
        or exists (select 1 from unnest(p_sealed) t(b) where t.b is null) then
        ${refuse("AIO03", "Not allowed")}
      end if;
      -- Answers after a new split would mix two splits, so the open request closes here as
      -- escrow_close_request would: answers already enough still make the rotation due.
      update app.escrow_requests q set closed_at = now(),
          status = case when (select count(*) from app.escrow_releases rl
              where rl.request_id = q.id and rl.resealed is not null)
            >= (select em.threshold from app.escrow_members em where em.user_id = caller)
            then 'completed' else 'cancelled' end
        where q.user_id = caller and q.status = 'open'
        returning q.id into closed;
      update app.escrow_releases rl set resealed = null where rl.request_id = closed;
      delete from app.escrow_shares s where s.user_id = caller;
      insert into app.escrow_shares (user_id, custodian_id, sealed)
        select caller, t.cid, t.b from unnest(p_custodians, p_sealed) t(cid, b);
      insert into app.escrow_members as em
          (user_id, decision, list_hash, threshold, shares, decided_at, ended_at)
        values (caller, 'accepted', p_list_hash, p_threshold, n, now(), null)
        on conflict (user_id) do update set decision = 'accepted',
          list_hash = excluded.list_hash, threshold = excluded.threshold,
          shares = excluded.shares, decided_at = now(), ended_at = null;
    end`,
  },
  {
    name: "escrow_clear",
    args: "p_user text, p_how text",
    returns: "void",
    body: `declare
      caller text := app.current_user_id();
    begin
      if p_how = 'left' then
        if caller is not null or p_user is null
          or exists (select 1 from auth.member m where m."userId" = p_user) then
          ${refuse("AIO03", "Not allowed")}
        end if;
        ${lock("p_user")}
        ${leave("p_user")}
        return;
      end if;
      if caller is null or p_user is distinct from caller
        or coalesce(p_how, '') not in ('refused', 'stale') then
        ${refuse("AIO03", "Not allowed")}
      end if;
      ${lock("caller")}
      if p_how = 'refused' then
        if exists (select 1 from app.escrow_members em
            where em.user_id = caller and em.shares > 0)
          or exists (select 1 from app.escrow_shares s where s.user_id = caller) then
          ${refuse("AIO03", "Not allowed")}
        end if;
        insert into app.escrow_members as em (user_id, decision, list_hash, threshold, shares, decided_at)
          values (caller, 'refused', null, null, 0, now())
          on conflict (user_id) do update set decision = 'refused',
            list_hash = null, threshold = null, shares = 0, decided_at = now();
      else
        delete from app.escrow_shares s where s.user_id = caller;
        update app.escrow_members em set list_hash = null, shares = 0
          where em.user_id = caller;
      end if;
    end`,
  },
  {
    name: "escrow_sweep",
    args: "p_mode text, p_named text[], p_promote text[], p_pinned text[]",
    returns: "jsonb",
    body: `declare
      v_named text[] := coalesce(p_named, '{}');
      v_pinned text[] := coalesce(p_pinned, '{}');
      promoted text[];
      removed text[];
      gone text;
      ended int := 0;
    begin
      if app.current_user_id() is not null
        or coalesce(p_mode, '') not in ('codes', 'escrow') then
        ${refuse("AIO03", "Not allowed")}
      end if;
      -- Every person whose shares this may change, in one order so two sweeps cannot deadlock.
      perform pg_advisory_xact_lock(7301016, hashtext(x.user_id)) from (
        select em.user_id from app.escrow_members em
        union select s.user_id from app.escrow_shares s
        union select q.user_id from app.escrow_requests q where q.status = 'open'
        order by 1) x;
      promoted := array(select c.user_id from app.escrow_custodians c
        where c.user_id = any(coalesce(p_promote, '{}')) and c.pending_key is not null
        order by 1);
      delete from app.escrow_shares s where s.custodian_id = any(promoted);
      update app.escrow_custodians c set public_key = c.pending_key, pending_key = null
        where c.user_id = any(promoted);
      update app.escrow_custodians c set pinned = (c.user_id = any(v_pinned))
        where c.pinned is distinct from (c.user_id = any(v_pinned));
      -- A row with only a pending key holds no share: a restart before the settings name it keeps it.
      removed := array(select c.user_id from app.escrow_custodians c
        where not (c.user_id = any(v_named)) and c.public_key is not null order by 1);
      -- Their shares go by cascade.
      delete from app.escrow_custodians c where c.user_id = any(removed);
      for gone in
        select x.user_id from (
          select em.user_id from app.escrow_members em
          union select s.user_id from app.escrow_shares s
          union select q.user_id from app.escrow_requests q where q.status = 'open') x
        where not exists (select 1 from auth.member m where m."userId" = x.user_id)
      loop
        ${leave("gone")}
      end loop;
      if p_mode = 'codes' then
        delete from app.escrow_shares;
        get diagnostics ended = row_count;
        -- No request can be answered without shares, so each closes as a close would.
        update app.escrow_releases rl set resealed = null
          from app.escrow_requests q
          where q.id = rl.request_id and q.status = 'open';
        update app.escrow_requests q set status = 'cancelled', closed_at = now()
          where q.status = 'open';
        update app.escrow_members em set decision = 'ended', list_hash = null,
            shares = 0, ended_at = now()
          where em.decision = 'accepted';
      end if;
      update app.escrow_members em set shares = n.c
        from (select em2.user_id, (select count(*)::int from app.escrow_shares s
                where s.user_id = em2.user_id) as c
              from app.escrow_members em2) n
        where n.user_id = em.user_id and em.shares is distinct from n.c;
      return jsonb_build_object('removed', to_jsonb(removed),
        'promoted', to_jsonb(promoted), 'sharesEnded', ended);
    end`,
  },
  {
    name: "escrow_usable_shares",
    args: "",
    returns: "int",
    body: `declare
      caller text := app.current_user_id();
    begin
      if caller is null then return 0; end if;
      ${lock("caller")}
      return (select count(*)::int from app.escrow_shares s
        where s.user_id = caller and ${current("s.custodian_id")});
    end`,
  },
  {
    name: "escrow_open_request",
    args: "p_id uuid, p_key bytea",
    returns: "app.escrow_requests",
    body: `declare
      caller text := app.current_user_id();
      needed int;
      opened app.escrow_requests;
    begin
      if caller is null then ${refuse("AIO03", "Not allowed")} end if;
      ${lock("caller")}
      select em.threshold into needed from app.escrow_members em
        where em.user_id = caller and em.decision = 'accepted';
      if needed is null or (select count(*) from app.escrow_shares s
          where s.user_id = caller and ${current("s.custodian_id")}) < needed then
        ${refuse("AIO03", "Not allowed")}
      end if;
      if (select count(*) from app.escrow_requests q
          where q.user_id = caller and q.opened_at > now() - interval '24 hours') >= 3 then
        ${refuse("AIO05", "Too many requests today")}
      end if;
      update app.escrow_releases rl set resealed = null
        from app.escrow_requests q
        where q.id = rl.request_id and q.user_id = caller and q.status = 'open';
      update app.escrow_requests q set status = 'cancelled', closed_at = now()
        where q.user_id = caller and q.status = 'open';
      insert into app.escrow_requests (id, user_id, recipient_key, expires_at, status)
        values (p_id, caller, p_key, now() + interval '7 days', 'open')
        returning * into opened;
      return opened;
    end`,
  },
  {
    name: "escrow_open_requests",
    args: "",
    returns:
      "table (id uuid, user_id text, recipient_key bytea, opened_at timestamptz, expires_at timestamptz, released boolean)",
    body: `declare
      caller text := app.current_user_id();
    begin
      if caller is null then return; end if;
      -- One statement, so the custodian test and the rows read the same snapshot.
      return query select q.id, q.user_id, q.recipient_key, q.opened_at, q.expires_at,
          exists (select 1 from app.escrow_releases rl
            where rl.request_id = q.id and rl.custodian_id = caller)
        from app.escrow_requests q
        where ${current("caller")}
          and q.status = 'open' and q.expires_at > now() and q.user_id <> caller
          and exists (select 1 from app.escrow_shares s
            where s.user_id = q.user_id and s.custodian_id = caller)
        order by q.opened_at desc;
    end`,
  },
  {
    name: "escrow_release",
    args: "p_request uuid",
    returns:
      "table (sealed bytea, subject text, recipient_key bytea, first boolean)",
    body: `declare
      caller text := app.current_user_id();
      req app.escrow_requests;
      added int;
    begin
      if caller is null or not ${current("caller")} then
        ${refuse("AIO03", "Not a current custodian")}
      end if;
      select q.* into req from app.escrow_requests q where q.id = p_request;
      if not found then ${refuse("AIO04", "The request is closed")} end if;
      ${lock("req.user_id")}
      -- Again after the wait: a sweep, a role change or a ban may have committed meanwhile.
      if not ${current("caller")} then
        ${refuse("AIO03", "Not a current custodian")}
      end if;
      select q.* into req from app.escrow_requests q where q.id = p_request;
      if req.status <> 'open' or req.expires_at <= now() or req.user_id = caller
        or not exists (select 1 from auth.member m where m."userId" = req.user_id) then
        ${refuse("AIO04", "The request is closed")}
      end if;
      if not exists (select 1 from app.escrow_shares s
          where s.user_id = req.user_id and s.custodian_id = caller) then
        ${refuse("AIO03", "No share")}
      end if;
      insert into app.escrow_releases (request_id, custodian_id)
        values (p_request, caller) on conflict do nothing;
      get diagnostics added = row_count;
      -- A released share is replaced: the person's next unlock makes a fresh split.
      if added > 0 then
        update app.escrow_members em set list_hash = null where em.user_id = req.user_id;
      end if;
      return query select s.sealed, req.user_id, req.recipient_key, added > 0
        from app.escrow_shares s
        where s.user_id = req.user_id and s.custodian_id = caller;
    end`,
  },
  {
    name: "escrow_store_resealed",
    args: "p_request uuid, p_resealed bytea",
    returns: "boolean",
    body: `declare
      caller text := app.current_user_id();
      subj text;
    begin
      if caller is null or octet_length(p_resealed) is distinct from 93 then
        ${refuse("AIO03", "Not allowed")}
      end if;
      select q.user_id into subj from app.escrow_requests q where q.id = p_request;
      if subj is null then return false; end if;
      ${lock("subj")}
      update app.escrow_releases rl set resealed = p_resealed
        from app.escrow_requests q
        where rl.request_id = p_request and rl.custodian_id = caller
          and q.id = rl.request_id and q.status = 'open' and q.expires_at > now()
          and ${current("caller")};
      return found;
    end`,
  },
  {
    name: "escrow_close_request",
    args: "",
    returns: "table (request_id uuid, outcome text)",
    body: `declare
      caller text := app.current_user_id();
      req uuid;
      answers int;
      needed int;
      v_outcome text;
    begin
      if caller is null then return; end if;
      ${lock("caller")}
      select q.id into req from app.escrow_requests q
        where q.user_id = caller and q.status = 'open';
      if req is null then return; end if;
      select count(*) into answers from app.escrow_releases rl
        where rl.request_id = req and rl.resealed is not null;
      select em.threshold into needed from app.escrow_members em where em.user_id = caller;
      v_outcome := case when answers >= needed then 'completed' else 'cancelled' end;
      update app.escrow_requests q set status = v_outcome, closed_at = now() where q.id = req;
      update app.escrow_releases rl set resealed = null where rl.request_id = req;
      return query select req, v_outcome;
    end`,
  },
  {
    name: "escrow_seen",
    args: "",
    returns: "void",
    body: `declare
      caller text := app.current_user_id();
    begin
      if caller is null then return; end if;
      ${lock("caller")}
      update app.escrow_requests q set seen_at = now() where q.user_id = caller;
      update app.escrow_members em set ended_seen_at = now()
        where em.user_id = caller and em.ended_at is not null;
    end`,
  },
  {
    name: "escrow_context",
    args: "p_request uuid",
    returns: "table (type text, at timestamptz)",
    body: `declare
      caller text := app.current_user_id();
      subj text;
    begin
      if caller is null or not ${current("caller")} then return; end if;
      select q.user_id into subj from app.escrow_requests q
        where q.id = p_request and q.status = 'open' and q.expires_at > now()
          and q.user_id <> caller;
      if subj is null then return; end if;
      ${lock("subj")}
      if not ${current("caller")} or not exists (select 1 from app.escrow_requests q
          where q.id = p_request and q.status = 'open' and q.expires_at > now())
        or not exists (select 1 from app.escrow_shares s
          where s.user_id = subj and s.custodian_id = caller) then
        return;
      end if;
      return query
        select t.kind, (select max(a.at) from app.audit_log a
            where a.subject_id = subj and a.type = t.kind)
          from unnest(array['admin.password-reset', 'passkey.removed', 'directory.linked',
            'directory.added', 'directory.removed', 'personal.unlocked']) t(kind)
          where exists (select 1 from app.audit_log a
            where a.subject_id = subj and a.type = t.kind)
        union all
        select 'account.created', u."createdAt" from auth."user" u where u.id = subj;
    end`,
  },
  {
    name: "escrow_counts",
    args: "p_list_hash text",
    returns: 'table (members int, "current" int, older int, refused int)',
    body: `begin
      if app.current_user_id() is null or not (${isAdmin}) then
        ${refuse("AIO03", "Not allowed")}
      end if;
      return query select
        (select count(*)::int from auth.member m),
        (select count(*)::int from app.escrow_members em
          where em.decision = 'accepted' and em.shares > 0 and em.list_hash = p_list_hash),
        (select count(*)::int from app.escrow_members em
          where em.decision = 'accepted' and em.shares > 0
            and em.list_hash is distinct from p_list_hash),
        (select count(*)::int from app.escrow_members em where em.decision = 'refused');
    end`,
  },
];

/** The argument types alone, as `revoke` and `grant` name a function. */
const typesOf = (args: string) =>
  args
    .split(",")
    .filter((a) => a.trim() !== "")
    .map((a) => a.trim().split(/\s+/)[1])
    .join(", ");

const tables = [
  "escrow_custodians",
  "escrow_members",
  "escrow_shares",
  "escrow_requests",
  "escrow_releases",
];

const statements = [
  // Set by a rotation, not by a passphrase change: a recovery completed after it is still owed a new key.
  sql`alter table app.user_keys add column dek_changed_at timestamptz`,
  sql`
    create table app.escrow_custodians (
      user_id text primary key,
      public_key bytea check (octet_length(public_key) = 32),
      pending_key bytea check (octet_length(pending_key) = 32),
      enrolled_at timestamptz not null default now(),
      enrol_times timestamptz[] not null default '{}',
      pinned boolean not null default false
    )`,
  sql`
    create table app.escrow_members (
      user_id text primary key references app.user_keys (user_id) on delete cascade,
      decision text not null check (decision in ('accepted', 'refused', 'ended')),
      list_hash text,
      threshold int,
      shares int not null default 0,
      decided_at timestamptz not null default now(),
      ended_at timestamptz,
      ended_seen_at timestamptz
    )`,
  sql`
    create table app.escrow_shares (
      user_id text not null references app.user_keys (user_id) on delete cascade,
      custodian_id text not null references app.escrow_custodians (user_id) on delete cascade,
      sealed bytea not null,
      primary key (user_id, custodian_id)
    )`,
  sql`
    create table app.escrow_requests (
      id uuid primary key,
      user_id text not null references app.user_keys (user_id) on delete cascade,
      recipient_key bytea not null check (octet_length(recipient_key) = 32),
      opened_at timestamptz not null default now(),
      expires_at timestamptz not null,
      status text not null check (status in ('open', 'completed', 'cancelled')),
      closed_at timestamptz,
      seen_at timestamptz
    )`,
  sql`
    create unique index escrow_requests_one_open on app.escrow_requests (user_id)
    where status = 'open'`,
  sql`
    create table app.escrow_releases (
      request_id uuid not null references app.escrow_requests (id) on delete cascade,
      custodian_id text not null,
      released_at timestamptz not null default now(),
      resealed bytea,
      primary key (request_id, custodian_id)
    )`,
  ...tables.flatMap((t) => [
    sql`alter table ${sql.table(`app.${t}`)} enable row level security`,
    sql`alter table ${sql.table(`app.${t}`)} force row level security`,
  ]),
  sql`
    create policy escrow_custodians_read on app.escrow_custodians for select
    using (${me} is null or ((select app.is_member()) and (pinned or user_id = ${me})))`,
  // The system context reads every row, so a start can refuse to sweep away shares.
  sql`
    create policy escrow_members_read on app.escrow_members for select
    using (${me} is null or user_id = ${me})`,
  sql`create policy escrow_shares_none on app.escrow_shares using (false)`,
  sql`create policy escrow_requests_read on app.escrow_requests for select using (user_id = ${me})`,
  sql`
    create policy escrow_releases_read on app.escrow_releases for select
    using (custodian_id = ${me} or exists (
      select 1 from app.escrow_requests r
      where r.id = request_id and r.user_id = ${me}))`,
  sql`
    grant select on app.escrow_custodians, app.escrow_members,
      app.escrow_requests, app.escrow_releases to aios_app`,
  ...functions.flatMap(({ name, args, returns, body }) => {
    const fn = `app.${name}(${typesOf(args)})`;
    return [
      sql.raw(`
        create function app.${name}(${args}) returns ${returns}
        language plpgsql security definer set search_path = ''
        as $$ #variable_conflict use_column
        ${body} $$`),
      sql.raw(`revoke execute on function ${fn} from public`),
      sql.raw(`grant execute on function ${fn} to aios_app`),
    ];
  }),
];

export async function up(trx: Transaction<unknown>): Promise<void> {
  for (const s of statements) await s.execute(trx);
}

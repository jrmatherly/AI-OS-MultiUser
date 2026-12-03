import { createHash } from "node:crypto";
import { pepperUnwrap, pepperWrap } from "../crypto/pepper.js";
import { sql, type Tx } from "../db/tx.js";
import { lockPersonalSpace } from "./user-keys.js";

/** The caller may not do this (errcode AIO03). */
export class EscrowNotAllowedError extends Error {
  constructor() {
    super("Not allowed");
  }
}

/** The request is not open, has expired, or its subject is no longer a member (errcode AIO04). */
export class EscrowRequestClosedError extends Error {
  constructor() {
    super("The request is closed");
  }
}

/** Too many in a day (errcode AIO05). */
export class EscrowTooManyRequestsError extends Error {
  constructor() {
    super("Too many tries today. Try again tomorrow.");
  }
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** SHA-256 of `bytes`, read as a big-endian bit string, 5 bits per character from the left. */
export function fingerprintOf(bytes: Buffer, chars: number): string {
  const hash = createHash("sha256").update(bytes).digest();
  let out = "";
  for (let i = 0; i < chars; i++) {
    let v = 0;
    for (let b = i * 5; b < i * 5 + 5; b++) {
      v = (v << 1) | (((hash[b >> 3] ?? 0) >> (7 - (b & 7))) & 1);
    }
    out += ALPHABET[v];
  }
  return out;
}

export type Custodian = {
  userId: string;
  /** The key in use. */
  publicKey: Buffer | null;
  pendingKey: Buffer | null;
  pinned: boolean;
};
export type EscrowMember = {
  decision: "accepted" | "refused" | "ended";
  listHash: string | null;
  threshold: number | null;
  shares: number;
  decidedAt: Date;
  endedAt: Date | null;
  endedSeenAt: Date | null;
};
export type EscrowRequest = {
  id: string;
  userId: string;
  recipientKey: Buffer;
  openedAt: Date;
  expiresAt: Date;
  status: "open" | "completed" | "cancelled";
  closedAt: Date | null;
  seenAt: Date | null;
};
export type EscrowRelease = {
  requestId: string;
  custodianId: string;
  releasedAt: Date;
  resealed: Buffer | null;
};

const SEALED_SHARE = 93;
const shareContext = (userId: string, custodianId: string) =>
  `escrow_shares\n${userId}\n${custodianId}`;

const buf = (b: Uint8Array | null) => (b === null ? null : Buffer.from(b));

/** Runs `query`, turning the functions' errcodes into this module's errors. */
async function call<T>(query: Promise<T>): Promise<T> {
  try {
    return await query;
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === "AIO03") throw new EscrowNotAllowedError();
    if (code === "AIO04") throw new EscrowRequestClosedError();
    if (code === "AIO05") throw new EscrowTooManyRequestsError();
    throw e;
  }
}

/** Every row in the system context; for a person, the pinned rows and their own. */
export async function listCustodians(trx: Tx): Promise<Custodian[]> {
  const r = await sql<{
    user_id: string;
    public_key: Uint8Array | null;
    pending_key: Uint8Array | null;
    pinned: boolean;
  }>`
    select user_id, public_key, pending_key, pinned
    from app.escrow_custodians order by user_id`.execute(trx);
  return r.rows.map((c) => ({
    userId: c.user_id,
    publicKey: buf(c.public_key),
    pendingKey: buf(c.pending_key),
    pinned: c.pinned,
  }));
}

/** Stores the caller's new key as pending. Nothing in use changes. At most three a day, or EscrowTooManyRequestsError. */
export async function enrolCustodian(
  trx: Tx,
  userId: string,
  publicKey: Buffer,
): Promise<void> {
  if (publicKey.length !== 32) {
    throw new RangeError("A custodian key must be 32 bytes");
  }
  await lockPersonalSpace(trx, userId);
  await call(sql`select app.escrow_enrol(${publicKey})`.execute(trx));
}

export async function escrowMember(
  trx: Tx,
  userId: string,
): Promise<EscrowMember | null> {
  const m = (
    await sql<{
      decision: EscrowMember["decision"];
      list_hash: string | null;
      threshold: number | null;
      shares: number;
      decided_at: Date;
      ended_at: Date | null;
      ended_seen_at: Date | null;
    }>`
      select decision, list_hash, threshold, shares, decided_at, ended_at, ended_seen_at
      from app.escrow_members where user_id = ${userId}`.execute(trx)
  ).rows[0];
  if (m === undefined) return null;
  return {
    decision: m.decision,
    listHash: m.list_hash,
    threshold: m.threshold,
    shares: m.shares,
    decidedAt: m.decided_at,
    endedAt: m.ended_at,
    endedSeenAt: m.ended_seen_at,
  };
}

/** Replaces every share of the caller, and records "accepted" with this hash and threshold. */
export async function setShares(
  trx: Tx,
  pepper: Buffer,
  userId: string,
  input: {
    listHash: string;
    threshold: number;
    shares: { custodianId: string; sealed: Buffer }[];
  },
): Promise<void> {
  if (input.shares.some((s) => s.sealed.length !== SEALED_SHARE)) {
    throw new RangeError("A sealed share must be 93 bytes");
  }
  const wrapped = await Promise.all(
    input.shares.map((s) =>
      pepperWrap(pepper, shareContext(userId, s.custodianId), s.sealed),
    ),
  );
  await lockPersonalSpace(trx, userId);
  await call(
    sql`select app.escrow_set_shares(${input.listHash}, ${input.threshold},
      ${input.shares.map((s) => s.custodianId)}::text[], ${wrapped}::bytea[])`.execute(
      trx,
    ),
  );
}

/** "refused": the caller, who must hold no shares. "stale": the caller; deletes their shares, nulls the hash, keeps the decision. "left": the system context, for a person who is not a member; deletes shares and row and cancels their open request. */
export async function clearShares(
  trx: Tx,
  userId: string,
  how: "refused" | "stale" | "left",
): Promise<void> {
  await lockPersonalSpace(trx, userId);
  await call(sql`select app.escrow_clear(${userId}, ${how})`.execute(trx));
}

/** System context. Idempotent. `named`: every id in the settings. `promote`: ids whose pending key the settings name. `pinned`: ids whose key in use, after the promotions, the settings name. */
export async function sweepEscrow(
  trx: Tx,
  input: {
    mode: "codes" | "escrow";
    named: string[];
    promote: string[];
    pinned: string[];
  },
): Promise<{ removed: string[]; promoted: string[]; sharesEnded: number }> {
  const r = await call(
    sql<{ out: string }>`
      select app.escrow_sweep(${input.mode}, ${input.named}::text[],
        ${input.promote}::text[], ${input.pinned}::text[])::text as out`.execute(
      trx,
    ),
  );
  return JSON.parse(r.rows[0]?.out ?? "null");
}

/** How many of the caller's shares are sealed to a custodian who is current now. */
export async function usableShares(trx: Tx, userId: string): Promise<number> {
  await lockPersonalSpace(trx, userId);
  const r = await sql<{
    n: number;
  }>`select app.escrow_usable_shares() as n`.execute(trx);
  return r.rows[0]?.n ?? 0;
}

type RequestRow = {
  id: string;
  user_id: string;
  recipient_key: Uint8Array;
  opened_at: Date;
  expires_at: Date;
  status: EscrowRequest["status"];
  closed_at: Date | null;
  seen_at: Date | null;
};

const toRequest = (q: RequestRow): EscrowRequest => ({
  id: q.id,
  userId: q.user_id,
  recipientKey: Buffer.from(q.recipient_key),
  openedAt: q.opened_at,
  expiresAt: q.expires_at,
  status: q.status,
  closedAt: q.closed_at,
  seenAt: q.seen_at,
});

export async function openRequest(
  trx: Tx,
  userId: string,
  id: string,
  recipientKey: Buffer,
): Promise<EscrowRequest> {
  if (recipientKey.length !== 32) {
    throw new RangeError("A recipient key must be 32 bytes");
  }
  await lockPersonalSpace(trx, userId);
  const r = await call(
    sql<RequestRow>`
      select * from app.escrow_open_request(${id}, ${recipientKey})`.execute(
      trx,
    ),
  );
  return toRequest(r.rows[0] as RequestRow);
}

const KEPT_WITHOUT_RELEASE = 20;

/** Newest first: every request that had a release, and the newest 20 of the rest. */
export async function myRequests(
  trx: Tx,
  userId: string,
): Promise<(EscrowRequest & { releases: EscrowRelease[] })[]> {
  const requests = await sql<RequestRow>`
    select * from (
      select q.*, row_number() over (
        partition by exists (select 1 from app.escrow_releases rl where rl.request_id = q.id)
        order by q.opened_at desc, q.id) as n,
        exists (select 1 from app.escrow_releases rl where rl.request_id = q.id) as released
      from app.escrow_requests q where q.user_id = ${userId}) x
    where x.released or x.n <= ${KEPT_WITHOUT_RELEASE}
    order by x.opened_at desc, x.id`.execute(trx);
  const releases = await sql<{
    request_id: string;
    custodian_id: string;
    released_at: Date;
    resealed: Uint8Array | null;
  }>`
    select rl.request_id, rl.custodian_id, rl.released_at, rl.resealed
    from app.escrow_releases rl join app.escrow_requests q on q.id = rl.request_id
    where q.user_id = ${userId} order by rl.released_at, rl.custodian_id`.execute(
    trx,
  );
  return requests.rows.map((q) => ({
    ...toRequest(q),
    releases: releases.rows
      .filter((rl) => rl.request_id === q.id)
      .map((rl) => ({
        requestId: rl.request_id,
        custodianId: rl.custodian_id,
        releasedAt: rl.released_at,
        resealed: buf(rl.resealed),
      })),
  }));
}

export async function openRequestsFor(
  trx: Tx,
  _custodianId: string,
): Promise<(EscrowRequest & { released: boolean })[]> {
  // The function answers for the session's user, so the id cannot ask for someone else's.
  const r = await sql<{
    id: string;
    user_id: string;
    recipient_key: Uint8Array;
    opened_at: Date;
    expires_at: Date;
    released: boolean;
  }>`select * from app.escrow_open_requests()`.execute(trx);
  return r.rows.map((q) => ({
    id: q.id,
    userId: q.user_id,
    recipientKey: Buffer.from(q.recipient_key),
    openedAt: q.opened_at,
    expiresAt: q.expires_at,
    status: "open",
    closedAt: null,
    seenAt: null,
    released: q.released,
  }));
}

/** Returns the browser-sealed share with the pepper layer removed. `first` is false when this custodian had already released under this request. */
export async function releaseShare(
  trx: Tx,
  pepper: Buffer,
  requestId: string,
  custodianId: string,
): Promise<{
  sealed: Buffer;
  subjectId: string;
  recipientKey: Buffer;
  first: boolean;
}> {
  const r = await call(
    sql<{
      sealed: Uint8Array;
      subject: string;
      recipient_key: Uint8Array;
      first: boolean;
    }>`select * from app.escrow_release(${requestId})`.execute(trx),
  );
  const row = r.rows[0];
  if (row === undefined) throw new EscrowNotAllowedError();
  return {
    sealed: await pepperUnwrap(
      pepper,
      shareContext(row.subject, custodianId),
      Buffer.from(row.sealed),
    ),
    subjectId: row.subject,
    recipientKey: Buffer.from(row.recipient_key),
    first: row.first,
  };
}

/** False when the caller has no release row under an open request that has not expired. */
export async function storeResealed(
  trx: Tx,
  requestId: string,
  _custodianId: string,
  resealed: Buffer,
): Promise<boolean> {
  const r = await call(
    sql<{
      ok: boolean;
    }>`select app.escrow_store_resealed(${requestId}, ${resealed}) as ok`.execute(
      trx,
    ),
  );
  return r.rows[0]?.ok === true;
}

export async function requestContext(
  trx: Tx,
  requestId: string,
): Promise<{ type: string; at: Date }[]> {
  const r = await sql<{ type: string; at: Date }>`
    select type, at from app.escrow_context(${requestId}) order by at desc, type`.execute(
    trx,
  );
  return r.rows;
}

/** Closes the caller's open request, and says which and how; null when none was open. */
export async function closeRequest(
  trx: Tx,
  userId: string,
): Promise<{ requestId: string; outcome: "completed" | "cancelled" } | null> {
  await lockPersonalSpace(trx, userId);
  const r = await sql<{
    request_id: string;
    outcome: "completed" | "cancelled";
  }>`select * from app.escrow_close_request()`.execute(trx);
  const row = r.rows[0];
  return row === undefined
    ? null
    : { requestId: row.request_id, outcome: row.outcome };
}

/** True when a request of the person completed after their data key last changed: the custodians who answered saw shares of the key in use. */
export async function rotationDue(trx: Tx, userId: string): Promise<boolean> {
  const r = await sql<{ due: boolean }>`
    select exists (
      select 1 from app.escrow_requests q join app.user_keys k on k.user_id = q.user_id
      where q.user_id = ${userId} and q.status = 'completed'
        and (k.dek_changed_at is null or q.closed_at > k.dek_changed_at)) as due`.execute(
    trx,
  );
  return r.rows[0]?.due === true;
}

export async function markSeen(trx: Tx, userId: string): Promise<void> {
  await lockPersonalSpace(trx, userId);
  await sql`select app.escrow_seen()`.execute(trx);
}

const NOTICE_DAYS = 30;

/** True while a release about the person is under 30 days old, or a request about them has no `seen_at`, or an escrow ended after they last saw that it had. */
export async function hasEscrowNotice(
  trx: Tx,
  userId: string,
): Promise<boolean> {
  const since = new Date(Date.now() - NOTICE_DAYS * 86_400_000);
  const r = await sql<{ notice: boolean }>`
    select exists (
        select 1 from app.escrow_releases rl join app.escrow_requests q on q.id = rl.request_id
        where q.user_id = ${userId} and rl.released_at > ${since})
      or exists (select 1 from app.escrow_requests q
        where q.user_id = ${userId} and q.seen_at is null)
      or exists (select 1 from app.escrow_members m
        where m.user_id = ${userId} and m.ended_at is not null
          and (m.ended_seen_at is null or m.ended_seen_at < m.ended_at)) as notice`.execute(
    trx,
  );
  return r.rows[0]?.notice === true;
}

/** Owner or admin, else EscrowNotAllowedError. */
export async function escrowCounts(
  trx: Tx,
  listHash: string | null,
): Promise<{
  members: number;
  current: number;
  older: number;
  refused: number;
}> {
  const r = await call(
    sql<{ members: number; current: number; older: number; refused: number }>`
      select * from app.escrow_counts(${listHash})`.execute(trx),
  );
  return r.rows[0] as {
    members: number;
    current: number;
    older: number;
    refused: number;
  };
}

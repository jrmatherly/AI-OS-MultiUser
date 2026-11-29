import { createHash } from "node:crypto";
import type { Db } from "../db/connect.js";
import { asOwner, sql, type Tx, withSystem } from "../db/tx.js";

const AUDIT_TYPES = [
  "sign-in",
  "bootstrap.completed",
  "invite.created",
  "invite.accepted",
  "member.removed",
  "member.role-changed",
  "team.member-added",
  "team.member-removed",
  "personal.setup",
  "personal.unlocked",
  "personal.rotated",
  "personal.recovery-used",
  "personal.purged",
  "import",
  "export",
  "admin.password-reset",
] as const;

export type AuditType = (typeof AUDIT_TYPES)[number];

/**
 * `data` never holds note content, a key, a passphrase, a token, or an invited
 * person's email in a row that carries `teamId`, since team members read those rows.
 */
export type AuditEvent = {
  type: AuditType;
  actorId?: string;
  subjectId?: string;
  data?: Record<string, unknown>;
};

export type AuditRow = {
  seq: number;
  at: Date;
  type: AuditType;
  actorId: string | null;
  subjectId: string | null;
  data: Record<string, unknown>;
};

/** Takes `type` as a string, as Better Auth hooks hand it over, and rejects an unknown one. */
export type AuditSink = (
  event: Omit<AuditEvent, "type"> & { type: string },
) => Promise<void>;

const GENESIS = Buffer.alloc(32);
// Arbitrary, distinct from migrate's lock key.
const LOCK_KEY = 7_301_003;

/** JSON with keys sorted at every depth and no whitespace. Input is already JSON-shaped. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** SHA-256 over prev_hash, then the UTF-8 canonical JSON of the row's fields. */
function hashRow(prev: Uint8Array, row: AuditRow): Buffer {
  return createHash("sha256")
    .update(prev)
    .update(
      canonical({
        seq: row.seq,
        at: row.at.toISOString(),
        type: row.type,
        actorId: row.actorId,
        subjectId: row.subjectId,
        data: row.data,
      }),
    )
    .digest();
}

export async function appendAudit(
  trx: Tx,
  event: AuditEvent,
  log?: (line: string) => void,
): Promise<void> {
  // One writer at a time, so seq order is commit order and each row sees its predecessor.
  await sql`select pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
  const next = await sql<{ seq: string; head: Uint8Array | null }>`
    select nextval('app.audit_log_seq_seq')::text as seq, app.audit_head() as head`.execute(
    trx,
  );
  const r = next.rows[0];
  if (r === undefined) throw new Error("audit: no sequence value");
  const prev = r.head ?? GENESIS;
  // The round trip through JSON is what jsonb keeps, so the hash matches a later read.
  const row: AuditRow = {
    seq: Number(r.seq),
    at: new Date(),
    type: event.type,
    actorId: event.actorId ?? null,
    subjectId: event.subjectId ?? null,
    data: JSON.parse(JSON.stringify(event.data ?? {})),
  };
  const hash = hashRow(prev, row);
  await sql`
    insert into app.audit_log (seq, at, type, actor_id, subject_id, data, prev_hash, hash)
    values (${row.seq}, ${row.at}, ${row.type}, ${row.actorId}, ${row.subjectId},
      ${JSON.stringify(row.data)}::jsonb, ${prev}, ${hash})`.execute(trx);
  log?.(
    JSON.stringify({
      ...row,
      prevHash: Buffer.from(prev).toString("hex"),
      hash: hash.toString("hex"),
    }),
  );
}

export function createAuditSink(
  db: Db,
  log: (line: string) => void,
): AuditSink {
  return async (event) => {
    const { type } = event;
    if (!isAuditType(type)) throw new Error(`Unknown audit type: ${type}`);
    await withSystem(db, (trx) => appendAudit(trx, { ...event, type }, log));
  };
}

function isAuditType(t: string): t is AuditType {
  return (AUDIT_TYPES as readonly string[]).includes(t);
}

type Stored = {
  seq: string;
  at: Date;
  type: AuditType;
  actor_id: string | null;
  subject_id: string | null;
  data: string;
  prev_hash: Uint8Array;
  hash: Uint8Array;
};

// Text casts, so both engines' drivers hand back the same shapes. Order by
// audit_log.seq, since a bare seq would sort the text alias.
const columns = sql`seq::text as seq, at, type, actor_id, subject_id, data::text as data, prev_hash, hash`;

const toRow = (s: Stored): AuditRow => ({
  seq: Number(s.seq),
  at: s.at,
  type: s.type,
  actorId: s.actor_id,
  subjectId: s.subject_id,
  data: JSON.parse(s.data),
});

/** The rows the caller may read, oldest first, after `after`. */
export async function listAudit(
  trx: Tx,
  opts: { after?: number; limit?: number },
): Promise<AuditRow[]> {
  const r = await sql<Stored>`
    select ${columns} from app.audit_log where seq > ${opts.after ?? 0}
    order by audit_log.seq limit ${opts.limit ?? 100}`.execute(trx);
  return r.rows.map(toRow);
}

/** Reads every row as aios_owner and recomputes the chain. */
export async function verifyAuditChain(
  db: Db,
): Promise<{ ok: true; count: number } | { ok: false; brokenAt: number }> {
  // shortcut: reads the whole log in one query, page by seq once it outgrows memory.
  const r = await asOwner(
    db,
    sql<Stored>`select ${columns} from app.audit_log order by audit_log.seq`,
  );
  let prev: Uint8Array = GENESIS;
  for (const s of r.rows) {
    const row = toRow(s);
    if (
      !Buffer.from(s.prev_hash).equals(prev) ||
      !hashRow(prev, row).equals(s.hash)
    ) {
      return { ok: false, brokenAt: row.seq };
    }
    prev = s.hash;
  }
  return { ok: true, count: r.rows.length };
}

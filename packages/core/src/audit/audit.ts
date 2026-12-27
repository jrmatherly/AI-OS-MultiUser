import { createHash } from "node:crypto";
import type { Db } from "../db/connect.js";
import { sql, type Tx, withSystem } from "../db/tx.js";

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
  "personal.passphrase-changed",
  "personal.rotated",
  "personal.recovery-used",
  "personal.recovery-replaced",
  "personal.purged",
  "personal.folder-on",
  "personal.folder-off",
  "import",
  "export",
  "admin.password-reset",
  "connector.consented",
  "connector.connected",
  "connector.disconnected",
  "desktop.approved",
  "directory.added",
  "directory.linked",
  "directory.removed",
  "directory.refused",
  "directory.released",
  "passkey.added",
  "passkey.removed",
  "provider.added",
  "provider.changed",
  "provider.removed",
  "escrow.custodian-enrolled",
  "escrow.custodian-removed",
  "escrow.joined",
  "escrow.refused",
  "escrow.requested",
  "escrow.released",
  "escrow.completed",
  "escrow.cancelled",
  "escrow.ended",
  "vault.created",
  "vault.deleted",
  "assistant.turn",
  "assistant.approval",
  "assistant.notice",
  "assistant.network",
  "skill.submitted",
  "skill.approved",
  "skill.refused",
  "skill.withdrawn",
  "skill.run",
  "budget.limit",
  "budget.default",
  "budget.reached",
  "budget.price",
  "schedule.created",
  "schedule.changed",
  "schedule.deleted",
  "schedule.run",
  "schedule.settings",
] as const;

export type AuditType = (typeof AUDIT_TYPES)[number];

/**
 * Team members read every field of a row that carries `data.teamId`, so such a
 * row may hold only the keys in TEAM_KEYS, each a string or a number.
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

/**
 * The `subjectId` of every `invite.*` row. An invitation's id is the bearer part
 * of its link and team members read these rows, so they hold this instead.
 */
export const inviteRef = (invitationId: string): string =>
  createHash("sha256").update(invitationId).digest("hex").slice(0, 16);

/** Takes `type` as a string, as Better Auth hooks hand it over, and rejects an unknown one. */
export type AuditSink = (
  event: Omit<AuditEvent, "type"> & { type: string },
) => Promise<void>;

/** `verifyAuditChain` was called by someone who is not an organization owner or admin. */
export class AuditNotAllowedError extends Error {}

/** A team-visible row carried a key or value it may not. The message names the key, never the value. */
export class AuditDataError extends Error {}

const TEAM_KEYS = new Set([
  "teamId",
  "role",
  "oldRole",
  "newRole",
  "method",
  "count",
  // An import or export of a team: its scope and file counts.
  "scope",
  "created",
  "revised",
  "rejected",
]);
const SCOPES = new Set(["org", "team", "personal"]);

function checkTeamRow(data: Record<string, unknown>): void {
  if (!("teamId" in data)) return;
  for (const [k, v] of Object.entries(data)) {
    if (!TEAM_KEYS.has(k)) {
      throw new AuditDataError(
        `audit: key "${k}" is not allowed in a team row`,
      );
    }
    if (typeof v !== "string" && typeof v !== "number") {
      throw new AuditDataError(
        `audit: key "${k}" must be a string or a number in a team row`,
      );
    }
    if (k === "scope" && !SCOPES.has(v as string)) {
      throw new AuditDataError('audit: key "scope" is not a scope');
    }
  }
}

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

/**
 * Appends inside the caller's transaction and writes the row to `log` before
 * that transaction commits. It takes a lock every audit write shares until
 * commit, so append last in the transaction. `actorId` comes from the session,
 * never from a request body.
 */
export async function appendAudit(
  trx: Tx,
  event: AuditEvent,
  log?: (line: string) => void,
): Promise<void> {
  // The round trip through JSON is what jsonb keeps, so the hash matches a later read.
  const data: Record<string, unknown> = JSON.parse(
    JSON.stringify(event.data ?? {}),
  );
  checkTeamRow(data);
  // One writer at a time, so seq order is commit order and each row sees its predecessor.
  await sql`select pg_advisory_xact_lock(${LOCK_KEY})`.execute(trx);
  // The database refuses any other seq or prev_hash.
  const head = (
    await sql<{ seq: string; hash: Uint8Array }>`
      select seq::text as seq, hash from app.audit_head()`.execute(trx)
  ).rows[0];
  const prev = head?.hash ?? GENESIS;
  const row: AuditRow = {
    seq: head === undefined ? 1 : Number(head.seq) + 1,
    at: new Date(),
    type: event.type,
    actorId: event.actorId ?? null,
    subjectId: event.subjectId ?? null,
    data,
  };
  const hash = hashRow(prev, row);
  await sql`
    insert into app.audit_log (seq, at, type, actor_id, subject_id, data, prev_hash, hash)
    values (${row.seq}, ${row.at}, ${row.type}, ${row.actorId}, ${row.subjectId},
      ${JSON.stringify(row.data)}::jsonb, ${prev}, ${hash})`.execute(trx);
  log?.(
    JSON.stringify({
      ...row,
      // Kept out of the process log as well: the stored row holds only a reference to the invitation.
      subjectId: row.type.startsWith("invite.") ? undefined : row.subjectId,
      // A sandbox's hosts and paths go to the stored row only.
      data: row.type === "assistant.network" ? undefined : row.data,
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
    let line: string | undefined;
    await withSystem(db, (trx) =>
      appendAudit(trx, { ...event, type }, (l) => {
        line = l;
      }),
    );
    // After commit, so a rolled-back append leaves no line.
    if (line !== undefined) log(line);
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

/** The rows the caller may read, oldest first, after `after`; `limit` is 1 to 200, default 50. */
export async function listAudit(
  trx: Tx,
  opts: { after?: number; limit?: number },
): Promise<AuditRow[]> {
  const after = Math.max(0, Math.trunc(opts.after ?? 0));
  const limit = Math.min(200, Math.max(1, Math.trunc(opts.limit ?? 50)));
  const r = await sql<Stored>`
    select ${columns} from app.audit_log where seq > ${after}
    order by audit_log.seq limit ${limit}`.execute(trx);
  return r.rows.map(toRow);
}

/**
 * Recomputes the chain in the caller's transaction. Only an organization owner
 * or admin sees every row, so anyone else is refused rather than shown a false break.
 */
export async function verifyAuditChain(
  trx: Tx,
): Promise<{ ok: true; count: number } | { ok: false; brokenAt: number }> {
  const admin = await sql<{ ok: boolean | null }>`
    select app.org_roles() && array['owner', 'admin'] as ok`.execute(trx);
  if (admin.rows[0]?.ok !== true) {
    throw new AuditNotAllowedError(
      "Only an administrator can verify the audit log",
    );
  }
  // shortcut: reads the whole log in one query, page by seq once it outgrows memory.
  const r = await sql<Stored>`
    select ${columns} from app.audit_log order by audit_log.seq`.execute(trx);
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

import { sql, type Tx } from "../db/tx.js";
import type { Actor } from "../policy/actor.js";
import { SEARCH_CHARS } from "./repo.js";

/** `snippet` is plain text. U+0002 and U+0003 mark the start and end of each match. */
export type SearchHit = {
  id: string;
  scope: "org" | "team" | "personal";
  teamId?: string;
  path: string;
  title: string;
  snippet: string;
};

const MAX_QUERY_CHARS = 200;
const OPTIONS = "StartSel=\u0002, StopSel=\u0003";

type Row = {
  id: string;
  scope: "org" | "team";
  team_id: string | null;
  path: string;
  title: string;
  snippet: string | null;
};

/**
 * Org notes and the actor's teams' notes that match `query`, best first. The
 * scope filter is in the SQL, so it holds with row-level security bypassed.
 */
export async function searchShared(
  trx: Tx,
  actor: Actor,
  query: string,
  limit = 20,
): Promise<SearchHit[]> {
  const q = query.trim();
  if (q.length < 2 || q.length > MAX_QUERY_CHARS || q.includes("\u0000")) {
    return [];
  }
  const n = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 50) : 20;
  const tsquery = sql`websearch_to_tsquery('simple', ${q}::text)`;
  // ts_headline re-parses the body, so it runs on the limited rows only. A
  // body's own U+0002 or U+0003 is dropped first, so it cannot forge a match.
  const { rows } = await sql<Row>`
    with hits as (
      select id, scope, team_id, path, title, head_revision,
        ts_rank(search, ${tsquery}) as rank
      from app.notes
      where search @@ ${tsquery}
        and deleted_at is null
        and (scope = 'org'
          or (scope = 'team' and team_id = any(${actor.teamIds}::text[])))
      order by rank desc, id
      limit ${n}
    )
    select h.id, h.scope, h.team_id, h.path, h.title,
      ts_headline('simple',
        translate(left(r.body, ${SEARCH_CHARS}), chr(2) || chr(3), ''),
        ${tsquery}, ${OPTIONS}) as snippet
    from hits h
    join app.note_revisions r
      on r.note_id = h.id and r.revision = h.head_revision
    order by h.rank desc, h.id`.execute(trx);
  return rows.map((r) => ({
    id: r.id,
    scope: r.scope,
    ...(r.team_id !== null && { teamId: r.team_id }),
    path: r.path,
    title: r.title,
    snippet: (r.snippet ?? "").replace(/[<>]/g, ""),
  }));
}

import { sql, type Tx } from "../db/tx.js";
import type { Actor } from "../policy/actor.js";
import { matcherOf, plain, queryOf, START, STOP, snippetOf } from "./match.js";
import { personalHeads, SEARCH_CHARS, withKeys } from "./repo.js";

/** `snippet` is plain text. U+0002 and U+0003 mark the start and end of each match. */
export type SearchHit = {
  id: string;
  scope: "org" | "team" | "personal";
  teamId?: string;
  path: string;
  title: string;
  snippet: string;
};

const OPTIONS = `StartSel=${START}, StopSel=${STOP}`;

type Row = {
  id: string;
  scope: "org" | "team";
  team_id: string | null;
  path: string;
  title: string;
  snippet: string | null;
};

/**
 * Org notes and the actor's teams' notes that match `query`, best first, from
 * the given `scopes` only. The scope filter is in the SQL, so it holds with
 * row-level security bypassed, and the limit counts only notes it lets through.
 */
export async function searchShared(
  trx: Tx,
  actor: Actor,
  query: string,
  limit = 20,
  scopes: readonly ("org" | "team")[] = ["org", "team"],
): Promise<SearchHit[]> {
  const q = queryOf(query);
  if (q === undefined) return [];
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
        and scope = any(${scopes}::text[])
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

const PERSONAL_HITS = 20;
// shortcut: a search opens at most the owner's 2,000 newest notes, until personal notes have an encrypted index.
const PERSONAL_SCAN = 2_000;

/**
 * The actor's personal notes, or with `folder` those of the Automation folder
 * alone, whose title, path or body contain `query`, in any letter case, newest
 * first. Each head is opened in memory, a page at a time, and the scan stops at
 * 20 hits. The owner filter is in the query, so it holds with row-level
 * security bypassed.
 */
export async function searchPersonal(
  trx: Tx,
  actor: Actor,
  dek: Buffer | { folder: Buffer },
  query: string,
): Promise<SearchHit[]> {
  const match = matcherOf(query);
  if (match === undefined) return [];
  return withKeys(trx, actor.userId, dek, async (keys) => {
    const hits: SearchHit[] = [];
    for await (const { row, text } of personalHeads(
      trx,
      actor.userId,
      keys,
      PERSONAL_SCAN,
    )) {
      const body = plain(text.body);
      if (![text.title, text.path, body].some((s) => match.test(s))) continue;
      hits.push({
        id: row.id,
        scope: "personal",
        path: text.path,
        title: text.title,
        snippet: snippetOf(body, match),
      });
      if (hits.length === PERSONAL_HITS) break;
    }
    return hits;
  });
}

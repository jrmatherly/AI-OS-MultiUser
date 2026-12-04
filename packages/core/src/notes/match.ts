const MAX_QUERY_CHARS = 200;
const CONTEXT_CHARS = 40;
export const START = "\u0002";
export const STOP = "\u0003";

/** The trimmed query, or undefined for one that can match nothing. */
export function queryOf(query: string): string | undefined {
  const q = query.trim();
  return q.length < 2 || q.length > MAX_QUERY_CHARS || q.includes("\u0000")
    ? undefined
    : q;
}

/** The query as a literal, case-insensitive expression, or undefined for one that can match nothing. */
export function matcherOf(query: string): RegExp | undefined {
  const q = queryOf(query);
  return q === undefined
    ? undefined
    : new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

// A stored marker or angle bracket would forge emphasis or markup in a snippet.
export const plain = (s: string) =>
  s.replace(/[<>]/g, "").replaceAll(START, "").replaceAll(STOP, "");

export function snippetOf(body: string, match: RegExp): string {
  const m = match.exec(body);
  if (m === null) return body.slice(0, 2 * CONTEXT_CHARS);
  const end = m.index + m[0].length;
  return `${body.slice(Math.max(0, m.index - CONTEXT_CHARS), m.index)}${START}${m[0]}${STOP}${body.slice(end, end + CONTEXT_CHARS)}`;
}

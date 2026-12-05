export type Piece = {
  kind: "text" | "spaces" | "tabs" | "break";
  text: string;
  count: number;
};

export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(/ {2,}|\t+|\n/g)) {
    if (m.index > last)
      out.push({ kind: "text", text: text.slice(last, m.index), count: 0 });
    const s = m[0];
    const kind = s === "\n" ? "break" : s[0] === "\t" ? "tabs" : "spaces";
    out.push({ kind, text: s, count: s.length });
    last = m.index + s.length;
  }
  if (last < text.length)
    out.push({ kind: "text", text: text.slice(last), count: 0 });
  return out;
}

export function tally(texts: string[]): {
  tabs: number;
  runs: number;
  breaks: number;
} {
  const n = { tabs: 0, runs: 0, breaks: 0 };
  for (const p of texts.flatMap(pieces)) {
    if (p.kind === "tabs") n.tabs += p.count;
    else if (p.kind === "spaces") n.runs++;
    else if (p.kind === "break") n.breaks++;
  }
  return n;
}

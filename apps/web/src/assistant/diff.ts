export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

// Above this many line pairs the diff is skipped. The table holds (n+1)(m+1)
// cells, up to about 8M (32 MB) when one side is a single line.
export const MAX_DIFF_CELLS = 4_000_000;

const mark = (kind: DiffLine["kind"], rows: string[]): DiffLine[] =>
  rows.map((text) => ({ kind, text }));

export function diffLines(
  before: string | null,
  after: string,
): { lines: DiffLine[]; compared: boolean } {
  const b = before === null ? [] : before.split("\n");
  const a = after.split("\n");
  if (before === null) return { lines: mark("added", a), compared: true };

  let start = 0;
  while (start < b.length && start < a.length && b[start] === a[start]) start++;
  let end = 0;
  while (
    end < b.length - start &&
    end < a.length - start &&
    b[b.length - 1 - end] === a[a.length - 1 - end]
  ) {
    end++;
  }
  const head = mark("same", a.slice(0, start));
  const tail = mark("same", a.slice(a.length - end));
  const x = b.slice(start, b.length - end);
  const y = a.slice(start, a.length - end);

  if (x.length === 0 || y.length === 0) {
    return {
      lines: [...head, ...mark("removed", x), ...mark("added", y), ...tail],
      compared: true,
    };
  }
  if (x.length * y.length > MAX_DIFF_CELLS) {
    return {
      lines: [...head, ...mark("removed", x), ...mark("added", y), ...tail],
      compared: false,
    };
  }

  // t[i * w + j] is the longest common subsequence of x[i..] and y[j..].
  const w = y.length + 1;
  const t = new Uint32Array((x.length + 1) * w);
  const at = (r: number, c: number) => t[r * w + c] ?? 0;
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      t[i * w + j] =
        x[i] === y[j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const mid: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      mid.push({ kind: "same", text: x[i] ?? "" });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      mid.push({ kind: "removed", text: x[i++] ?? "" });
    } else {
      mid.push({ kind: "added", text: y[j++] ?? "" });
    }
  }
  while (i < x.length) mid.push({ kind: "removed", text: x[i++] ?? "" });
  while (j < y.length) mid.push({ kind: "added", text: y[j++] ?? "" });
  return { lines: [...head, ...mid, ...tail], compared: true };
}

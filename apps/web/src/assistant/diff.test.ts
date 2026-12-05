import { expect, it } from "vitest";
import { type DiffLine, diffLines, MAX_DIFF_CELLS } from "./diff";

const MARK = { same: " ", added: "+", removed: "-" } as const;
const show = (lines: DiffLine[]) => lines.map((l) => MARK[l.kind] + l.text);

it.each([
  [null, "a\nb", ["+a", "+b"]],
  [null, "", ["+"]],
  ["a\nb\nc", "a\nx\nc", [" a", "-b", "+x", " c"]],
  ["a", "a", [" a"]],
  ["a\n", "a", [" a", "-"]],
  ["", "", [" "]],
  ["a\r\nb", "a\nb", ["-a\r", "+a", " b"]],
  ["a\na", "a", [" a", "-a"]],
  // The shared line comes after an added one: only the table says to add first.
  ["q\nr", "p\nq", ["+p", " q", "-r"]],
  ["a\nb\nc\nd", "b\na\nd", ["-a", " b", "-c", "+a", " d"]],
  ["x\na\ny\nb", "a\nz\nb", ["-x", " a", "-y", "+z", " b"]],
])("diffs %j to %j", (before, after, expected) => {
  const r = diffLines(before, after);
  expect(show(r.lines)).toEqual(expected);
  expect(r.compared).toBe(true);
});

it("a change in the middle of a long note is still compared", () => {
  const rows = Array.from({ length: 30_000 }, (_, i) => `line ${i}`);
  const changed = rows.map((r, i) => (i === 15_000 ? "changed" : r));
  const r = diffLines(rows.join("\n"), changed.join("\n"));
  expect(r.compared).toBe(true);
  expect(r.lines.filter((l) => l.kind === "removed")).toHaveLength(1);
  expect(r.lines.filter((l) => l.kind === "added")).toHaveLength(1);
});

it("past the limit it says so, and still shows the shared start and end", () => {
  const side = (tag: string) =>
    [
      "first",
      ...Array.from({ length: 3_000 }, (_, i) => `${tag}${i}`),
      "last",
    ].join("\n");
  expect(3_000 * 3_000).toBeGreaterThan(MAX_DIFF_CELLS);
  const r = diffLines(side("a"), side("b"));
  expect(r.compared).toBe(false);
  expect(r.lines[0]).toEqual({ kind: "same", text: "first" });
  expect(r.lines.at(-1)).toEqual({ kind: "same", text: "last" });
  expect(r.lines.filter((l) => l.kind === "removed")).toHaveLength(3_000);
  expect(r.lines.filter((l) => l.kind === "added")).toHaveLength(3_000);
  expect(r.lines.filter((l) => l.kind === "same")).toHaveLength(2);
});

it("two 1 MiB bodies return within 2 s", () => {
  const body = (tag: string) =>
    Array.from({ length: 20_000 }, (_, i) =>
      `${tag} row ${i} `.padEnd(52, "x"),
    ).join("\n");
  const start = performance.now();
  diffLines(body("a"), body("b"));
  expect(performance.now() - start).toBeLessThan(2000);
});

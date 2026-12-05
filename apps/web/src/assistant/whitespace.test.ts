import { expect, it } from "vitest";
import { type Piece, pieces, tally } from "./whitespace";

const T = (text: string): Piece => ({ kind: "text", text, count: 0 });
const S = (n: number): Piece => ({
  kind: "spaces",
  text: " ".repeat(n),
  count: n,
});
const TAB = (n: number): Piece => ({
  kind: "tabs",
  text: "\t".repeat(n),
  count: n,
});
const BR: Piece = { kind: "break", text: "\n", count: 1 };

const ROWS: [string, Piece[]][] = [
  ["a b", [T("a b")]],
  ["a  b", [T("a"), S(2), T("b")]],
  ["a\tb", [T("a"), TAB(1), T("b")]],
  ["a \t \t  \t b", [T("a "), TAB(1), T(" "), TAB(1), S(2), TAB(1), T(" b")]],
  ["\t\tx", [TAB(2), T("x")]],
  ["    code", [S(4), T("code")]],
  ["T\nIn your notes", [T("T"), BR, T("In your notes")]],
  ["", []],
];

it.each(ROWS)("splits %j", (text, expected) => {
  expect(pieces(text)).toEqual(expected);
});

it("the pieces join back to the text", () => {
  for (const [text] of ROWS) {
    expect(
      pieces(text)
        .map((p) => p.text)
        .join(""),
    ).toBe(text);
  }
});

it("tally counts tabs, runs and breaks", () => {
  expect(tally(["a  b\tc", "\t\t", "x y", "p\nq"])).toEqual({
    tabs: 3,
    runs: 1,
    breaks: 1,
  });
});

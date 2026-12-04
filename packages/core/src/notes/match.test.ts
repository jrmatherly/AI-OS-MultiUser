import { expect, test } from "vitest";
import { matcherOf, plain, START, STOP, snippetOf } from "./match.js";

test("a query is matched literally, in any letter case", () => {
  const m = matcherOf("  A.b  ");
  expect(m?.test("xa.Bx")).toBe(true);
  expect(m?.test("xaXbx")).toBe(false);
});

test("a query too short, too long or holding NUL matches nothing", () => {
  expect(matcherOf(" a ")).toBeUndefined();
  expect(matcherOf("a".repeat(201))).toBeUndefined();
  expect(matcherOf("a\u0000b")).toBeUndefined();
});

test("a snippet marks the match and plain drops forged markers", () => {
  const body = plain(`x<b>${START}fake${STOP} word y`);
  expect(body).toBe("xbfake word y");
  expect(snippetOf(body, matcherOf("WORD") as RegExp)).toBe(
    `xbfake ${START}word${STOP} y`,
  );
});

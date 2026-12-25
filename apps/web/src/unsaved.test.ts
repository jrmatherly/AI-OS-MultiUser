import { afterEach, expect, it, vi } from "vitest";
import { forgetUnsaved, forgetUnsavedOfOthers, keepUnsaved } from "./unsaved";

const keep = () =>
  keepUnsaved({
    userId: "u1",
    at: "/org/new",
    of: { scope: { scope: "org" } },
    path: "a.md",
    title: "A",
    body: "Typed.",
    newer: null,
    error: null,
  });

const closingIsHeld = () => {
  const e = new Event("beforeunload", { cancelable: true });
  dispatchEvent(e);
  return e.defaultPrevented;
};

afterEach(() => {
  forgetUnsavedOfOthers("nobody");
  vi.unstubAllGlobals();
});

it("a browser asks before the page goes while any text is kept", () => {
  expect(closingIsHeld()).toBe(false);
  const [one, two] = [keep(), keep()];
  expect(closingIsHeld()).toBe(true);
  forgetUnsaved(one);
  expect(closingIsHeld()).toBe(true);
  forgetUnsaved(two);
  expect(closingIsHeld()).toBe(false);
});

it("the desktop app's window, which asks nothing and stays open, is not held", () => {
  vi.stubGlobal("location", { protocol: "app:" });
  keep();
  expect(closingIsHeld()).toBe(false);
});

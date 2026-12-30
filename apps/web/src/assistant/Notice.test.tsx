import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  NOTICE_AGREE,
  NOTICE_KEEP,
  NOTICE_LAST,
  NOTICE_NOT_NOW,
  noticeHost,
  words,
} from "../copy";
import { Notice } from "./Notice";
import { alone, renderInto } from "./test-render";

let mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted) m.unmount();
  mounted = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const facts = {
  host: "api.example.com",
  operator: "Ask IT first.",
  version: "v-7",
};

function show(props: Partial<Parameters<typeof Notice>[0]> = {}) {
  const r = renderInto(
    <Notice notice={facts} onAgree={() => {}} onNotNow={() => {}} {...props} />,
  );
  mounted.push(r);
  return r.container;
}

const button = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll("button")].find((b) => b.textContent === name);

it("names the host", () => {
  const el = show();
  expect(el.querySelector("p")?.textContent).toBe(noticeHost(facts.host));
});

it("shows the operator's line as the characters sent", () => {
  const operator = "<b>x</b> [y](https://z.example)";
  const el = show({ notice: { ...facts, operator } });
  expect(el.querySelector("b")).toBeNull();
  expect(el.querySelector("a")).toBeNull();
  const line = [...el.querySelectorAll("p")].find((p) =>
    p.textContent?.endsWith(operator),
  );
  expect(line?.className).toBe("operator");
  expect(line?.childNodes[0]?.nodeType).toBe(Node.TEXT_NODE);
});

it("says the receiver may keep the text", () => {
  expect(show().textContent).toContain(NOTICE_KEEP);
});

it("ends with the line about asking first", () => {
  const ps = show().querySelectorAll("p");
  expect(ps[ps.length - 1]?.textContent).toBe(NOTICE_LAST);
});

it("Not now records nothing", () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const onAgree = vi.fn();
  const onNotNow = vi.fn();
  const el = show({ onAgree, onNotNow });
  act(() => button(el, NOTICE_NOT_NOW)?.click());
  expect(onNotNow).toHaveBeenCalledOnce();
  expect(onAgree).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("agreeing sends the version it was given", () => {
  const onAgree = vi.fn();
  const el = show({ onAgree });
  act(() => button(el, NOTICE_AGREE)?.click());
  expect(onAgree).toHaveBeenCalledWith("v-7");
});

it("agreeing can have its own words, and stand without Not now", () => {
  const onAgree = vi.fn();
  const el = show({ onAgree, onNotNow: undefined, agree: "Turn it on" });
  expect([...el.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Turn it on",
  ]);
  act(() => button(el, "Turn it on")?.click());
  expect(onAgree).toHaveBeenCalledWith("v-7");
});

it("read again has no buttons", () => {
  const el = show({ onAgree: undefined, onNotNow: undefined });
  expect(el.querySelectorAll("button")).toHaveLength(0);
  expect(el.textContent).toContain(noticeHost(facts.host));
});

it("to one person alone the operator's line stands without an organization", () => {
  alone();
  const el = show({ changed: true });
  expect(el.querySelector(".operator")?.textContent).toBe(facts.operator);
  expect(el.textContent).toContain(words().NOTICE_LAST);
  expect(el.querySelector('[role="alert"]')?.textContent).toBe(
    words().NOTICE_CHANGED,
  );
});

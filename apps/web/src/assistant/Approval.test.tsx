import { act, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ALLOW,
  APPROVAL_ADDRESSES,
  APPROVAL_AUTOMATION,
  APPROVAL_CREATE,
  APPROVAL_MARKUP,
  APPROVAL_NOT_COMPARED,
  APPROVAL_OTHER_TEAM,
  APPROVAL_READ_PERSONAL,
  APPROVAL_SETTLED,
  approvalLineBreaks,
  approvalTeam,
  approvalTime,
  approvalWhitespace,
  DONT_ALLOW,
  MORE_TIME,
} from "../copy";
import { Approval } from "./Approval";
import type { ApprovalEvent } from "./api";
import { renderInto } from "./test-render";

let mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted) m.unmount();
  mounted = [];
  vi.useRealTimers();
});

const event = (over: Partial<ApprovalEvent> = {}): ApprovalEvent => ({
  type: "approval",
  id: "t1",
  tool: "create_note",
  scope: "org",
  path: "notes/a.md",
  title: "A",
  beforePath: null,
  beforeTitle: null,
  before: null,
  after: "x",
  links: [],
  personal: false,
  automation: false,
  seconds: 240,
  ...over,
});

function show(
  over: Partial<ApprovalEvent> = {},
  props: Partial<Parameters<typeof Approval>[0]> = {},
): HTMLElement {
  const r = renderInto(
    <Approval
      event={event(over)}
      index={1}
      live={false}
      onAnswer={async () => {}}
      onMoreTime={async () => {}}
      {...props}
    />,
  );
  mounted.push(r);
  return r.container;
}

/** The diff's lines as [sign, the element holding the line's text]. */
const lines = (c: HTMLElement) =>
  [...c.querySelectorAll("ol li")].map(
    (li) => [li.firstElementChild?.textContent, li.lastElementChild] as const,
  );

const marks = (el: Element | null | undefined) =>
  el?.querySelectorAll('[aria-hidden="true"]').length;

/** The innermost element whose text is exactly `text`. */
const holding = (c: HTMLElement, text: string) =>
  [...c.querySelectorAll("*")].findLast((e) => e.textContent === text);

const buttons = (c: HTMLElement) =>
  [...c.querySelectorAll("button")].map((b) => b.textContent);

const press = (c: HTMLElement, label: string) =>
  act(() =>
    [...c.querySelectorAll("button")]
      .find((b) => b.textContent === label)
      ?.click(),
  );

it("draws Markdown, HTML and an entity as the characters sent", () => {
  const after =
    "[x](https://a.example) <img src=x onerror=1> h&#116;tps://b.example **b**";
  const c = show({ after });
  expect(c.querySelectorAll("a, img, strong")).toHaveLength(0);
  expect(c.textContent).toContain("h&#116;tps://b.example");
  expect(c.textContent).toContain(after);
});

it("shows a mark as sent", () => {
  expect(show({ after: "a⟦U+200B⟧b" }).textContent).toContain("a⟦U+200B⟧b");
});

it("marks a tab and a run of spaces in an added line, and keeps the characters", () => {
  const c = show({ before: "same", after: "same\na\tb  c" });
  const added = lines(c).find(([sign]) => sign === "+")?.[1];
  expect(added?.textContent).toBe("a\tb  c");
  expect(marks(added)).toBe(2);
});

it("does not mark whitespace in an unchanged line", () => {
  const c = show({ before: "a\tb  c", after: "a\tb  c\nd" });
  const same = lines(c).find(([sign]) => sign === " ")?.[1];
  expect(same?.textContent).toBe("a\tb  c");
  expect(marks(same)).toBe(0);
});

it("marks a run of spaces and a line break in the new title and path", () => {
  const c = show({ title: "T  T", path: "p\nq.md" });
  expect(marks(holding(c, "T  T"))).toBe(1);
  expect(marks(holding(c, "p\nq.md"))).toBe(1);
  expect(c.textContent).toContain(approvalLineBreaks(1));
});

it("totals the tabs and runs it marked, the title's and path's included", () => {
  const c = show({
    after: "a\tb\t\tc  d\ne   f",
    title: "T  T",
    path: "p\tq.md",
  });
  // Tabs: 3 in the body and 1 in the path. Runs: 2 in the body and 1 in the title.
  expect(c.textContent).toContain(approvalWhitespace(4, 3));
  expect(c.textContent).not.toContain("line break");
});

it("says when the note could not be compared", () => {
  const n = 2001;
  const before = Array.from({ length: n }, (_, i) => `b${i}`).join("\n");
  const after = Array.from({ length: n }, (_, i) => `a${i}`).join("\n");
  expect(show({ tool: "update_note", before, after }).textContent).toContain(
    APPROVAL_NOT_COMPARED,
  );
  expect(show().textContent).not.toContain(APPROVAL_NOT_COMPARED);
});

it("lists every link entry, addresses apart from other markup, none clickable", () => {
  const c = show({
    links: ["</a>", "/other", "a@b.example", "  <img src=x>"],
  });
  const under = (heading: string) =>
    [
      ...(holding(c, heading)?.nextElementSibling?.querySelectorAll("li") ??
        []),
    ].map((li) => li.textContent);
  expect(under(APPROVAL_ADDRESSES)).toEqual(["/other", "a@b.example"]);
  expect(under(APPROVAL_MARKUP)).toEqual(["</a>", "  <img src=x>"]);
  expect(c.querySelectorAll("a, img")).toHaveLength(0);
});

it("names a team it knows and says so for one it cannot name", () => {
  expect(
    show({ scope: "team", teamId: "t", teamName: "Ops" }).textContent,
  ).toContain(approvalTeam("Ops"));
  expect(show({ scope: "team", teamId: "t" }).textContent).toContain(
    APPROVAL_OTHER_TEAM,
  );
});

it("shows the old and the new path and title when they differ", () => {
  const c = show({
    tool: "update_note",
    beforePath: "old.md",
    path: "new.md",
    beforeTitle: "Old",
    title: "New",
    before: "x",
  });
  const sign = (t: string) =>
    holding(c, t)?.previousElementSibling?.textContent;
  expect(["old.md", "new.md", "Old", "New"].map(sign)).toEqual([
    "-",
    "+",
    "-",
    "+",
  ]);
});

it("says nothing about personal notes when personal is false", () => {
  expect(show().textContent).not.toContain(APPROVAL_READ_PERSONAL);
  expect(show({ personal: true }).textContent).toContain(
    APPROVAL_READ_PERSONAL,
  );
});

it("an approval for a folder note says who may read it", () => {
  const personal = { tool: "update_personal_note", scope: "personal" } as const;
  expect(show(personal).textContent).not.toContain(APPROVAL_AUTOMATION);
  expect(show({ ...personal, automation: true }).textContent).toContain(
    APPROVAL_AUTOMATION,
  );
});

it("shows the time left", () => {
  vi.useFakeTimers();
  const c = show({ seconds: 240 });
  expect(c.textContent).toContain(approvalTime(240));
  expect(approvalTime(240)).toContain("4 minutes");
  act(() => vi.advanceTimersByTime(61_000));
  expect(c.textContent).toContain(approvalTime(180));
  expect(show({ seconds: 60 }).textContent).toContain(approvalTime(60));
  expect(approvalTime(60)).toContain("1 minute,");
  expect(show({ seconds: 20 }).textContent).toContain(approvalTime(20));
  expect(approvalTime(20)).toContain("less than a minute");
});

it("changes the minutes as the rounded-up figure changes", () => {
  vi.useFakeTimers();
  const c = show({ seconds: 130 });
  expect(c.textContent).toContain("3 minutes");
  act(() => vi.advanceTimersByTime(9_000));
  expect(c.textContent).toContain("3 minutes");
  act(() => vi.advanceTimersByTime(2_000));
  expect(c.textContent).toContain("2 minutes");
  act(() => vi.advanceTimersByTime(60_000));
  expect(c.textContent).toContain(approvalTime(59));
});

/** Set by Harness: replaces its event with the same one, extended. */
let extend = () => {};
function Harness() {
  const [e, setE] = useState(event({ seconds: 300 }));
  extend = () => setE((x) => ({ ...x, extended: true }));
  return (
    <Approval
      event={e}
      index={1}
      live={false}
      onAnswer={async () => {}}
      onMoreTime={async () => {}}
    />
  );
}

it("More time restarts the countdown", () => {
  vi.useFakeTimers();
  const r = renderInto(<Harness />);
  mounted.push(r);
  act(() => vi.advanceTimersByTime(280_000));
  expect(r.container.textContent).toContain(approvalTime(20));
  act(() => extend());
  expect(r.container.textContent).toContain(approvalTime(300));
  expect(approvalTime(300)).toContain("5 minutes");
});

it("More time comes first, then Don't allow, then Allow", () => {
  expect(buttons(show())).toEqual([MORE_TIME, DONT_ALLOW, ALLOW]);
});

it("More time calls onMoreTime, and is gone once the approval was extended", () => {
  const onMoreTime = vi.fn(async () => {});
  press(show({}, { onMoreTime }), MORE_TIME);
  expect(onMoreTime).toHaveBeenCalledOnce();
  expect(buttons(show({ extended: true }))).toEqual([DONT_ALLOW, ALLOW]);
});

it("a settled approval has no buttons and no diff, and says how it was settled", () => {
  for (const settled of ["allowed", "refused", "expired"] as const) {
    const c = show({ settled, after: "", before: null });
    expect(c.querySelectorAll("button, ol, ul")).toHaveLength(0);
    expect(c.textContent).toContain(APPROVAL_SETTLED[settled]);
    expect(c.textContent).toContain(APPROVAL_CREATE);
    expect(c.textContent).toContain("notes/a.md");
    expect(c.textContent).not.toContain(approvalTime(240));
  }
});

it("Allow calls onAnswer(true), Don't allow calls onAnswer(false)", () => {
  const onAnswer = vi.fn(async (_allow: boolean) => {});
  const c = show({}, { onAnswer });
  press(c, ALLOW);
  press(c, DONT_ALLOW);
  expect(onAnswer.mock.calls).toEqual([[true], [false]]);
});

it("takes focus when live, and not on a replay", () => {
  const c = show({}, { live: true });
  expect(document.activeElement?.textContent).toBe(APPROVAL_CREATE);
  expect(c.contains(document.activeElement)).toBe(true);
  (document.activeElement as HTMLElement).blur();
  show();
  expect(document.activeElement).toBe(document.body);
});

it("has no id on any element", () => {
  const c = show({
    tool: "update_note",
    scope: "team",
    teamName: "Ops",
    beforePath: "o.md",
    beforeTitle: "O",
    before: "a\nb",
    after: "a\tx\n  c",
    links: ["/x", "<b>"],
    personal: true,
  });
  expect(c.querySelectorAll("[id]")).toHaveLength(0);
});

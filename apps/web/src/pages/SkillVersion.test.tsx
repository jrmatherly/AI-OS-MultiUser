import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { alone, renderInto } from "../assistant/test-render";
import {
  APPROVE_SKILL,
  approvalWhitespace,
  ONLY_OWNER,
  SKILL_CHANGE_ENDS,
  SKILL_EVERYONE,
  SKILL_IN_USE_NOW,
  SKILL_NOT_PERSONAL,
  SKILL_ORG_WRITERS,
  SKILL_PERSONAL,
  SKILL_REFUSED,
  SKILL_STOP_ENDS,
  SKILL_THIS_VERSION,
  STOP_SKILL,
  skillDecided,
  TURN_DOWN,
  turnDownMeans,
  USE_SHIPPED,
  words,
} from "../copy";
import { type Review, SkillReview } from "./SkillVersion";

let mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted) m.unmount();
  mounted = [];
  vi.unstubAllGlobals();
});

const review = (over: Partial<Review> = {}): Review => ({
  name: "probe",
  version: 2,
  description: "Use it.",
  body: "x",
  personal: false,
  audience: "everyone",
  authorId: "u1",
  authorName: "Alice",
  createdAt: "2026-12-05T10:00:00.000Z",
  shown: {
    before: "x",
    after: "x",
    beforeDescription: "Use it.",
    description: "Use it.",
  },
  uses: {
    before: { personal: false, audience: "everyone" },
    after: { personal: false, audience: "everyone" },
  },
  waiting: true,
  inUse: 1,
  shipped: false,
  mayApprove: true,
  ...over,
});

const after = (text: string, before: string | null = null) =>
  ({
    shown: { before, after: text, beforeDescription: null, description: "d" },
  }) as const;

function show(
  over: Partial<Review> = {},
  onDecide: Parameters<typeof SkillReview>[0]["onDecide"] = async () => {},
): HTMLElement {
  const r = renderInto(
    <SkillReview review={review(over)} onDecide={onDecide} />,
  );
  mounted.push(r);
  return r.container;
}

const buttons = (c: HTMLElement) =>
  [...c.querySelectorAll("button")].map((b) => b.textContent);

const button = (c: HTMLElement, label: string) =>
  [...c.querySelectorAll("button")].find((b) => b.textContent === label);

/** The text of the block that holds the button. */
const beside = (c: HTMLElement, label: string) =>
  button(c, label)?.parentElement?.textContent ?? "";

/** The list under a heading, as [text, drawn as added]. */
const usesUnder = (c: HTMLElement, heading: string) => {
  const h = [...c.querySelectorAll("h2, h3")].find(
    (e) => e.textContent === heading,
  );
  return [...(h?.nextElementSibling?.querySelectorAll("li") ?? [])].map(
    (li) =>
      [
        li.lastElementChild?.textContent,
        li.classList.contains("added"),
      ] as const,
  );
};

it("draws the text as the characters sent", () => {
  const text = "[x](https://a.example) <img src=x onerror=1> **b**";
  const c = show(after(text));
  expect(c.querySelectorAll("a, img, strong")).toHaveLength(0);
  expect(c.textContent).toContain(text);
});

it("marks a tab and a gap in an added line and totals them", () => {
  const c = show(after("same\na\tb  c", "same"));
  const added = [...c.querySelectorAll("ol li.added")];
  expect(added).toHaveLength(1);
  expect(added[0]?.lastElementChild?.textContent).toBe("a\tb  c");
  expect(added[0]?.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  expect(c.textContent).toContain(approvalWhitespace(1, 1));
});

it("shows a mark as sent", () => {
  expect(show(after("a⟦U+200B⟧b")).textContent).toContain("a⟦U+200B⟧b");
});

it("an owner sees Approve, and an editor sees that only an owner can", () => {
  const owner = show();
  expect(buttons(owner)).toContain(APPROVE_SKILL);
  expect(owner.textContent).not.toContain(ONLY_OWNER);
  const editor = show({ mayApprove: false });
  expect(buttons(editor)).toEqual([]);
  expect(editor.textContent).toContain(ONLY_OWNER);
});

it("a version in use has no Approve", () => {
  expect(buttons(show({ inUse: 2, waiting: false }))).not.toContain(
    APPROVE_SKILL,
  );
});

it("Turn down shows beside Approve only while the version waits, with its sentence", () => {
  const c = show();
  expect(buttons(c)).toContain(TURN_DOWN);
  expect(beside(c, TURN_DOWN)).toContain(turnDownMeans("probe"));
  const settled = show({ waiting: false });
  expect(buttons(settled)).not.toContain(TURN_DOWN);
  expect(settled.textContent).not.toContain(turnDownMeans("probe"));
});

it("the shipped button shows only when the release ships the name", () => {
  expect(buttons(show({ shipped: true }))).toContain(USE_SHIPPED);
  expect(buttons(show())).not.toContain(USE_SHIPPED);
  expect(buttons(show({ shipped: true, inUse: 0 }))).not.toContain(USE_SHIPPED);
});

it("shows what a version uses, old and new", () => {
  const c = show({
    uses: {
      before: { personal: false, audience: "org-writers" },
      after: { personal: true, audience: "everyone" },
    },
  });
  expect(usesUnder(c, SKILL_IN_USE_NOW)).toEqual([
    [SKILL_NOT_PERSONAL, false],
    [SKILL_ORG_WRITERS, false],
  ]);
  expect(usesUnder(c, SKILL_THIS_VERSION)).toEqual([
    [SKILL_PERSONAL, true],
    [SKILL_EVERYONE, true],
  ]);
  const same = show();
  expect(usesUnder(same, SKILL_THIS_VERSION)).toEqual([
    [SKILL_NOT_PERSONAL, false],
    [SKILL_EVERYONE, false],
  ]);
});

it("a first version shows only what it uses", () => {
  const c = show({
    version: 1,
    inUse: null,
    uses: { before: null, after: { personal: true, audience: "everyone" } },
  });
  expect(c.textContent).not.toContain(SKILL_IN_USE_NOW);
  expect(usesUnder(c, SKILL_THIS_VERSION)).toEqual([
    [SKILL_PERSONAL, false],
    [SKILL_EVERYONE, false],
  ]);
});

it("Stop and Approve say what they end", () => {
  const c = show({ shipped: true });
  expect(beside(c, STOP_SKILL)).toContain(SKILL_STOP_ENDS);
  expect(beside(c, APPROVE_SKILL)).toContain(SKILL_CHANGE_ENDS);
  expect(beside(c, USE_SHIPPED)).toContain(SKILL_CHANGE_ENDS);
  const unused = show({ inUse: null, shipped: true });
  expect(buttons(unused)).not.toContain(STOP_SKILL);
  expect(unused.textContent).not.toContain(SKILL_STOP_ENDS);
  expect(unused.textContent).not.toContain(SKILL_CHANGE_ENDS);
});

it("the approval's sentence shows when the shipped text is in use", () => {
  expect(beside(show({ inUse: 0 }), APPROVE_SKILL)).toContain(
    SKILL_CHANGE_ENDS,
  );
  expect(beside(show({ inUse: null }), APPROVE_SKILL)).not.toContain(
    SKILL_CHANGE_ENDS,
  );
});

it("a decision disables the buttons while it is under way, then says what changed", async () => {
  let done = () => {};
  const onDecide = vi.fn(
    () =>
      new Promise<void>((r) => {
        done = r;
      }),
  );
  const c = show({}, onDecide);
  act(() => button(c, APPROVE_SKILL)?.click());
  expect(onDecide).toHaveBeenCalledWith("approve");
  expect([...c.querySelectorAll("button")].every((b) => b.disabled)).toBe(true);
  await act(async () => done());
  expect(c.querySelector('[role="status"]')?.textContent).toBe(
    skillDecided.approve(2, "probe"),
  );
  expect(button(c, TURN_DOWN)?.disabled).toBe(false);
});

it("a refusal at the limit of 50 shows in an alert", async () => {
  const c = show({}, async () => {
    throw new ApiError(400, "SKILL_INVALID", "No", {
      error: { code: "SKILL_INVALID", field: "names" },
    });
  });
  await act(async () => button(c, APPROVE_SKILL)?.click());
  expect(c.querySelector('[role="alert"]')?.textContent).toBe(
    SKILL_REFUSED.names,
  );
  expect(c.querySelector('[role="status"]')).toBeNull();
});

it("one person alone sees no audience, and approves for themselves", () => {
  alone();
  const c = show({ audience: "org-writers" });
  expect(usesUnder(c, SKILL_THIS_VERSION)).toHaveLength(1);
  expect(c.textContent).not.toContain(SKILL_EVERYONE);
  expect(c.textContent).toContain(words().SKILL_APPROVE_MEANS);
  expect(button(c, words().APPROVE_SKILL)).toBeDefined();
  expect(button(c, APPROVE_SKILL)).toBeUndefined();
});

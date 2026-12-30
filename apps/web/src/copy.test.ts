import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { alone } from "./assistant/test-render";
import {
  approvalTime,
  dollars,
  forgetting,
  skillsWaiting,
  vaultLine,
  words,
} from "./copy";

afterEach(() => vi.unstubAllGlobals());

it("to one person alone no sentence names anybody else, and the day is UTC's", () => {
  // Still 31 December in New York, where a browser may be.
  const budget = { spent: 0, limit: 1, resetsAt: "2027-01-01T00:00:00.000Z" };
  const said = () => {
    const w = words();
    return [
      ...Object.values(w.ANSWER_ENDED),
      w.limitReached(budget.resetsAt),
      w.usageLine(budget),
      w.usageLine({ ...budget, limit: null }),
      w.POOL_FULL,
      w.APPROVAL_ORG,
      w.noticeOperator("Example."),
      w.NOTICE_LAST,
      w.NOTICE_CHANGED,
      w.SKILLS_INTRO,
      w.skillsWaiting(1),
      w.skillsWaiting(2),
      w.SKILL_SEND,
      w.skillSent(1, "x"),
      ...Object.values(w.SKILL_REFUSED),
      w.SKILL_APPROVE_MEANS,
      w.APPROVE_SKILL,
      ...Object.values(w.skillDecided).map((f) => f(1, "x")),
      w.USAGE_INTRO,
    ];
  };
  const others =
    /administrator|organization|\bowner|everyone|nobody|person\b|people/;
  expect(said().filter((s) => others.test(s)).length).toBeGreaterThan(10);
  alone();
  expect(said().filter((s) => others.test(s))).toEqual([]);
  vi.stubEnv("TZ", "America/New_York");
  expect(words().limitReached(budget.resetsAt)).toMatch(
    /again from (January 1|1 January), UTC, or change your limit in Usage\.$/,
  );
  expect(words().usageLine(budget)).toMatch(/ (January 1|1 January), UTC\.$/);
  vi.unstubAllEnvs();
});

it("no new sentence holds an em dash", () => {
  const text = readFileSync(join(import.meta.dirname, "copy.ts"), "utf8");
  expect(text).not.toContain("\u2014");
});

it("the forgetting sentence rounds up to minutes", () => {
  expect(forgetting(600)).toContain(" 10 minutes after ");
  expect(forgetting(90)).toContain(" 2 minutes after ");
  expect(forgetting(60)).toContain(" 1 minute after ");
});

it("the vault line counts notes and says where they open", () => {
  expect(vaultLine(2, true, false)).toBe(
    "You have two vault notes. They open only in the desktop app.",
  );
  expect(vaultLine(1, true, false)).toBe(
    "You have one vault note. It opens only in the desktop app.",
  );
  expect(vaultLine(2, true, true)).toBe(
    "You have two vault notes. Open them from the menu: Vault.",
  );
  expect(vaultLine(12, false, false)).toBe(
    "You have 12 vault notes. They open only in the desktop app. The vault is turned off on this server.",
  );
});

it("the approval time rounds up to whole minutes", () => {
  expect(approvalTime(240)).toBe(
    "If you do not answer in 4 minutes, the answer is no.",
  );
  expect(approvalTime(241)).toBe(
    "If you do not answer in 5 minutes, the answer is no.",
  );
  expect(approvalTime(60)).toBe(
    "If you do not answer in 1 minute, the answer is no.",
  );
  expect(approvalTime(20)).toBe(
    "If you do not answer in less than a minute, the answer is no.",
  );
});

it("a count of one version has its own sentence", () => {
  expect(skillsWaiting(1)).toBe("1 version is waiting for an owner.");
  expect(skillsWaiting(3)).toBe("3 versions are waiting for an owner.");
});

it("dollars rounds what was used up and what is left down", () => {
  expect(dollars(4_195_001, "up")).toBe("$4.20");
  expect(dollars(4_195_001, "down")).toBe("$4.19");
  expect(dollars(5, "up")).toBe("$0.01");
  expect(dollars(0, "up")).toBe("$0.00");
});

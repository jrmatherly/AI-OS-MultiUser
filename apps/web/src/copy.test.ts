import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  approvalTime,
  dollars,
  forgetting,
  noteNotSaved,
  skillsWaiting,
  vaultLine,
} from "./copy";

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

it("a note that was not saved is named, unless it is personal or has no title", () => {
  expect(noteNotSaved(" Vacation policy ", false)).toBe(
    "Your note Vacation policy may not be saved. Your text is still here.",
  );
  expect(noteNotSaved("", false)).toBe(
    "Your note may not be saved. Your text is still here.",
  );
  expect(noteNotSaved("My salary", true)).toBe(
    "Your personal note may not be saved. Your text is still here.",
  );
});

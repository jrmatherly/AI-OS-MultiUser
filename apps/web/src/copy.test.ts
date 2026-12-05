import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { forgetting, vaultLine } from "./copy";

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

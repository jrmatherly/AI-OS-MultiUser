import { expect, it } from "vitest";
import { vaultLine } from "./copy";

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

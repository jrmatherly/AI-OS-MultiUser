import { describe, expect, test } from "vitest";
import { errorText, type Where } from "./pages";

const err = (code: string) => ({ code, message: "" });
const ELSEWHERE: Where[] = ["confirm", "delete", "restore", "other"];
const NOT_SAVE: Where[] = [...ELSEWHERE, "unlock", "page"];
const MODES = [
  ["connect", false],
  ["standalone", true],
] as const;

describe("UNREACHABLE", () => {
  for (const [mode, alone] of MODES) {
    test(`${mode}: at unlock and page it says the vault needs the server to open`, () => {
      for (const where of ["unlock", "page"] as const)
        expect(errorText(err("UNREACHABLE"), where, alone)).toBe(
          "The server could not be reached. The vault needs it to open. Try again when you are connected.",
        );
    });
    test(`${mode}: at save it says the text is still here`, () => {
      expect(errorText(err("UNREACHABLE"), "save", alone)).toBe(
        "The server could not be reached, so this was not saved. Your text is still here. Try again when you are connected.",
      );
    });
    test(`${mode}: anywhere else it says this was not done`, () => {
      for (const where of ELSEWHERE)
        expect(errorText(err("UNREACHABLE"), where, alone)).toBe(
          "The server could not be reached, so this was not done. Try again when you are connected.",
        );
    });
  }
});

describe("BAD_ANSWER", () => {
  const rows = {
    open: [
      "The server sent an answer this app does not accept, so the vault did not open. Tell an owner.",
      "This app could not read its own vault notes, so the vault did not open. Quit the app and open it again. If it happens again, restore from a backup.",
    ],
    save: [
      "The server sent an answer this app does not accept, so this was not saved. Your text is still here. Tell an owner.",
      "This app could not read its own vault notes, so this was not saved. Your text is still here. Quit the app and open it again. If it happens again, restore from a backup.",
    ],
    else: [
      "The server sent an answer this app does not accept, so this was not done. Tell an owner.",
      "This app could not read its own vault notes, so this was not done. Quit the app and open it again. If it happens again, restore from a backup.",
    ],
  };
  for (const [i, [mode, alone]] of MODES.entries()) {
    test(`${mode}: at unlock and page it says the vault did not open`, () => {
      for (const where of ["unlock", "page"] as const)
        expect(errorText(err("BAD_ANSWER"), where, alone)).toBe(rows.open[i]);
    });
    test(`${mode}: at save it says the text is still here`, () => {
      expect(errorText(err("BAD_ANSWER"), "save", alone)).toBe(rows.save[i]);
    });
    test(`${mode}: anywhere else it says this was not done`, () => {
      for (const where of ELSEWHERE)
        expect(errorText(err("BAD_ANSWER"), where, alone)).toBe(rows.else[i]);
    });
  }
});

describe("BUSY", () => {
  for (const [mode, alone] of MODES) {
    test(`${mode}: at save it says the text is still here`, () => {
      expect(errorText(err("BUSY"), "save", alone)).toBe(
        "Another change to your notes had not finished, so this was not done. Your text is still here. Try again in a moment.",
      );
    });
    test(`${mode}: anywhere else it leaves the text out`, () => {
      for (const where of NOT_SAVE)
        expect(errorText(err("BUSY"), where, alone)).toBe(
          "Another change to your notes had not finished, so this was not done. Try again in a moment.",
        );
    });
  }
});

describe("an unknown error", () => {
  for (const [mode, alone] of MODES) {
    test(`${mode}: at save it says the text is still here`, () => {
      for (const e of [err("ERROR"), new Error("x")])
        expect(errorText(e, "save", alone)).toBe(
          "Something went wrong, so this was not done. Your text is still here. Try again.",
        );
    });
    test(`${mode}: anywhere else it leaves the text out`, () => {
      for (const where of NOT_SAVE)
        expect(errorText(new Error("x"), where, alone)).toBe(
          "Something went wrong, so this was not done. Try again.",
        );
    });
  }
});

describe("NOT_FOUND, VAULT_MISSING and VAULT_OFF", () => {
  const NOT_RESTORE: Where[] = ["confirm", "delete", "other", "unlock", "page"];
  test("a note that is gone says its text is still here only at a save", () => {
    expect(errorText(err("NOT_FOUND"), "save", false)).toBe(
      "This note was deleted on another computer, so this was not saved. Your text is still here. Copy it into a new note to keep it.",
    );
    expect(errorText(err("NOT_FOUND"), "restore", false)).toBe(
      "This note is no longer in Recently deleted, so it was not restored.",
    );
    for (const where of NOT_RESTORE) {
      expect(errorText(err("NOT_FOUND"), where, false)).toBe(
        "This note is already gone. It was deleted on another computer.",
      );
      expect(errorText(err("NOT_FOUND"), where, true)).toBe(
        "This note is already gone.",
      );
    }
  });
  test("a vault that is gone says to copy the text only at a save", () => {
    expect(errorText(err("VAULT_MISSING"), "save", false)).toBe(
      "Your vault was deleted, on another computer or by someone using your account, so this was not saved. Copy your text somewhere safe before you close this window.",
    );
    for (const where of [...NOT_RESTORE, "restore"] as Where[]) {
      expect(errorText(err("VAULT_MISSING"), where, false)).toBe(
        "Your vault was deleted, on another computer or by someone using your account, so this was not done. Close this window and open it again from the menu.",
      );
      expect(errorText(err("VAULT_MISSING"), where, true)).toBe(
        "Your vault is no longer in this app's notes, so this was not done. Close this window and open it again from the menu.",
      );
    }
  });
  test("the vault turned off says not saved only at a save", () => {
    expect(errorText(err("VAULT_OFF"), "save", false)).toBe(
      "The vault is turned off on this server, so this was not saved.",
    );
    expect(errorText(err("VAULT_OFF"), "restore", false)).toBe(
      "The vault is turned off on this server, so this note was not restored.",
    );
    for (const where of NOT_RESTORE)
      expect(errorText(err("VAULT_OFF"), where, false)).toBe(
        "The vault is turned off on this server, so this was not done.",
      );
  });
});

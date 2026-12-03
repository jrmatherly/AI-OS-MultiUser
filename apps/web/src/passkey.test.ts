import { describe, expect, it } from "vitest";
import { passkeysWork } from "./passkey";

describe("passkeysWork", () => {
  it("the desktop window offers no passkey", () => {
    expect(passkeysWork("app:", true)).toBe(false);
  });

  it("a browser without the API offers none", () => {
    expect(passkeysWork("https:", false)).toBe(false);
  });

  it("a browser with it does", () => {
    expect(passkeysWork("https:", true)).toBe(true);
  });
});

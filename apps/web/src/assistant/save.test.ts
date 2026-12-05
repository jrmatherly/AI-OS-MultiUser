import { afterEach, expect, it, vi } from "vitest";
import { saveAnswer, savePath } from "./save";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("builds the path", () => {
  expect(savePath("Leave policy: 2026!", "2026-12-04", 1)).toBe(
    "assistant/2026-12-04-leave-policy-2026.md",
  );
  expect(savePath("Leave policy: 2026!", "2026-12-04", 2)).toBe(
    "assistant/2026-12-04-leave-policy-2026-2.md",
  );
});

it("a title with no letter or digit is answer", () => {
  expect(savePath("?! -- ...", "2026-12-04", 1)).toBe(
    "assistant/2026-12-04-answer.md",
  );
  expect(savePath("", "2026-12-04", 3)).toBe(
    "assistant/2026-12-04-answer-3.md",
  );
});

it("a long title is cut at 40 characters, with no hyphen at the end", () => {
  const title = `${"a".repeat(39)} bcdef`;
  expect(savePath(title, "2026-12-04", 1)).toBe(
    `assistant/2026-12-04-${"a".repeat(39)}.md`,
  );
  expect(savePath(`Äb ${"c".repeat(50)}`, "2026-12-04", 1)).toBe(
    `assistant/2026-12-04-äb-${"c".repeat(37)}.md`,
  );
});

it("a save after the session ended says signed out", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { error: { code: "UNAUTHENTICATED", message: "Sign in first" } },
        { status: 401 },
      ),
    ),
  );
  expect(await saveAnswer("Title", "Body")).toBe("signedOut");
});

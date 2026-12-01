import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { notesFor } from "./release-notes.mjs";

const LOG =
  "# Changes\n\nIntro.\n\n## 0.1.2\n\n- Two\n- More\n\n## 0.1.1\n\n- One\n\n## 0.1.0\n";

test("a version's notes are the lines under its heading, up to the next one", () => {
  expect(notesFor(LOG, "0.1.2")).toBe("- Two\n- More");
  expect(notesFor(LOG, "0.1.1")).toBe("- One");
});

test("a missing or empty entry is null, and a longer version is not matched by a shorter one", () => {
  expect(notesFor(LOG, "0.1.3")).toBeNull();
  expect(notesFor(LOG, "0.1.0")).toBeNull();
  expect(notesFor(LOG, "0.1")).toBeNull();
  expect(notesFor("## 0.1.20\n\n- x\n", "0.1.2")).toBeNull();
});

test("a subheading inside a version stays in its notes", () => {
  expect(
    notesFor("## 1.0.0\n\n### Fixes\n\n- a\n\n## 0.9.0\n\n- b\n", "1.0.0"),
  ).toBe("### Fixes\n\n- a");
});

// Fails the pull request that sets a version without writing its notes, before any tag exists.
test("the version in package.json has notes in the changelog", () => {
  const dir = join(import.meta.dirname, "..");
  const { version } = JSON.parse(
    readFileSync(join(dir, "package.json"), "utf8"),
  );
  expect(
    notesFor(readFileSync(join(dir, "CHANGELOG.md"), "utf8"), version),
  ).toMatch(/^- /m);
});

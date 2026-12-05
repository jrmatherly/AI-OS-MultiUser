import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shippedSkills } from "./index.js";

const KIT = join(import.meta.dirname, "../../../.claude/skills");

// The ten in apps/server/src/assistant/tools.ts.
const TOOLS = [
  "list_notes",
  "read_note",
  "search_notes",
  "create_note",
  "update_note",
  "list_personal_notes",
  "read_personal_note",
  "search_personal_notes",
  "create_personal_note",
  "update_personal_note",
].map((t) => `mcp__notes__${t}`);

const byName = (name: string) => {
  const s = shippedSkills().find((x) => x.name === name);
  if (s === undefined) throw new Error(`${name} is not shipped`);
  return s;
};

/** The `mcp__notes__` tool names a body holds, each once. */
const toolsIn = (body: string) => [
  ...new Set(body.match(/mcp__notes__[a-z_]+/g) ?? []),
];

it("three skills ship, by name, with the flags in the table", () => {
  expect(
    shippedSkills().map(({ name, personal, audience, kit }) => ({
      name,
      personal,
      audience,
      kit,
    })),
  ).toEqual([
    { name: "grill-me", personal: true, audience: "everyone", kit: "grill-me" },
    { name: "onboard", personal: true, audience: "everyone", kit: "onboard" },
    {
      name: "onboard-organization",
      personal: false,
      audience: "org-writers",
      kit: "onboard",
    },
  ]);
  for (const s of shippedSkills()) expect(s.body.trim()).not.toBe("");
});

it("each shipped text names only tools the assistant has", () => {
  for (const s of shippedSkills()) {
    for (const t of toolsIn(s.body)) expect(TOOLS).toContain(t);
  }
});

it("no shipped text holds an inline shell line or a word from the kit's file layout", () => {
  for (const s of shippedSkills()) {
    for (const word of [
      "!`",
      "AGENTS.md",
      "CLAUDE.md",
      "aios-intake",
      "archives/",
    ]) {
      expect(s.body, `${s.name} holds ${word}`).not.toContain(word);
    }
    // No frontmatter of its own: the server writes that.
    expect(s.body.startsWith("---")).toBe(false);
  }
});

it("grill-me never changes a note", () => {
  const tools = toolsIn(byName("grill-me").body);
  expect(tools).toContain("mcp__notes__create_personal_note");
  for (const t of ["update_personal_note", "create_note", "update_note"]) {
    expect(tools).not.toContain(`mcp__notes__${t}`);
  }
});

it("onboard reads and writes personal notes only", () => {
  const body = byName("onboard").body;
  for (const t of [
    "list_notes",
    "read_note",
    "search_notes",
    "create_note",
    "update_note",
  ]) {
    expect(toolsIn(body)).not.toContain(`mcp__notes__${t}`);
  }
  expect(body).not.toContain("about-business");
});

it("onboard-organization uses no personal tool", () => {
  const tools = toolsIn(byName("onboard-organization").body);
  expect(tools.length).toBeGreaterThan(0);
  for (const t of tools) expect(t).not.toContain("personal");
});

it("each description is the owner's sentence", () => {
  expect(
    Object.fromEntries(shippedSkills().map((s) => [s.name, s.description])),
  ).toEqual({
    "grill-me":
      'Interview the person one question at a time about a plan, a decision or an idea, and save each answer as a personal note. Use when they say "grill me" or "interview me", or ask to be questioned about something.',
    onboard:
      'Set up the person\'s own notes: who they are, how they write, their priorities and where they work. Use when they say "onboard me", "set me up" or "get started", or ask the assistant to learn about them.',
    "onboard-organization":
      "Set up the organization's notes: what it does, who it serves and its priorities this quarter. Use when the person asks to set up or onboard the organization.",
  });
});

it("each text was adapted from the kit file as it is now", () => {
  for (const s of shippedSkills()) {
    const kitFile = join(KIT, s.kit, "SKILL.md");
    const sha = createHash("sha256")
      .update(readFileSync(kitFile))
      .digest("hex");
    expect(
      sha,
      `${kitFile} changed. Read it beside packages/skills/assistant/${s.name}.md, carry over what applies, then set kitSha256 for ${s.name} in src/assistant.ts to ${sha}.`,
    ).toBe(s.kitSha256);
  }
});

import { expect, it } from "vitest";
import { skillHints, skillLine, toolLine } from "./tools";

const TOOLS = [
  "list_notes",
  "read_note",
  "search_notes",
  "list_personal_notes",
  "read_personal_note",
  "search_personal_notes",
  "create_note",
  "update_note",
  "create_personal_note",
  "update_personal_note",
];
const unknown = [
  toolLine("no_such_tool", true),
  toolLine("no_such_tool", false),
];

it("every tool the server can offer has two lines of its own", () => {
  const lines = TOOLS.flatMap((t) => [toolLine(t, true), toolLine(t, false)]);
  expect(new Set(lines).size).toBe(20);
  for (const l of lines) expect(unknown).not.toContain(l);
  expect(toolLine("read_note", true)).toBe("It read a note.");
  expect(toolLine("update_personal_note", false)).toBe(
    "It did not change a personal note.",
  );
});

it("a name with the prefix gives the same line", () => {
  for (const t of TOOLS)
    for (const ok of [true, false])
      expect(toolLine(`mcp__notes__${t}`, ok)).toBe(toolLine(t, ok));
});

it("an unknown tool has a line for each outcome", () => {
  expect(unknown).toEqual(["It used a tool.", "It could not use a tool."]);
  expect(toolLine("mcp__other__read_note", true)).toBe("It used a tool.");
  expect(toolLine("toString", true)).toBe("It used a tool.");
});

it("a skill has a line for each outcome, and one with no name", () => {
  expect(skillLine("grill-me", true)).toBe("It started the skill grill-me.");
  expect(skillLine("grill-me", false)).toBe(
    "It could not start the skill grill-me.",
  );
  expect(skillLine(undefined, false)).toBe("It could not start a skill.");
  expect(skillLine(undefined, true)).toBe("It could not start a skill.");
});

it("under the box, the personal skills are offered only with the box ticked", () => {
  const skills = [
    { name: "onboard-organization", personal: false },
    { name: "grill-me", personal: true },
    { name: "onboard", personal: true },
  ];
  expect(skillHints(skills, false)).toEqual([
    "Skills you can ask for: onboard-organization.",
    "To use grill-me and onboard, tick Use my personal notes.",
  ]);
  expect(skillHints(skills, true)).toEqual([
    "Skills you can ask for: onboard-organization, grill-me, and onboard.",
  ]);
  expect(skillHints(skills.slice(1), false)).toEqual([
    "To use grill-me and onboard, tick Use my personal notes.",
  ]);
  expect(skillHints([], false)).toEqual([]);
});

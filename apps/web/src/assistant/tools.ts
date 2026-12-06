import {
  SKILL_NOT_STARTED,
  skillNotStarted,
  skillStarted,
  skillsHeld,
  skillsOffered,
  TOOL_LINES,
  UNKNOWN_TOOL_LINES,
} from "../copy";

/** The line a tool call shows in the transcript, for `name` with or without the `mcp__notes__` prefix. */
export function toolLine(name: string, ok: boolean): string {
  const bare = name.replace(/^mcp__notes__/, "");
  const [done, failed] = Object.hasOwn(TOOL_LINES, bare)
    ? (TOOL_LINES[bare] as readonly [string, string])
    : UNKNOWN_TOOL_LINES;
  return ok ? done : failed;
}

/** The line a skill call shows. The server names only a skill of the turn's own. */
export function skillLine(name: string | undefined, ok: boolean): string {
  if (name === undefined) return SKILL_NOT_STARTED;
  return ok ? skillStarted(name) : skillNotStarted(name);
}

/** The sentences under the box: the skills offered now, then the personal ones held back while `personal` is off. */
export function skillHints(
  skills: { name: string; personal: boolean }[],
  personal: boolean,
): string[] {
  const offered = skills.filter((s) => personal || !s.personal);
  const held = skills.filter((s) => !personal && s.personal);
  return [
    ...(offered.length > 0 ? [skillsOffered(offered.map((s) => s.name))] : []),
    ...(held.length > 0 ? [skillsHeld(held.map((s) => s.name))] : []),
  ];
}

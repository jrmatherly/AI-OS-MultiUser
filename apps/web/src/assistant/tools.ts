import { TOOL_LINES, UNKNOWN_TOOL_LINES } from "../copy";

/** The line a tool call shows in the transcript, for `name` with or without the `mcp__notes__` prefix. */
export function toolLine(name: string, ok: boolean): string {
  const bare = name.replace(/^mcp__notes__/, "");
  const [done, failed] = Object.hasOwn(TOOL_LINES, bare)
    ? (TOOL_LINES[bare] as readonly [string, string])
    : UNKNOWN_TOOL_LINES;
  return ok ? done : failed;
}

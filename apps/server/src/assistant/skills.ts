import { createHash } from "node:crypto";
import type { SkillText } from "@aios/core";

/** The plugin's name, so the model calls `aios:<name>`. */
export const PLUGIN = "aios";

/** The exact `SKILL.md` the server writes for a version. */
export function skillMd(v: SkillText): string {
  // Written as JSON, so no character of the description can add a frontmatter key.
  return `---\nname: ${v.name}\ndescription: ${JSON.stringify(v.description)}\n---\n\n${v.body}\n`;
}

/** The SHA-256 of `skillMd(v)`, in hex. What an audit row holds. */
export function skillHash(v: SkillText): string {
  return createHash("sha256").update(skillMd(v)).digest("hex");
}

/** The plugin folder's files: `.claude-plugin/plugin.json` and one `skills/<name>/SKILL.md` each. */
export function skillFiles(set: {
  digest: string;
  skills: readonly SkillText[];
}): Record<string, string> {
  return {
    ".claude-plugin/plugin.json": JSON.stringify({
      name: PLUGIN,
      version: set.digest,
      description: "Skills this server placed",
    }),
    ...Object.fromEntries(
      set.skills.map((s) => [`skills/${s.name}/SKILL.md`, skillMd(s)]),
    ),
  };
}

/** `dir` is where the folder was placed. `skills` is name to what was placed. */
export type TurnSkills = {
  dir: string;
  skills: Record<string, { version: number; sha256: string }>;
};

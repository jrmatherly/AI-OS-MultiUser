import { SKILLS_ROOT } from "@aios/skills";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";

/** The kit's skills, served as written. Strict: a skill the extension would skip fails the load instead. */
export const skillsCatalog = (): Promise<SkillCatalog> =>
  loadSkills(SKILLS_ROOT, { strict: true });

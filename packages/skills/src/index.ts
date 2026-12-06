import { join } from "node:path";

/** The kit's skills that build.mjs copies from .claude/skills, sorted. A new skill is a decision: add it here. */
export const SKILL_NAMES: readonly string[] = Object.freeze([
  "3d-brain",
  "audit",
  "grill-me",
  "level-up",
  "link",
  "onboard",
]);

/** The built skills, one folder each. The same path from src and from dist. */
export const SKILLS_ROOT: string = join(import.meta.dirname, "../dist/skills");

export {
  ASSISTANT_ROOT,
  type ShippedSkill,
  shippedSkills,
} from "./assistant.js";

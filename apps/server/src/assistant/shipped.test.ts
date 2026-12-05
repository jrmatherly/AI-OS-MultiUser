import { checkSkillText, SKILL_LIMITS } from "@aios/core";
import { shippedSkills } from "@aios/skills";
import { expect, it } from "vitest";

it("each shipped text fits the store's limits", () => {
  const shipped = shippedSkills();
  for (const s of shipped) expect(() => checkSkillText(s)).not.toThrow();
  expect(shipped.length).toBeLessThan(SKILL_LIMITS.names);
});

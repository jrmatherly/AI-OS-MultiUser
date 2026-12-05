import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The shape of core's `Shipped`, declared here so this package gains no dependency.
 * The server assigns `shippedSkills()` to its `Shipped[]`, so its typecheck fails if the two part.
 */
export type ShippedSkill = {
  name: string;
  description: string;
  body: string;
  personal: boolean;
  audience: "everyone" | "org-writers";
  /** The kit skill in .claude/skills this text was adapted from, and that file's SHA-256. */
  kit: string;
  kitSha256: string;
};

/** The built texts, one `<name>.md` each. The same path from src and from dist. */
export const ASSISTANT_ROOT: string = join(
  import.meta.dirname,
  "../dist/assistant",
);

const GRILL_ME_KIT =
  "69c8a36d421a238e0b5024c07369cb4c65f371500e78d8a9ec814df71479743e";
const ONBOARD_KIT =
  "d600d7d1fb50322833058c913c9719d66e91dafef815b85149474730eaca8925";

// The model picks a skill by its description alone, so each is the owner's sentence, word for word.
const SHIPPED: readonly Omit<ShippedSkill, "body">[] = [
  {
    name: "grill-me",
    description:
      'Interview the person one question at a time about a plan, a decision or an idea, and save each answer as a personal note. Use when they say "grill me" or "interview me", or ask to be questioned about something.',
    personal: true,
    audience: "everyone",
    kit: "grill-me",
    kitSha256: GRILL_ME_KIT,
  },
  {
    name: "onboard",
    description:
      'Set up the person\'s own notes: who they are, how they write, their priorities and where they work. Use when they say "onboard me", "set me up" or "get started", or ask the assistant to learn about them.',
    personal: true,
    audience: "everyone",
    kit: "onboard",
    kitSha256: ONBOARD_KIT,
  },
  {
    name: "onboard-organization",
    description:
      "Set up the organization's notes: what it does, who it serves and its priorities this quarter. Use when the person asks to set up or onboard the organization.",
    personal: false,
    audience: "org-writers",
    kit: "onboard",
    kitSha256: ONBOARD_KIT,
  },
];

/** The skills this release ships for the built-in assistant, sorted by name. */
export function shippedSkills(): ShippedSkill[] {
  return SHIPPED.map((s) => ({
    ...s,
    body: readFileSync(join(ASSISTANT_ROOT, `${s.name}.md`), "utf8"),
  }));
}

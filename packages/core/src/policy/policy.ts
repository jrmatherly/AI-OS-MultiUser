import type { Actor } from "./actor.js";

export type Target =
  | { scope: "org" }
  | { scope: "team"; teamId: string }
  | { scope: "personal"; ownerId: string };

const ORG_WRITERS: readonly Actor["orgRole"][] = ["owner", "admin", "editor"];

/** The one access decision in code. The database's row-level security is the second, independent layer. */
export function decide(
  actor: Actor,
  action: "read" | "write",
  target: Target,
): boolean {
  switch (target.scope) {
    case "org":
      return action === "read" || ORG_WRITERS.includes(actor.orgRole);
    case "team":
      return actor.teamIds.includes(target.teamId);
    case "personal":
      return target.ownerId === actor.userId;
  }
}

/** Owners, administrators and editors may send a skill version. Only an owner may approve, refuse or stop one. */
export function decideSkill(
  actor: Actor,
  action: "submit" | "approve",
): boolean {
  return action === "submit"
    ? ORG_WRITERS.includes(actor.orgRole)
    : actor.orgRole === "owner";
}

/** Owners and administrators set spending limits, model prices and the settings of scheduled runs. */
export function decideBudget(actor: Actor): boolean {
  return actor.orgRole === "owner" || actor.orgRole === "admin";
}

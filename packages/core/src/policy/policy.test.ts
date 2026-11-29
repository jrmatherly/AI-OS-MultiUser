import { expect, it } from "vitest";
import type { Actor } from "./actor.js";
import { decide, type Target } from "./policy.js";

const as = (orgRole: Actor["orgRole"], teamIds: string[] = []): Actor => ({
  userId: "u1",
  sessionId: "s1",
  orgRole,
  teamIds,
});

const org: Target = { scope: "org" };
const t1: Target = { scope: "team", teamId: "t1" };
const mine: Target = { scope: "personal", ownerId: "u1" };
const theirs: Target = { scope: "personal", ownerId: "u2" };

// The team and personal denials use an org owner: no role opens them.
it.each([
  ["org read, member", true, as("member"), "read", org],
  ["org write, member", false, as("member"), "write", org],
  ["org write, editor", true, as("editor"), "write", org],
  ["org write, admin", true, as("admin"), "write", org],
  ["org write, owner", true, as("owner"), "write", org],
  ["team read, in that team", true, as("member", ["t1"]), "read", t1],
  ["team write, in that team", true, as("member", ["t1"]), "write", t1],
  ["team read, in another team", false, as("owner", ["t2"]), "read", t1],
  ["team write, in another team", false, as("owner", ["t2"]), "write", t1],
  ["personal read, the owner", true, as("member"), "read", mine],
  ["personal write, the owner", true, as("member"), "write", mine],
  ["personal read, someone else", false, as("owner"), "read", theirs],
  ["personal write, someone else", false, as("owner"), "write", theirs],
] as const)("decide: %s is %s", (_, expected, actor, action, target) => {
  expect(decide(actor, action, target)).toBe(expected);
});

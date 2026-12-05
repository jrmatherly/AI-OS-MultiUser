import { type Actor, decideSkill } from "@aios/core";
import { expect, it } from "vitest";
import { orgRoles } from "./access.js";

it("the role statements and decideSkill agree", () => {
  for (const role of ["owner", "admin", "editor", "member"] as const) {
    const actor: Actor = {
      userId: "u",
      sessionId: "s",
      orgRole: role,
      teamIds: [],
    };
    const may = (action: "publish" | "approve") =>
      orgRoles[role].authorize({ skills: [action] }).success;
    expect(may("approve")).toBe(decideSkill(actor, "approve"));
    expect(may("publish")).toBe(decideSkill(actor, "submit"));
  }
  expect(orgRoles.owner.authorize({ skills: ["approve"] }).success).toBe(true);
  expect(orgRoles.editor.authorize({ skills: ["publish"] }).success).toBe(true);
});

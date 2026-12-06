import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements as userStatements } from "better-auth/plugins/admin/access";
import {
  memberAc,
  adminAc as orgAdminAc,
  defaultStatements as orgStatements,
  ownerAc,
} from "better-auth/plugins/organization/access";

/** Organization roles. A member row may hold several, comma-separated. */
export const orgAc = createAccessControl({
  ...orgStatements,
  notes: ["read", "write-org"],
  skills: ["publish", "approve"],
} as const);

export const orgRoles = {
  owner: orgAc.newRole({
    ...ownerAc.statements,
    notes: ["read", "write-org"],
    skills: ["publish", "approve"],
  }),
  admin: orgAc.newRole({
    ...orgAdminAc.statements,
    notes: ["read", "write-org"],
    skills: ["publish"],
  }),
  editor: orgAc.newRole({
    ...memberAc.statements,
    notes: ["read", "write-org"],
    skills: ["publish"],
  }),
  member: orgAc.newRole({ ...memberAc.statements, notes: ["read"] }),
};

/**
 * A member only an owner may act on: an owner, an admin, or a holder of the
 * global admin role. An admin who could change, reset or remove one could
 * sign in as them, and from there reach the owner.
 */
export const reservedForOwner = (
  memberRole: string,
  userRole: string | null | undefined,
) =>
  memberRole.split(",").some((r) => r === "owner" || r === "admin") ||
  (userRole ?? "").split(",").includes("admin");

/** User roles for the admin plugin. */
export const adminAc = createAccessControl(userStatements);

export const adminRoles = {
  // Everything but impersonation, so an administrator cannot act as a user.
  admin: adminAc.newRole({
    user: userStatements.user.filter((p) => !p.startsWith("impersonate")),
    session: [...userStatements.session],
  }),
  user: adminAc.newRole({ user: [], session: [] }),
};

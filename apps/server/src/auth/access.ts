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
} as const);

export const orgRoles = {
  owner: orgAc.newRole({
    ...ownerAc.statements,
    notes: ["read", "write-org"],
  }),
  admin: orgAc.newRole({
    ...orgAdminAc.statements,
    notes: ["read", "write-org"],
  }),
  editor: orgAc.newRole({
    ...memberAc.statements,
    notes: ["read", "write-org"],
  }),
  member: orgAc.newRole({ ...memberAc.statements, notes: ["read"] }),
};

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

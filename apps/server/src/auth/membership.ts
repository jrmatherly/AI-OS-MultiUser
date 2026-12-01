import { randomBytes } from "node:crypto";
import type { Actor } from "@aios/core";
import { endConnections } from "../connector/grants.js";
import type { ServerDeps } from "../deps.js";
import { reservedForOwner } from "./access.js";

export class MembershipError extends Error {
  constructor(readonly code: "FORBIDDEN" | "NOT_FOUND" | "LAST_OWNER") {
    super(code);
  }
}

type Caller = { actor: Actor; headers: Headers };
type Member = {
  id: string;
  userId: string;
  organizationId: string;
  role: string;
};

const rolesOf = (m: { role: string } | null) => m?.role.split(",") ?? [];

const contextOf = (deps: ServerDeps) => deps.auth.$context;

// One organization per deployment, so a user has at most one member row.
const memberOf = async (deps: ServerDeps, userId: string) =>
  (await contextOf(deps)).adapter.findOne<Member>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });

/** The target's member row, once the caller may act on it. */
async function targetOf(
  deps: ServerDeps,
  caller: Caller,
  userId: string,
): Promise<Member> {
  // The row, not the actor, so a demoted caller is refused at once.
  const callerRoles = rolesOf(await memberOf(deps, caller.actor.userId));
  if (!callerRoles.includes("owner") && !callerRoles.includes("admin")) {
    throw new MembershipError("FORBIDDEN");
  }
  const target = await memberOf(deps, userId);
  if (target === null) throw new MembershipError("NOT_FOUND");
  if (!callerRoles.includes("owner")) {
    const user = await (await contextOf(deps)).adapter.findOne<{
      role: string | null;
    }>({ model: "user", where: [{ field: "id", value: userId }] });
    if (reservedForOwner(target.role, user?.role)) {
      throw new MembershipError("FORBIDDEN");
    }
  }
  return target;
}

/**
 * Removes the member, bans the account, drops its key and ends its
 * connections. The ban stops a removed member rejoining through an identity
 * provider that auto-joins.
 */
export async function removeMember(
  deps: ServerDeps,
  caller: Caller,
  userId: string,
): Promise<void> {
  const target = await targetOf(deps, caller, userId);
  const ctx = await contextOf(deps);
  if (rolesOf(target).includes("owner")) {
    const owners = await ctx.adapter.findMany<Member>({
      model: "member",
      where: [
        { field: "organizationId", value: target.organizationId },
        { field: "role", value: "owner", operator: "contains" },
      ],
    });
    if (owners.filter((m) => rolesOf(m).includes("owner")).length <= 1) {
      throw new MembershipError("LAST_OWNER");
    }
  }
  // Removing yourself would ban you; leaving is a different action.
  if (userId === caller.actor.userId) throw new MembershipError("FORBIDDEN");

  // Ban, sign out and drop the key before the member row goes, so a failure
  // leaves a banned member that a retry can still find and finish.
  // What banUser does. Its endpoint needs the global admin role, which an
  // invited organization admin does not hold.
  await ctx.internalAdapter.updateUser(userId, {
    banned: true,
    banReason: "Removed from the organization",
    banExpires: null,
  });
  await ctx.internalAdapter.deleteUserSessions(userId);
  deps.keyBus.dropUser(userId);
  // A refresh token outlives the sessions.
  await endConnections(deps, userId, "removal", caller.actor.userId);
  // It takes a member id, and deletes the team memberships with the member row.
  await deps.auth.api.removeMember({
    body: {
      memberIdOrEmail: target.id,
      organizationId: target.organizationId,
    },
    headers: caller.headers,
  });
  await deps.audit({
    type: "member.removed",
    actorId: caller.actor.userId,
    subjectId: userId,
    data: { role: target.role },
  });
}

/**
 * Sets a random password, signs the user out everywhere and makes them choose
 * a new one at the next sign-in. For deployments without SMTP.
 */
export async function adminResetPassword(
  deps: ServerDeps,
  caller: Caller,
  userId: string,
): Promise<{ temporaryPassword: string }> {
  await targetOf(deps, caller, userId);
  // A stolen session could otherwise take the account without the old password.
  if (userId === caller.actor.userId) throw new MembershipError("FORBIDDEN");
  const ctx = await contextOf(deps);
  // A user who signs in only through an identity provider is not given a password.
  if ((await ctx.internalAdapter.findCredentialAccount(userId)) === null) {
    throw new MembershipError("FORBIDDEN");
  }

  // 15 bytes is 20 base64url characters.
  const temporaryPassword = randomBytes(15).toString("base64url");
  // What setUserPassword and revokeUserSessions do; their endpoints need the
  // global admin role too.
  await ctx.internalAdapter.updatePassword(
    userId,
    await ctx.password.hash(temporaryPassword),
  );
  await ctx.internalAdapter.updateUser(userId, { mustChangePassword: true });
  await ctx.internalAdapter.deleteUserSessions(userId);
  deps.keyBus.dropUser(userId);
  await endConnections(deps, userId, "reset", caller.actor.userId);
  await deps.audit({
    type: "admin.password-reset",
    actorId: caller.actor.userId,
    subjectId: userId,
  });
  return { temporaryPassword };
}

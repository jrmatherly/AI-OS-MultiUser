import { randomBytes } from "node:crypto";
import type { Actor } from "@aios/core";
import { endConnections } from "../connector/grants.js";
import type { ServerDeps } from "../deps.js";
import { reservedForOwner } from "./access.js";
import { cancelInvitations, endSessions } from "./end-access.js";
import { removePasskeys } from "./passkeys.js";
import {
  clearLeaver,
  DIRECTORY_BAN,
  SCIM_CONNECTION,
  scimHandler,
} from "./scim.js";

export class MembershipError extends Error {
  constructor(readonly code: "FORBIDDEN" | "NOT_FOUND" | "LAST_OWNER") {
    super(code);
  }
}

export type Caller = { actor: Actor; headers: Headers };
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

/** The caller's roles, once they hold owner or admin. */
async function administratorRoles(
  deps: ServerDeps,
  caller: Caller,
): Promise<string[]> {
  // The row, not the actor, so a demoted caller is refused at once.
  const callerRoles = rolesOf(await memberOf(deps, caller.actor.userId));
  if (!callerRoles.includes("owner") && !callerRoles.includes("admin")) {
    throw new MembershipError("FORBIDDEN");
  }
  return callerRoles;
}

/** The target's member row, once the caller may act on it. */
async function targetOf(
  deps: ServerDeps,
  caller: Caller,
  userId: string,
): Promise<Member> {
  const callerRoles = await administratorRoles(deps, caller);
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
  await cancelInvitations(ctx.adapter, userId);
  // It takes a member id, and deletes the team memberships with the member row.
  await deps.auth.api.removeMember({
    body: {
      memberIdOrEmail: target.id,
      organizationId: target.organizationId,
    },
    headers: caller.headers,
  });
  await clearLeaver(deps, userId);
  await deps.audit({
    type: "member.removed",
    actorId: caller.actor.userId,
    subjectId: userId,
    data: { role: target.role },
  });
}

const RELEASED = "@released.invalid";

/** Whether `releaseAddress` gave this account its placeholder address. */
export const isReleased = (email: string): boolean => email.endsWith(RELEASED);

/** Frees the address of a person the directory deactivated, so the directory can send a new person with it. */
export async function releaseAddress(
  deps: ServerDeps,
  caller: Caller,
  userId: string,
): Promise<void> {
  await administratorRoles(deps, caller);
  const { adapter } = await contextOf(deps);
  const user = await adapter.findOne<{
    name: string;
    email: string;
    banned?: boolean | null;
    banReason?: string | null;
  }>({ model: "user", where: [{ field: "id", value: userId }] });
  if (
    user?.banned !== true ||
    user.banReason !== DIRECTORY_BAN ||
    isReleased(user.email) ||
    (await memberOf(deps, userId)) !== null
  ) {
    throw new MembershipError("NOT_FOUND");
  }
  const record = await adapter.findOne<{ id: string }>({
    model: "scimUser",
    where: [
      { field: "userId", value: userId },
      { field: "connectionId", value: SCIM_CONNECTION },
    ],
  });
  // Through the plugin, which removes its own rows and frees the userName it
  // refuses to give twice.
  if (record !== null) {
    const token = deps.config.scim?.tokens[0];
    if (token === undefined) throw new Error("scim: a record with SCIM off");
    const r = await scimHandler(deps)(
      new Request(
        `${deps.config.publicUrl}/api/auth/scim/v2/Users/${encodeURIComponent(record.id)}`,
        { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
      ),
    );
    if (r.status !== 204)
      throw new Error(`scim: the delete answered ${r.status}`);
  }
  // The plugin keeps the directory id after a delete and would hand a later
  // push of it this account, past resolveUser.
  await adapter.deleteMany({
    model: "scimIdentityTombstone",
    where: [{ field: "userId", value: userId }],
  });
  await adapter.update({
    model: "user",
    where: [{ field: "id", value: userId }],
    update: {
      email: `released-${userId}${RELEASED}`,
      emailVerified: false,
      // A person pushed with no display name is named by their address.
      ...(user.name.toLowerCase() === user.email && {
        name: "Released account",
      }),
    },
  });
  await deps.audit({
    type: "directory.released",
    actorId: caller.actor.userId,
    subjectId: userId,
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
  await endSessions(ctx, userId);
  deps.keyBus.dropUser(userId);
  await endConnections(deps, userId, "reset", caller.actor.userId);
  await removePasskeys(deps, userId, "reset", caller.actor.userId);
  await deps.audit({
    type: "admin.password-reset",
    actorId: caller.actor.userId,
    subjectId: userId,
  });
  return { temporaryPassword };
}

/**
 * Removes a person's passkeys, for one who lost a device. Their sessions stay:
 * removing the member is the tool for ending those.
 */
export async function adminRemovePasskeys(
  deps: ServerDeps,
  caller: Caller,
  userId: string,
): Promise<{ passkeys: number }> {
  await targetOf(deps, caller, userId);
  // The Passkeys page is the person's own way.
  if (userId === caller.actor.userId) throw new MembershipError("FORBIDDEN");
  const ctx = await contextOf(deps);
  const held = await ctx.adapter.count({
    model: "passkey",
    where: [{ field: "userId", value: userId }],
  });
  if (held === 0) return { passkeys: 0 };
  // Before the delete, so a failure between the two never leaves the person untold.
  const user = await ctx.internalAdapter.updateUser(userId, {
    passkeysRemoved: true,
  });
  const passkeys = await removePasskeys(
    deps,
    userId,
    "admin",
    caller.actor.userId,
  );
  if (deps.mail !== undefined && user !== null) {
    try {
      await deps.mail.send({
        to: user.email,
        subject: "Your passkeys were removed",
        text: `An administrator removed the passkeys on your AIOS account at ${deps.config.publicUrl}. Sign in another way and add one again. If you did not expect this, ask an owner.`,
      });
    } catch {
      // The error can carry the address; the removal stands.
      deps.log("passkeys: the mail telling a person of the removal failed");
    }
  }
  return { passkeys };
}

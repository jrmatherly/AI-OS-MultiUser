import type { DBTransactionAdapter } from "better-auth";
import { deleteGrants } from "../connector/grants.js";
import type { ServerDeps } from "../deps.js";

/**
 * Deletes the person's sessions, all or all but `keep`, then marks their
 * member row, so the member gate reads afresh a deleted session the cookie
 * cache still carries. For a person who stays a member.
 */
export async function endSessions(
  ctx: Awaited<ServerDeps["auth"]["$context"]>,
  userId: string,
  keep?: string,
): Promise<void> {
  if (keep === undefined) {
    await ctx.internalAdapter.deleteUserSessions(userId);
  } else {
    const others = (await ctx.internalAdapter.listSessions(userId)).filter(
      (s) => s.id !== keep,
    );
    if (others.length > 0) {
      await ctx.internalAdapter.deleteSessions(others.map((s) => s.token));
    }
  }
  // After the deletes: a session made before them is reread.
  await ctx.adapter.update({
    model: "member",
    where: [{ field: "userId", value: userId }],
    update: { sessionsEndedAt: new Date() },
  });
}

/** Cancels the invitations the person sent that nobody has accepted: accepting one reads nothing about its sender. */
export const cancelInvitations = (
  adapter: Pick<DBTransactionAdapter, "updateMany">,
  userId: string,
) =>
  adapter.updateMany({
    model: "invitation",
    where: [
      { field: "inviterId", value: userId },
      { field: "status", value: "pending" },
    ],
    update: { status: "canceled" },
  });

/**
 * Ends a person's access with the given adapter only, so it commits or rolls back with the caller's transaction:
 * the ban, the global role, the grants, the team rows, the invitations they sent, every account row and passkey, their pending password resets and the member row. Sessions and keys are the caller's.
 */
export async function endAccess(
  adapter: DBTransactionAdapter,
  userId: string,
  banReason: string,
): Promise<{ role: string | null; connections: number }> {
  const theirs = [{ field: "userId", value: userId }];
  // The setup owner's global admin role goes too: a person who returns
  // comes back as a plain member, whom the paired provider links by address.
  await adapter.update({
    model: "user",
    where: [{ field: "id", value: userId }],
    update: { banned: true, banReason, banExpires: null, role: "user" },
  });
  const connections = await deleteGrants(adapter, theirs);
  await adapter.deleteMany({ model: "teamMember", where: theirs });
  await cancelInvitations(adapter, userId);
  // The password and every provider's link come back only through the paired
  // provider, and the passkeys by registering again after that sign-in.
  await adapter.deleteMany({ model: "account", where: theirs });
  await adapter.deleteMany({ model: "passkey", where: theirs });
  // A reset link mailed earlier would otherwise make a password again.
  await adapter.deleteMany({
    model: "verification",
    where: [
      { field: "value", value: userId },
      {
        field: "identifier",
        value: "reset-password:",
        operator: "starts_with",
      },
    ],
  });
  const member = await adapter.findOne<{ role: string }>({
    model: "member",
    where: theirs,
  });
  await adapter.deleteMany({ model: "member", where: theirs });
  return { role: member?.role ?? null, connections };
}

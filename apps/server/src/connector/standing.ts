import type { Actor } from "@aios/core";
import { getCurrentAdapter } from "better-auth";
import type { ServerDeps } from "../deps.js";

/** Better Auth's adapter, or the one bound to its open transaction. */
type Adapter = Pick<
  Awaited<ServerDeps["auth"]["$context"]>["adapter"],
  "findOne" | "findMany"
>;

const ROLE_ORDER = ["owner", "admin", "editor", "member"] as const;

/**
 * The highest role on the user's member row, and when the row was made or the
 * person's sessions were last ended, or undefined with no row. Membership is
 * the row, never a session's activeOrganizationId.
 */
export async function membershipOf(
  adapter: Adapter,
  userId: string,
): Promise<{ orgRole: Actor["orgRole"]; since: Date } | undefined> {
  const member = await adapter.findOne<{
    role: string;
    createdAt: Date;
    sessionsEndedAt?: Date | null;
  }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });
  const roles = member?.role.split(",") ?? [];
  const orgRole = ROLE_ORDER.find((r) => roles.includes(r));
  if (member === null || orgRole === undefined) return undefined;
  const made = new Date(member.createdAt);
  const ended =
    member.sessionsEndedAt == null ? made : new Date(member.sessionsEndedAt);
  return { orgRole, since: ended > made ? ended : made };
}

/** The highest role on the user's member row, or undefined with no row. */
export const orgRoleOf = async (
  adapter: Adapter,
  userId: string,
): Promise<Actor["orgRole"] | undefined> =>
  (await membershipOf(adapter, userId))?.orgRole;

export async function teamIdsOf(
  adapter: Adapter,
  userId: string,
): Promise<string[]> {
  const teams = await adapter.findMany<{ teamId: string }>({
    model: "teamMember",
    where: [{ field: "userId", value: userId }],
  });
  return teams.map((t) => t.teamId);
}

/**
 * What a connector token or a scheduled run may stand on: a member row, no ban
 * and no hold for a password change, read from the database each time. The
 * current adapter, so a Better Auth callback inside its transaction does not
 * wait on PGlite's one connection.
 */
export async function standingOf(
  deps: Pick<ServerDeps, "auth">,
  userId: string,
): Promise<{ orgRole: Actor["orgRole"]; teamIds: string[] } | null> {
  const adapter = await getCurrentAdapter((await deps.auth.$context).adapter);
  const user = await adapter.findOne<{
    banned: boolean | null;
    mustChangePassword: boolean | null;
  }>({ model: "user", where: [{ field: "id", value: userId }] });
  if (
    user === null ||
    user.banned === true ||
    user.mustChangePassword === true
  ) {
    return null;
  }
  const orgRole = await orgRoleOf(adapter, userId);
  if (orgRole === undefined) return null;
  return { orgRole, teamIds: await teamIdsOf(adapter, userId) };
}

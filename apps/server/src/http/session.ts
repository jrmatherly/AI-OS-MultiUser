import type { Actor } from "@aios/core";
import type { MiddlewareHandler } from "hono";
import type { ServerDeps } from "../deps.js";
import { HttpError } from "./errors.js";

type Session = NonNullable<
  Awaited<ReturnType<ServerDeps["auth"]["api"]["getSession"]>>
>;

export type AppEnv = {
  Variables: { session: Session | null; actor: Actor };
};

/** Where a user who must change their password may still go. */
const UNHELD = new Set([
  "/api/auth/change-password",
  "/api/auth/sign-out",
  "/api/me",
]);

const ROLE_ORDER = ["owner", "admin", "editor", "member"] as const;

const readSession = (deps: ServerDeps, headers: Headers, fresh: boolean) =>
  deps.auth.api.getSession({
    headers,
    // The refreshed cookie would be dropped here, so Better Auth's own
    // handler is left to slide the session.
    query: { disableCookieCache: fresh, disableRefresh: true },
  });

const unauthenticated = () =>
  new HttpError(401, "UNAUTHENTICATED", "Sign in first");

/**
 * Reads the session once for every /api request, and holds a user who must
 * change their password there. Mounted before every route, so a route added
 * later is held too.
 */
export function sessionGate(deps: ServerDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let session = await readSession(deps, c.req.raw.headers, false);
    // The cookie cache can still carry a flag a password change just cleared.
    if (session?.user.mustChangePassword) {
      session = await readSession(deps, c.req.raw.headers, true);
    }
    c.set("session", session);
    if (session?.user.mustChangePassword && !UNHELD.has(c.req.path)) {
      throw new HttpError(
        403,
        "PASSWORD_CHANGE_REQUIRED",
        "Choose a new password first",
      );
    }
    await next();
  };
}

function memberGate(
  deps: ServerDeps,
  fresh: boolean,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const headers = c.req.raw.headers;
    const session = fresh
      ? await readSession(deps, headers, true)
      : c.get("session");
    if (!session || session.session.impersonatedBy) throw unauthenticated();
    const { adapter } = await deps.auth.$context;
    const userId = session.user.id;
    // Membership is the row, never the session's activeOrganizationId.
    const member = await adapter.findOne<{ role: string }>({
      model: "member",
      where: [{ field: "userId", value: userId }],
    });
    const roles = member?.role.split(",") ?? [];
    const orgRole = ROLE_ORDER.find((r) => roles.includes(r));
    if (orgRole === undefined) {
      // A removal deletes the sessions, which the cookie cache has not seen yet.
      if (!fresh && (await readSession(deps, headers, true)) === null) {
        throw unauthenticated();
      }
      throw new HttpError(403, "NOT_A_MEMBER", "You are not a member");
    }
    const teams = await adapter.findMany<{ teamId: string }>({
      model: "teamMember",
      where: [{ field: "userId", value: userId }],
    });
    c.set("session", session);
    c.set("actor", {
      userId,
      sessionId: session.session.id,
      orgRole,
      teamIds: teams.map((t) => t.teamId),
    });
    await next();
  };
}

/** A member, read from the database on every request. The session may come from the cookie cache. */
export const requireMember = (deps: ServerDeps) => memberGate(deps, false);

/** As requireMember, with the session read from the database: sees a revocation at once. */
export const requireFreshSession = (deps: ServerDeps) => memberGate(deps, true);

/** After a member gate. Anyone but an owner or admin is told the route is not there. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { orgRole } = c.get("actor");
  if (orgRole !== "owner" && orgRole !== "admin") {
    throw new HttpError(404, "NOT_FOUND", "Not found");
  }
  await next();
};

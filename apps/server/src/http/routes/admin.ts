import {
  AuditNotAllowedError,
  appendAudit,
  listAudit,
  purgePersonalSpace,
  verifyAuditChain,
  withUser,
} from "@aios/core";
import { Hono } from "hono";
import { z } from "zod";
import { createInvite } from "../../auth/invites.js";
import {
  adminRemovePasskeys,
  adminResetPassword,
  isReleased,
  releaseAddress,
  removeMember,
} from "../../auth/membership.js";
import { DIRECTORY_BAN, SCIM_CONNECTION } from "../../auth/scim.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import {
  type AppEnv,
  requireAdmin,
  requireFreshSession,
  requireMember,
} from "../session.js";

const inviteBody = z.object({
  email: z.string(),
  role: z.enum(["member", "editor", "admin"]),
  teamId: z.string().optional(),
});

// Bearer links, temporary passwords and everyone's email stay out of every cache.
const NO_STORE = { "cache-control": "no-store" };

/** A non-negative integer query value, the default when absent, else 400. */
function intParam(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = /^\d{1,15}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(n >= min && n <= max)) {
    throw new HttpError(
      400,
      "INVALID_INPUT",
      `${name} must be a whole number from ${min} to ${max}`,
    );
  }
  return n;
}

/** Member administration and the audit log. The administration routes read a fresh session. */
export function adminRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>()
    .use("/api/admin/*", requireFreshSession(deps), requireAdmin)
    .post("/api/admin/invites", async (c) => {
      const input = await readBody(c, inviteBody);
      const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
      return c.json(await createInvite(deps, caller, input), 201, NO_STORE);
    })
    .get("/api/admin/invites", async (c) => {
      const rows = await (await deps.auth.$context).adapter.findMany<{
        id: string;
        email: string;
        role: string;
        teamId?: string | null;
        expiresAt: Date;
        mailed: boolean | null;
      }>({
        model: "invitation",
        where: [{ field: "status", value: "pending" }],
        sortBy: { field: "createdAt", direction: "asc" },
      });
      // The real clock, as Better Auth's own expiry check uses.
      const now = new Date();
      const invites = rows
        .filter((i) => new Date(i.expiresAt) > now)
        .map((i) => ({
          id: i.id,
          email: i.email,
          role: i.role,
          teamId: i.teamId ?? null,
          expiresAt: new Date(i.expiresAt).toISOString(),
          mailed: i.mailed === true,
          link: `${deps.config.publicUrl}/invite/${i.id}`,
        }));
      return c.json({ invites }, 200, NO_STORE);
    })
    .get("/api/admin/members", async (c) => {
      // list-members has no teams, list-team-members refuses an admin outside the
      // team, and nothing lists the removed members a purge is for.
      const { adapter } = await deps.auth.$context;
      type User = { id: string; name: string; email: string };
      const rows = await adapter.findMany<{ userId: string; role: string }>({
        model: "member",
        sortBy: { field: "createdAt", direction: "asc" },
      });
      const teamRows = await adapter.findMany<{
        userId: string;
        teamId: string;
      }>({ model: "teamMember" });
      const users = await adapter.findMany<User>({
        model: "user",
        where: [
          { field: "id", value: rows.map((m) => m.userId), operator: "in" },
        ],
      });
      // Only removeMember and the directory ban: the ban endpoints are closed.
      const banned = await adapter.findMany<
        User & { banReason?: string | null }
      >({
        model: "user",
        where: [{ field: "banned", value: true }],
      });
      // Whom the directory has sent, and so can end the access of.
      const managed = new Set(
        (
          await adapter.findMany<{ userId: string }>({
            model: "scimUser",
            where: [{ field: "connectionId", value: SCIM_CONNECTION }],
          })
        ).map((r) => r.userId),
      );
      const memberIds = new Set(rows.map((m) => m.userId));
      const person = ({ id, name, email }: User) => ({
        id,
        name,
        email,
        directory: managed.has(id),
      });
      const byId = new Map(users.map((u) => [u.id, u]));
      return c.json(
        {
          members: rows.flatMap((m) => {
            const u = byId.get(m.userId);
            if (u === undefined) return [];
            return [
              {
                ...person(u),
                role: m.role,
                teamIds: teamRows
                  .filter((t) => t.userId === m.userId)
                  .map((t) => t.teamId),
              },
            ];
          }),
          removed: banned
            .filter((u) => !memberIds.has(u.id))
            .map((u) => ({
              ...person(u),
              // Released already, so no longer the address to free.
              byDirectory:
                u.banReason === DIRECTORY_BAN && !isReleased(u.email),
            })),
        },
        200,
        NO_STORE,
      );
    })
    .delete("/api/admin/members/:userId", async (c) => {
      const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
      await removeMember(deps, caller, c.req.param("userId"));
      return c.body(null, 204);
    })
    .delete("/api/admin/users/:userId/personal", async (c) => {
      const actorId = c.get("actor").userId;
      const userId = c.req.param("userId");
      // Before the transaction: Better Auth must not run inside one. A removed user keeps this row.
      const user = await (await deps.auth.$context).adapter.findOne({
        model: "user",
        where: [{ field: "id", value: userId }],
      });
      if (user === null) throw new HttpError(404, "NOT_FOUND", "Not found");
      let line: string | undefined;
      await withUser(deps.db, actorId, async (trx) => {
        const count = await purgePersonalSpace(trx, userId);
        await appendAudit(
          trx,
          {
            type: "personal.purged",
            actorId,
            subjectId: userId,
            data: { count },
          },
          (l) => {
            line = l;
          },
        );
      });
      // After the commit, as the audit sink logs.
      if (line !== undefined) deps.log(line);
      deps.keyBus.dropUser(userId);
      return c.body(null, 204);
    })
    .post("/api/admin/users/:userId/release-address", async (c) => {
      const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
      await releaseAddress(deps, caller, c.req.param("userId"));
      return c.body(null, 204);
    })
    .post("/api/admin/users/:userId/reset-password", async (c) => {
      const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
      const result = await adminResetPassword(
        deps,
        caller,
        c.req.param("userId"),
      );
      return c.json(result, 200, NO_STORE);
    })
    .delete("/api/admin/users/:userId/passkeys", async (c) => {
      const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
      return c.json(
        await adminRemovePasskeys(deps, caller, c.req.param("userId")),
      );
    })
    .get("/api/audit", requireMember(deps), async (c) => {
      const after = intParam(
        c.req.query("after"),
        "after",
        0,
        Number.MAX_SAFE_INTEGER,
      );
      const limit = intParam(c.req.query("limit"), "limit", 1, 200);
      // The select policy decides which rows this member sees.
      const rows = await withUser(deps.db, c.get("actor").userId, (trx) =>
        listAudit(trx, { after, limit }),
      );
      return c.json({ rows });
    })
    .get(
      "/api/audit/verify",
      requireFreshSession(deps),
      requireAdmin,
      async (c) => {
        try {
          return c.json(
            await withUser(deps.db, c.get("actor").userId, verifyAuditChain),
          );
        } catch (e) {
          // The database's own role check: the route is not there for anyone else.
          if (e instanceof AuditNotAllowedError) {
            throw new HttpError(404, "NOT_FOUND", "Not found");
          }
          throw e;
        }
      },
    );
}

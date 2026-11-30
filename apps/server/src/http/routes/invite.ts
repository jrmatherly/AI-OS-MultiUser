import { Hono } from "hono";
import { z } from "zod";
import { acceptInviteWithPassword, readInvite } from "../../auth/invites.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import type { AppEnv } from "../session.js";

const acceptBody = z.object({ name: z.string(), password: z.string() });

/** The invitation link: anyone holding it may read and accept it. */
export function inviteRoutes(deps: ServerDeps) {
  return new Hono<AppEnv>()
    .get("/api/invite/:id", async (c) => {
      const invite = await readInvite(deps, c.req.param("id"));
      if (invite === null) {
        throw new HttpError(404, "NOT_FOUND", "The invitation is not valid");
      }
      return c.json(invite);
    })
    .post("/api/invite/:id", async (c) => {
      const body = await readBody(c, acceptBody);
      const cookies = await acceptInviteWithPassword(deps, {
        id: c.req.param("id"),
        ...body,
      });
      for (const cookie of cookies.getSetCookie()) {
        c.header("set-cookie", cookie, { append: true });
      }
      return c.json({ ok: true });
    });
}

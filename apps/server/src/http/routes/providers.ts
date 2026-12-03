import { Hono } from "hono";
import {
  addProvider,
  changeProvider,
  listProviders,
  removeProvider,
} from "../../auth/providers.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError } from "../errors.js";
import { type AppEnv, requireFreshSession, requireOwner } from "../session.js";

/** Any JSON: the provider's own parser names a failing field. */
async function json(c: { req: { json(): Promise<unknown> } }) {
  try {
    return await c.req.json();
  } catch {
    throw new HttpError(400, "INVALID_INPUT", "The body is not JSON");
  }
}

/** Identity providers, an owner's alone. */
export function providerRoutes(deps: ServerDeps) {
  return (
    new Hono<AppEnv>()
      // Also matches /api/admin/providers itself.
      .use("/api/admin/providers/*", requireFreshSession(deps), requireOwner)
      .get("/api/admin/providers", async (c) => {
        const { scim, publicUrl } = deps.config;
        return c.json({
          providers: await listProviders(deps),
          // The token stays in the deployment.
          scim: {
            on: scim !== undefined,
            address: `${publicUrl}/api/auth/scim/v2`,
            ...(scim !== undefined && { providerId: scim.providerId }),
          },
          passkeys: deps.config.passkeys,
        });
      })
      .post("/api/admin/providers", async (c) => {
        const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
        return c.json(await addProvider(deps, caller, await json(c)), 201);
      })
      .put("/api/admin/providers/:id", async (c) => {
        const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
        return c.json(
          await changeProvider(deps, caller, c.req.param("id"), await json(c)),
        );
      })
      .delete("/api/admin/providers/:id", async (c) => {
        const caller = { actor: c.get("actor"), headers: c.req.raw.headers };
        await removeProvider(deps, caller, c.req.param("id"));
        return c.json({ ok: true });
      })
  );
}

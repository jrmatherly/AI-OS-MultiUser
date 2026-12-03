import { Hono } from "hono";
import { z } from "zod";
import { completeWithToken } from "../../auth/bootstrap.js";
import { publicProviders } from "../../auth/sso-rules.js";
import type { ServerDeps } from "../../deps.js";
import { readBody } from "../errors.js";
import type { AppEnv } from "../session.js";

const setupBody = z.object({
  token: z.string(),
  email: z.string(),
  password: z.string(),
  name: z.string(),
  organizationName: z.string(),
});

/** The routes a person reaches before signing in for the first time. */
export function setupRoutes(deps: ServerDeps) {
  return (
    new Hono<AppEnv>()
      .get("/api/sign-in-options", async (c) =>
        c.json({
          password: deps.config.passwordLogin,
          providers: await publicProviders(deps),
          passkey: deps.config.passkeys,
        }),
      )
      // No attempt limit: the token is 32 random bytes and a wrong guess costs
      // one hash and one row update, so a limit would only lock the real
      // administrator out.
      .post("/api/setup", async (c) => {
        await completeWithToken(deps, await readBody(c, setupBody));
        return c.json({ ok: true });
      })
  );
}

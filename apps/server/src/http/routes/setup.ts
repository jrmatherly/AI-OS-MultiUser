import { getIP } from "better-auth/api";
import { Hono } from "hono";
import { z } from "zod";
import { completeWithToken } from "../../auth/bootstrap.js";
import { publicProviders } from "../../auth/sso-rules.js";
import type { ServerDeps } from "../../deps.js";
import { HttpError, readBody } from "../errors.js";
import type { AppEnv } from "../session.js";

const SETUP_WINDOW_MS = 10 * 60_000;
const SETUP_ATTEMPTS = 10;

const setupBody = z.object({
  token: z.string(),
  email: z.string(),
  password: z.string(),
  name: z.string(),
  organizationName: z.string(),
});

/** The routes a person reaches before signing in for the first time. */
export function setupRoutes(deps: ServerDeps) {
  // shortcut: counted in this process, which is right for one replica; a
  // second needs a shared store.
  const attempts = new Map<string, number[]>();

  return new Hono<AppEnv>()
    .get("/api/sign-in-options", (c) =>
      c.json({
        password: deps.config.passwordLogin,
        providers: publicProviders(deps.config),
      }),
    )
    .post("/api/setup", async (c) => {
      const now = deps.now();
      for (const [key, times] of attempts) {
        const live = times.filter((t) => t > now - SETUP_WINDOW_MS);
        if (live.length === 0) attempts.delete(key);
        else attempts.set(key, live);
      }
      // The address Better Auth's own rate limit uses, from the configured header.
      const client = getIP(c.req.raw, deps.auth.options) ?? "unknown";
      const mine = attempts.get(client) ?? [];
      if (mine.length >= SETUP_ATTEMPTS) {
        throw new HttpError(
          429,
          "RATE_LIMITED",
          "Too many attempts, wait a few minutes",
        );
      }
      attempts.set(client, [...mine, now]);
      await completeWithToken(deps, await readBody(c, setupBody));
      return c.json({ ok: true });
    });
}

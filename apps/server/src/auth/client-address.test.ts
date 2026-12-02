import { TRUSTED_PROXY_ENTRIES } from "@aios/core/testing";
import { expect, it } from "vitest";
import { forEachServerEngine, type Kit } from "../testing/kit.js";

const SESSION_KEY = "|/get-session";

/** The rate-limit key a session check with this `X-Forwarded-For` writes. */
async function keyFor(kit: Kit, forwardedFor: string): Promise<string> {
  const adapter = (await kit.auth.$context).adapter;
  const where = [
    { field: "key", operator: "ends_with" as const, value: SESSION_KEY },
  ];
  await adapter.deleteMany({ model: "rateLimit", where });
  const r = await kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/get-session`,
    { headers: { "x-forwarded-for": forwardedFor } },
  );
  expect(r.status).toBe(200);
  const rows = await adapter.findMany<{ key: string; lastRequest: number }>({
    model: "rateLimit",
    where,
  });
  const newest = rows.sort((a, b) => b.lastRequest - a.lastRequest)[0];
  if (newest === undefined)
    throw new Error("no rate-limit key for /get-session");
  return newest.key;
}

// Under Vitest NODE_ENV is "test", where Better Auth keys a request with no
// address as 127.0.0.1 instead of production's shared "no-trusted-ip".
forEachServerEngine(
  "client address with a trusted proxy",
  (get) => {
    it("with a trusted proxy the key is the rightmost untrusted address", async () => {
      expect(await keyFor(get(), "192.0.2.1, 203.0.113.9")).toMatch(
        /^203\.0\.113\.9\|/,
      );
    });

    it("a trusted hop on the right is skipped", async () => {
      expect(await keyFor(get(), "192.0.2.1, 203.0.113.9, 10.42.0.7")).toMatch(
        /^203\.0\.113\.9\|/,
      );
    });

    it("a lone address inside a trusted range gives no address", async () => {
      expect(await keyFor(get(), "10.42.0.7")).toMatch(/^127\.0\.0\.1\|/);
    });
  },
  {
    config: {
      clientIpHeader: "x-forwarded-for",
      clientIpTrustedProxies: ["10.42.0.0/16"],
    },
  },
);

forEachServerEngine(
  "client address without a trusted proxy",
  (get) => {
    it("without a trusted proxy a two-value header gives no address", async () => {
      expect(await keyFor(get(), "192.0.2.1, 203.0.113.9")).toMatch(
        /^127\.0\.0\.1\|/,
      );
    });

    it("a single value still works without a trusted proxy", async () => {
      expect(await keyFor(get(), "203.0.113.9")).toMatch(/^203\.0\.113\.9\|/);
    });
  },
  { config: { clientIpHeader: "x-forwarded-for" } },
);

// Better Auth drops an entry it cannot parse with only a warning, so every
// entry the config accepts must reach it without one.
forEachServerEngine(
  "trusted proxies the config accepts",
  (get) => {
    it("Better Auth takes every trusted proxy the config accepts", async () => {
      const kit = get();
      await kit.auth.$context;
      expect(kit.log.text()).not.toContain("trustedProxies");
    });
  },
  {
    config: { clientIpTrustedProxies: [...TRUSTED_PROXY_ENTRIES.accepted] },
  },
);

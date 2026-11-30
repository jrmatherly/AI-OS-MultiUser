import { readFileSync } from "node:fs";
import { test as base, expect, type Page } from "@playwright/test";
import type { SeedInfo, Who } from "./seed";

export { expect };

export type RecordedRequest = {
  method: string;
  url: string;
  body: string | null;
};

const env = (name: string) => {
  const v = process.env[name];
  if (v === undefined)
    throw new Error(`${name} is unset: run through playwright.config.ts`);
  return v;
};

let clientSeq = 0;

export const test = base.extend<{
  seedInfo: SeedInfo;
  signInAs: (page: Page, who: Who) => Promise<void>;
  restartServer: () => Promise<void>;
  requests: RecordedRequest[];
  cspViolations: string[];
}>({
  // A proxy sets the client address in a deployment. One per test keeps
  // Better Auth's sign-in limit (3 in 10 s per address) from spanning tests.
  // The worker index keeps a worker restarted after a failure off the last one's addresses.
  extraHTTPHeaders: async ({}, use, testInfo) => {
    clientSeq += 1;
    await use({
      "x-real-ip": `10.${testInfo.workerIndex % 250}.${Math.floor(clientSeq / 250)}.${(clientSeq % 250) + 1}`,
    });
  },

  seedInfo: async ({}, use) => {
    await use(JSON.parse(readFileSync(env("E2E_SEED"), "utf8")) as SeedInfo);
  },

  signInAs: async ({ seedInfo, baseURL }, use) => {
    await use(async (page, who) => {
      const { email, password } = seedInfo.users[who];
      const r = await page.request.post("/api/auth/sign-in/email", {
        data: { email, password },
        headers: { origin: baseURL ?? "" },
      });
      expect(r.status(), `sign-in as ${who}`).toBe(200);
      await page.goto("/");
    });
  },

  restartServer: async ({}, use) => {
    await use(async () => {
      const r = await fetch(`${env("E2E_CONTROL")}/restart`, {
        method: "POST",
      });
      if (r.status !== 204)
        throw new Error(`restart failed: ${await r.text()}`);
    });
  },

  requests: async ({ page }, use) => {
    const seen: RecordedRequest[] = [];
    page.on("request", (r) => {
      seen.push({ method: r.method(), url: r.url(), body: r.postData() });
    });
    await use(seen);
  },

  // Every test fails on a content security policy violation, so the built page is checked against the header.
  cspViolations: [
    async ({ page }, use) => {
      const seen: string[] = [];
      await page.exposeFunction("__aiosCsp", (v: string) => {
        seen.push(v);
      });
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (e) => {
          (window as unknown as { __aiosCsp(v: string): void }).__aiosCsp(
            `${e.violatedDirective} ${e.blockedURI}`,
          );
        });
      });
      await use(seen);
      expect(seen, "content security policy violations").toEqual([]);
    },
    { auto: true },
  ],
});

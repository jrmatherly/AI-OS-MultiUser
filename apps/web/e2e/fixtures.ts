import { readFileSync } from "node:fs";
import type { FakeTurn } from "@aios/server/testing";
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
let personalSeq = 0;

export const test = base.extend<{
  seedInfo: SeedInfo;
  signInAs: (page: Page, who: Who) => Promise<void>;
  /** A new member, signed in on `page`, on the project's server. Personal setup is one-way, so a test that sets it up needs its own user. */
  personalUser: { id: string; email: string; name: string };
  restartServer: () => Promise<void>;
  /** Replaces the assistant server's model turns and forgets the requests it saw. */
  script: (turns: FakeTurn[]) => Promise<void>;
  /** The tool names the assistant server's model was offered, one array per main request, oldest first. */
  offered: () => Promise<string[][]>;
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

  // The escrow and assistant servers have a database and seed of their own.
  seedInfo: async ({}, use, testInfo) => {
    const file =
      { escrow: "E2E_ESCROW_SEED", assistant: "E2E_ASSISTANT_SEED" }[
        testInfo.project.name
      ] ?? "E2E_SEED";
    await use(JSON.parse(readFileSync(env(file), "utf8")) as SeedInfo);
  },

  script: async ({}, use) => {
    await use(async (turns) => {
      const r = await fetch(`${env("E2E_ASSISTANT_MODEL")}/script`, {
        method: "POST",
        body: JSON.stringify(turns),
      });
      if (r.status !== 204) throw new Error(`script failed: ${r.status}`);
    });
  },

  offered: async ({}, use) => {
    await use(async () => {
      const r = await fetch(`${env("E2E_ASSISTANT_MODEL")}/requests`);
      if (r.status !== 200) throw new Error(`requests failed: ${r.status}`);
      return (await r.json()) as string[][];
    });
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

  personalUser: async ({ page, seedInfo, baseURL }, use, testInfo) => {
    const headers = { origin: baseURL ?? "" };
    const signedIn = await page.request.post("/api/auth/sign-in/email", {
      data: seedInfo.users.admin,
      headers,
    });
    expect(signedIn.status(), "sign-in as admin").toBe(200);
    personalSeq += 1;
    const email = `personal-${testInfo.workerIndex}-${personalSeq}@example.com`;
    const invite = await page.request.post("/api/admin/invites", {
      data: { email, role: "member" },
      headers,
    });
    expect(invite.status(), "invite").toBe(201);
    const { id } = (await invite.json()) as { id: string };
    // Accepting signs the new member in, in place of the admin.
    const accepted = await page.request.post(`/api/invite/${id}`, {
      // A name of its own: the Usage page tells people apart by name.
      data: {
        name: `Personal tester ${testInfo.workerIndex}-${personalSeq}`,
        password: "personal-secret-1",
      },
      headers,
    });
    expect(accepted.status(), "accept").toBe(200);
    const me = (await (await page.request.get("/api/me")).json()) as {
      user: { id: string; email: string; name: string };
    };
    expect(me.user.email).toBe(email);
    await use(me.user);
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

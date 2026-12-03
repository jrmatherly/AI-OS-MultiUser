import AxeBuilder from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { expect, type RecordedRequest, test } from "./fixtures";

const h1 = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

const memberRow = (page: Page, email: string) =>
  page
    .getByRole("list", { name: "Members", exact: true })
    .getByRole("listitem")
    .filter({ hasText: email });

const removedRow = (page: Page, email: string) =>
  page
    .getByRole("list", { name: "Removed members" })
    .getByRole("listitem")
    .filter({ hasText: email });

type Fresh = {
  page: Page;
  close(): Promise<void>;
  id: string;
  name: string;
  email: string;
  password: string;
};

let freshSeq = 0;

/**
 * A new member, invited by the administrator signed in on `admin` and signed in
 * on a page of its own. Accepting signs it in, so it costs no sign-in.
 */
async function freshMember(
  admin: Page,
  browser: Browser,
  use: { baseURL?: string; extraHTTPHeaders?: Record<string, string> },
  opts: {
    role?: "member" | "editor";
    teamId?: string;
    email?: string;
    name?: string;
  } = {},
): Promise<Fresh> {
  freshSeq += 1;
  const tag = `${freshSeq}-${Math.random().toString(36).slice(2, 8)}`;
  const email = opts.email ?? `admin-spec-${tag}@example.com`;
  const name = opts.name ?? `Fresh ${tag}`;
  const password = `fresh-secret-${tag}`;
  const origin = { origin: use.baseURL ?? "" };
  const invite = await admin.request.post("/api/admin/invites", {
    data: { email, role: opts.role ?? "member", teamId: opts.teamId },
    headers: origin,
  });
  expect(invite.status(), "invite").toBe(201);
  const { id } = (await invite.json()) as { id: string };
  const context = await browser.newContext(use);
  const page = await context.newPage();
  const accepted = await page.request.post(`/api/invite/${id}`, {
    data: { name, password },
    headers: origin,
  });
  expect(accepted.status(), "accept").toBe(200);
  const me = (await (await page.request.get("/api/me")).json()) as {
    user: { id: string };
  };
  return {
    page,
    close: () => context.close(),
    id: me.user.id,
    name,
    email,
    password,
  };
}

/** Neither secret may reach an address, web storage or the console. */
async function expectNowhere(
  page: Page,
  secret: string,
  requests: RecordedRequest[],
  consoleLines: string[],
) {
  expect(requests.filter((r) => r.url.includes(secret))).toEqual([]);
  const stored = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  expect(stored).not.toContain(secret);
  expect(consoleLines.filter((l) => l.includes(secret))).toEqual([]);
}

type AuditRow = {
  seq: number;
  at: string;
  type: string;
  actorId: string | null;
  subjectId: string | null;
  data: Record<string, unknown>;
};

/** `n` sign-in rows, numbered from 1. */
const filler = (n: number): AuditRow[] =>
  Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    at: new Date(0).toISOString(),
    type: "sign-in",
    actorId: null,
    subjectId: null,
    data: {},
  }));

/** Answers `/api/audit` from `rows`, paged as the server pages it. */
const serveAudit = (page: Page, rows: AuditRow[]) =>
  page.route(
    (url) => url.pathname === "/api/audit",
    (route) => {
      const q = new URL(route.request().url()).searchParams;
      const after = Number(q.get("after") ?? 0);
      const limit = Number(q.get("limit") ?? 50);
      return route.fulfill({
        json: { rows: rows.filter((r) => r.seq > after).slice(0, limit) },
      });
    },
  );

const ownerId = async (page: Page) =>
  (
    (await (await page.request.get("/api/admin/members")).json()) as {
      members: { id: string; role: string }[];
    }
  ).members.find((x) => x.role === "owner")?.id ?? "";

/** Sends this page's requests for `pattern` about `from` to `to` instead. */
const redirectUser = (page: Page, pattern: string, from: string, to: string) =>
  page.route(pattern, (route) =>
    route.continue({ url: route.request().url().replace(from, to) }),
  );

const consoleOf = (page: Page) => {
  const lines: string[] = [];
  page.on("console", (m) => lines.push(m.text()));
  return lines;
};

test("an administrator invites by link and the link is copyable", async ({
  page,
  context,
  signInAs,
  requests,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const consoleLines = consoleOf(page);
  await signInAs(page, "admin");
  await nav(page).getByRole("link", { name: "Members" }).click();
  await expect(h1(page, "Members")).toBeFocused();
  const email = "copy-me@example.com";
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Role").selectOption("member");
  await page.getByRole("button", { name: "Create invitation" }).click();

  await expect(h1(page, `Invitation for ${email}`)).toBeFocused();
  const link = page.locator("main code");
  await expect(link).toHaveText(/\/invite\/[\w-]+$/);
  const url = (await link.textContent()) ?? "";
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("status")).toHaveText("Copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  const id = url.split("/").pop() ?? "";
  await expectNowhere(page, id, requests, consoleLines);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(h1(page, "Members")).toBeFocused();
  await expect(page.getByText(id)).toHaveCount(0);
});

test.describe("on the server whose mail fails", () => {
  test.use({ baseURL: "http://localhost:8788" });

  test('[port 8788] when mail fails the page shows the link and "The invitation email could not be sent"', async ({
    page,
    signInAs,
  }) => {
    await signInAs(page, "admin");
    await page.goto("/members");
    await page.getByLabel("Email").fill("unmailed@example.com");
    await page.getByRole("button", { name: "Create invitation" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "The invitation email could not be sent",
    );
    await expect(page.locator("main code")).toHaveText(/\/invite\/[\w-]+$/);
  });
});

test("an administrator removes a member, and that member's open tab is signed out on its next action", async ({
  page,
  browser,
  signInAs,
  baseURL,
  extraHTTPHeaders,
}) => {
  await signInAs(page, "admin");
  const m = await freshMember(page, browser, { baseURL, extraHTTPHeaders });
  await m.page.goto("/org");
  await expect(h1(m.page, "Organization")).toBeVisible();

  await page.goto("/members");
  await memberRow(page, m.email)
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(h1(page, `Remove ${m.name}?`)).toBeFocused();
  await expect(page.getByText("signed out everywhere")).toBeVisible();
  await page.getByRole("button", { name: `Remove ${m.name}` }).click();
  await expect(h1(page, "Members")).toBeFocused();
  await expect(page.getByRole("status")).toHaveText(`Removed ${m.name}.`);
  await expect(memberRow(page, m.email)).toHaveCount(0);
  await expect(removedRow(page, m.email)).toBeVisible();

  await nav(m.page).getByRole("link", { name: "Personal" }).click();
  await expect(h1(m.page, "Sign in")).toBeVisible();
  await m.close();
});

test("an administrator resets a password, and the temporary password forces a change at sign-in", async ({
  page,
  browser,
  signInAs,
  baseURL,
  extraHTTPHeaders,
  requests,
}) => {
  const consoleLines = consoleOf(page);
  await signInAs(page, "admin");
  const m = await freshMember(page, browser, { baseURL, extraHTTPHeaders });
  await m.close();

  await page.goto("/members");
  await memberRow(page, m.email)
    .getByRole("button", { name: "Reset password" })
    .click();
  await expect(h1(page, `Reset ${m.name}'s password?`)).toBeFocused();
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(h1(page, `Temporary password for ${m.name}`)).toBeFocused();
  const temporary = (await page.locator("main code").textContent()) ?? "";
  expect(temporary).toMatch(/^[\w-]{20}$/);
  await expectNowhere(page, temporary, requests, consoleLines);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(temporary)).toHaveCount(0);

  const context = await browser.newContext({ baseURL, extraHTTPHeaders });
  const member = await context.newPage();
  await member.goto("/sign-in");
  await member.getByLabel("Email").fill(m.email);
  await member.getByLabel("Password", { exact: true }).fill(temporary);
  await member.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(h1(member, "Choose a new password")).toBeVisible();
  await context.close();
});

test("adding a member to a team shows in that team's activity to another member of it", async ({
  page,
  browser,
  signInAs,
  seedInfo,
  baseURL,
  extraHTTPHeaders,
}) => {
  await signInAs(page, "admin");
  const m = await freshMember(page, browser, { baseURL, extraHTTPHeaders });
  await m.close();

  await nav(page).getByRole("link", { name: "Teams" }).click();
  await expect(h1(page, "Teams")).toBeFocused();
  const newTeam = `Team ${m.name}`;
  await page.getByLabel("Team name").fill(newTeam);
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByRole("status")).toHaveText(`Created ${newTeam}.`);
  await expect(
    page.getByRole("heading", { level: 2, name: newTeam }),
  ).toBeVisible();

  const t1 = page.getByRole("region", { name: "t1", exact: true });
  await t1
    .getByLabel("Add a member to t1")
    .selectOption({ label: `${m.name} (${m.email})` });
  await t1.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("status")).toHaveText(`Added ${m.name} to t1.`);

  const context = await browser.newContext({ baseURL, extraHTTPHeaders });
  const carol = await context.newPage();
  await signInAs(carol, "carol");
  await carol.goto(`/teams/${seedInfo.teams.t1}`);
  const activity = carol.getByRole("list", { name: "Membership activity" });
  await expect(activity).toContainText(`admin added ${m.name}`);

  await page
    .getByRole("list", { name: "Members of t1" })
    .getByRole("listitem")
    .filter({ hasText: m.email })
    .getByRole("button", { name: "Remove from team" })
    .click();
  await expect(h1(page, `Remove ${m.name} from t1?`)).toBeFocused();
  await page.getByRole("button", { name: "Remove from team" }).click();
  await expect(page.getByRole("status")).toHaveText(
    `Removed ${m.name} from t1.`,
  );
  await carol.reload();
  await expect(activity).toContainText(`admin removed ${m.name}`);
  await context.close();
});

test("a member of another team does not see that activity", async ({
  page,
  signInAs,
  seedInfo,
}) => {
  const { t1 } = seedInfo.teams;
  await signInAs(page, "bob");
  await page.goto(`/teams/${t1}`);
  await expect(h1(page, "Not found")).toBeVisible();
  await expect(page.getByText("Membership activity")).toHaveCount(0);
  // The server's own answer: no row of t1's reaches bob.
  const r = await page.request.get("/api/audit?limit=200");
  const { rows } = (await r.json()) as {
    rows: { data: { teamId?: string } }[];
  };
  expect(rows.filter((row) => row.data.teamId === t1)).toEqual([]);
});

test("a member sees no administration pages", async ({ page, signInAs }) => {
  await signInAs(page, "bob");
  for (const name of ["Members", "Teams", "Audit log"]) {
    await expect(nav(page).getByRole("link", { name })).toHaveCount(0);
  }
  for (const path of ["/members", "/audit", "/teams"]) {
    await page.goto(path);
    await expect(h1(page, "Not found"), path).toBeVisible();
  }
});

test("the audit page reports the chain as intact", async ({
  page,
  signInAs,
  seedInfo,
}) => {
  await signInAs(page, "admin");
  await nav(page).getByRole("link", { name: "Audit log" }).click();
  await expect(h1(page, "Audit log")).toBeFocused();
  await expect(page.getByRole("status")).toContainText("Log verified");
  const entries = page.getByRole("list", { name: "Audit entries" });
  await expect(entries).toContainText("Created an invitation");
  // An invitation's id is the bearer part of its link.
  for (const link of [seedInfo.inviteLink, seedInfo.usedInviteLink]) {
    await expect(page.getByText(link.split("/").pop() ?? "")).toHaveCount(0);
  }
});

test("purging needs the typed confirmation and is refused for a current member", async ({
  page,
  browser,
  signInAs,
  seedInfo,
  baseURL,
  extraHTTPHeaders,
}) => {
  await signInAs(page, "admin");
  const m = await freshMember(page, browser, { baseURL, extraHTTPHeaders });
  await m.close();
  const removed = await page.request.delete(`/api/admin/members/${m.id}`, {
    headers: { origin: baseURL ?? "" },
  });
  expect(removed.status()).toBe(204);

  await page.goto("/members");
  // No current member is offered for a purge.
  await expect(
    page
      .getByRole("list", { name: "Members", exact: true })
      .getByRole("button", { name: "Delete personal notes" }),
  ).toHaveCount(0);
  await expect(removedRow(page, seedInfo.users.bob.email)).toHaveCount(0);

  await removedRow(page, m.email)
    .getByRole("button", { name: "Delete personal notes" })
    .click();
  await expect(h1(page, `Delete ${m.name}'s personal notes?`)).toBeFocused();
  await expect(page.getByRole("main")).toContainText(
    `This deletes ${m.name}'s personal notes for good. It cannot be undone.`,
  );
  const confirm = page.getByLabel(`Type ${m.email} to confirm`);
  const purge = page.getByRole("button", { name: "Delete for good" });
  await expect(purge).toBeDisabled();
  await confirm.fill("not the address");
  await expect(purge).toBeDisabled();
  await confirm.fill(m.email);
  await expect(purge).toBeEnabled();

  // The same request, aimed at a current member, gets the server's refusal.
  const bob = (
    (await (await page.request.get("/api/admin/members")).json()) as {
      members: { id: string; email: string }[];
    }
  ).members.find((x) => x.email === seedInfo.users.bob.email)?.id;
  expect(bob).toBeDefined();
  await page.route("**/api/admin/users/*/personal", (route) =>
    route.continue({
      url: route
        .request()
        .url()
        .replace(m.id, bob ?? ""),
    }),
  );
  await purge.click();
  await expect(page.getByRole("alert")).toHaveText(
    "This user is still a member. Remove them first.",
  );
  await expect(page.getByRole("alert")).toBeFocused();
  await page.unrouteAll();

  await purge.click();
  await expect(h1(page, "Members")).toBeFocused();
  await expect(page.getByRole("status")).toHaveText(
    `Deleted ${m.name}'s personal notes.`,
  );
});

test("joining t1 by invitation shows in t1's activity to carol and not to bob", async ({
  page,
  browser,
  signInAs,
  seedInfo,
  baseURL,
  extraHTTPHeaders,
}) => {
  await signInAs(page, "admin");
  const m = await freshMember(
    page,
    browser,
    { baseURL, extraHTTPHeaders },
    { teamId: seedInfo.teams.t1 },
  );
  await m.close();
  const context = await browser.newContext({ baseURL, extraHTTPHeaders });
  const carol = await context.newPage();
  await signInAs(carol, "carol");
  await carol.goto(`/teams/${seedInfo.teams.t1}`);
  await expect(
    carol.getByRole("list", { name: "Membership activity" }),
  ).toContainText(`${m.name} joined`);
  const bob = await context.newPage();
  await signInAs(bob, "bob");
  await bob.goto(`/teams/${seedInfo.teams.t2}`);
  const theirs = bob.getByRole("region", { name: "Membership activity" });
  await expect(theirs).toBeVisible();
  await expect(theirs).not.toContainText(m.name);
  await context.close();
});

test("after a refused invitation, removal or reset, focus is on the alert", async ({
  page,
  browser,
  signInAs,
  seedInfo,
  baseURL,
  extraHTTPHeaders,
}) => {
  await signInAs(page, "admin");
  const m = await freshMember(page, browser, { baseURL, extraHTTPHeaders });
  await m.close();
  const owner = await ownerId(page);
  expect(owner).not.toBe("");

  await page.goto("/members");
  await page.getByLabel("Email").fill(seedInfo.users.bob.email);
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.getByRole("alert")).toBeFocused();

  // The same requests, aimed at the owner, get the server's refusal.
  await redirectUser(page, "**/api/admin/members/*", m.id, owner);
  await memberRow(page, m.email)
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await page.getByRole("button", { name: `Remove ${m.name}` }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("alert")).toBeFocused();
  await page.unrouteAll();
  await page.getByRole("button", { name: "Cancel" }).click();

  await redirectUser(page, "**/api/admin/users/*/reset-password", m.id, owner);
  await memberRow(page, m.email)
    .getByRole("button", { name: "Reset password" })
    .click();
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("alert")).toBeFocused();
  await page.unrouteAll();
});

test('each "Show more" moves focus to the first new entry', async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "admin");
  await serveAudit(page, filler(410));
  await page.goto("/audit");
  const entries = page
    .getByRole("list", { name: "Audit entries" })
    .getByRole("listitem");
  const more = page.getByRole("button", { name: "Show more" });
  await expect(entries).toHaveCount(200);
  await more.click();
  await expect(entries).toHaveCount(400);
  await expect(entries.nth(200)).toBeFocused();
  await more.click();
  await expect(entries).toHaveCount(410);
  await expect(entries.nth(400)).toBeFocused();
  await expect(more).toHaveCount(0);
});

test('a log of exactly 200 entries offers no "Show more"', async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "admin");
  await serveAudit(page, filler(200));
  await page.goto("/audit");
  await expect(
    page.getByRole("list", { name: "Audit entries" }).getByRole("listitem"),
  ).toHaveCount(200);
  await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
});

test("a broken chain reads as broken at its entry", async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "admin");
  await page.route("**/api/audit/verify", (route) =>
    route.fulfill({ json: { ok: false, brokenAt: 23 } }),
  );
  await page.goto("/audit");
  await expect(page.getByRole("alert")).toHaveText("Log broken at entry 23.");
  await expect(page.getByText("Log verified")).toHaveCount(0);
});

test("team activity finds a change beyond the first 200 audit rows", async ({
  page,
  signInAs,
  seedInfo,
}) => {
  await signInAs(page, "carol");
  const { members } = (await (
    await page.request.get("/api/auth/organization/list-members")
  ).json()) as { members: { user: { id: string; name: string } }[] };
  const idOf = (name: string) =>
    members.find((x) => x.user.name === name)?.user.id ?? null;
  const rows = filler(250);
  rows[229] = {
    ...(rows[229] as AuditRow),
    type: "team.member-added",
    actorId: idOf("admin"),
    subjectId: idOf("carol"),
    data: { teamId: seedInfo.teams.t1 },
  };
  await serveAudit(page, rows);
  await page.goto(`/teams/${seedInfo.teams.t1}`);
  await expect(
    page.getByRole("list", { name: "Membership activity" }),
  ).toContainText("admin added carol");
});

test("an administration page the server answers 404 for shows Not found", async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "admin");
  await page.route("**/api/admin/members", (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "NOT_FOUND", message: "Not found" } },
    }),
  );
  await page.goto("/members");
  await expect(h1(page, "Not found")).toBeVisible();
});

test("a team name already in use is refused in words", async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "admin");
  await page.goto("/teams");
  await expect(h1(page, "Teams")).toBeVisible();
  await page.getByLabel("Team name").fill("t1");
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "A team named t1 already exists.",
  );
  await expect(page.getByRole("alert")).toBeFocused();
  await expect(
    page.getByRole("heading", { level: 2, name: "t1", exact: true }),
  ).toHaveCount(1);
});

test("a removed editor's Save says their access ended and keeps the typed text", async ({
  page,
  browser,
  signInAs,
  baseURL,
  extraHTTPHeaders,
}) => {
  await signInAs(page, "admin");
  const m = await freshMember(
    page,
    browser,
    { baseURL, extraHTTPHeaders },
    { role: "editor" },
  );
  await m.page.goto("/org");
  await m.page.getByRole("link", { name: "New note" }).click();
  await m.page.getByLabel("Path").fill(`unsaved/${m.id}.md`);
  await m.page.getByLabel("Title").fill("Unsaved");
  await m.page.getByLabel("Body").fill("Text worth keeping.");
  const removed = await page.request.delete(`/api/admin/members/${m.id}`, {
    headers: { origin: baseURL ?? "" },
  });
  expect(removed.status()).toBe(204);
  await m.page.getByRole("button", { name: "Save" }).click();
  await expect(m.page.getByRole("alert")).toHaveText(
    "You are signed out. Copy anything you typed before you leave this page, then sign in again.",
  );
  await expect(m.page.getByLabel("Body")).toHaveValue("Text worth keeping.");
  await m.close();
});

const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
} as const;

test.describe("at 390 pixels with long names", () => {
  test.use(PHONE);

  test("long names and emails cause no sideways scroll", async ({
    page,
    browser,
    signInAs,
    seedInfo,
    baseURL,
    extraHTTPHeaders,
  }) => {
    await signInAs(page, "admin");
    const tag = Math.random().toString(36).slice(2, 8);
    const m = await freshMember(
      page,
      browser,
      { baseURL, extraHTTPHeaders },
      {
        email: `firstname.lastname.department.${tag}@subsidiary-group.example.com`,
        name: `Unbroken${"x".repeat(80)}${tag}`,
        teamId: seedInfo.teams.t1,
      },
    );
    await m.close();
    for (const [path, name] of [
      ["/members", "Members"],
      ["/teams", "Teams"],
      ["/audit", "Audit log"],
    ] as const) {
      await page.goto(path);
      await expect(h1(page, name)).toBeVisible();
      await expect(page.getByRole("main")).toContainText(m.name);
      expect(await page.evaluate(() => innerWidth), path).toBe(390);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        path,
      ).toBe(390);
    }
  });
});

for (const [label, use] of [
  ["1366", { viewport: { width: 1366, height: 900 } }],
  ["390", PHONE],
] as const) {
  test.describe(`at ${label} pixels`, () => {
    test.use(use);

    test(`the administration pages have no accessibility violations at ${label}`, async ({
      page,
      browser,
      signInAs,
      seedInfo,
      baseURL,
      extraHTTPHeaders,
    }) => {
      const check = async (what: string) => {
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(violations, what).toEqual([]);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          `${what}: no sideways scroll`,
        ).toBe(true);
      };
      await signInAs(page, "admin");
      const m = await freshMember(page, browser, { baseURL, extraHTTPHeaders });
      await m.close();
      const gone = await freshMember(page, browser, {
        baseURL,
        extraHTTPHeaders,
      });
      await gone.close();
      await page.request.delete(`/api/admin/members/${gone.id}`, {
        headers: { origin: baseURL ?? "" },
      });

      await page.goto("/members");
      await expect(h1(page, "Members")).toBeVisible();
      // After a page with a viewport tag loads: a blank page reports 980.
      expect(await page.evaluate(() => innerWidth)).toBe(use.viewport.width);
      await check("members");
      await page.getByLabel("Email").fill(seedInfo.users.bob.email);
      await page.getByRole("button", { name: "Create invitation" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await check("invite refused");
      await page.getByLabel("Email").fill(`axe-${label}@example.com`);
      await page.getByRole("button", { name: "Create invitation" }).click();
      await expect(page.locator("main code")).toBeVisible();
      await check("invitation link");
      await page.getByRole("button", { name: "Done" }).click();
      await memberRow(page, m.email)
        .getByRole("button", { name: "Remove", exact: true })
        .click();
      await check("remove confirmation");
      await page.getByRole("button", { name: "Cancel" }).click();
      await memberRow(page, m.email)
        .getByRole("button", { name: "Reset password" })
        .click();
      await check("reset confirmation");
      await page.getByRole("button", { name: "Reset password" }).click();
      await expect(page.locator("main code")).toBeVisible();
      await check("temporary password");
      await page.getByRole("button", { name: "Done" }).click();
      await removedRow(page, gone.email)
        .getByRole("button", { name: "Delete personal notes" })
        .click();
      await check("purge confirmation");

      await page.goto("/teams");
      await expect(h1(page, "Teams")).toBeVisible();
      await check("teams");
      await page
        .getByRole("list", { name: "Members of t1" })
        .getByRole("listitem")
        .first()
        .getByRole("button", { name: "Remove from team" })
        .click();
      await check("team removal confirmation");

      await page.goto("/audit");
      await expect(page.getByRole("status")).toContainText("Log verified");
      await check("audit");

      const context = await browser.newContext({
        ...use,
        baseURL,
        extraHTTPHeaders,
      });
      const carol = await context.newPage();
      await signInAs(carol, "carol");
      await carol.goto(`/teams/${seedInfo.teams.t1}`);
      await expect(
        carol.getByRole("list", { name: "Membership activity" }),
      ).toBeVisible();
      const { violations } = await new AxeBuilder({ page: carol }).analyze();
      expect(violations, "team page").toEqual([]);
      await context.close();
    });
  });
}

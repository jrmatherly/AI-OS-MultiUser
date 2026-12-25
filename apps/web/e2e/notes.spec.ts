import { readFileSync } from "node:fs";
import type { APIRequestContext, Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { expect, test } from "./fixtures";

const HOSTILE_ZIP = new URL("./fixtures/import/hostile.zip", import.meta.url);

type Summary = { id: string; path: string; title: string };

async function list(request: APIRequestContext, query: string) {
  const r = await request.get(`/api/notes?${query}`);
  expect(r.status()).toBe(200);
  return ((await r.json()) as { notes: Summary[] }).notes;
}

const editLinks = (page: Page) => page.getByText("Edit", { exact: true });

test("an editor creates, edits and finds an org note", async ({
  page,
  signInAs,
  requests,
}) => {
  await signInAs(page, "alice");
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Organization" })
    .click();
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("guides/onboarding.md");
  await page.getByLabel("Title").fill("Onboarding guide");
  await page.getByLabel("Body").fill("First draft about the kettle.");
  await expect(
    page.getByRole("region", { name: "Preview" }).getByText("First draft"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(
    page.getByRole("heading", { level: 1, name: "Onboarding guide" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Body").fill("Second draft about the **teapot**.");
  await page.getByRole("button", { name: "Save" }).click();
  // The editor's heading is "Edit Onboarding guide" and its preview already shows the teapot, so only the exact heading says it saved.
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Onboarding guide",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator("strong", { hasText: "teapot" })).toBeVisible();

  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByLabel("Search notes").fill("teapot");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const hit = page.getByRole("list", { name: "Results" }).getByRole("listitem");
  await expect(hit).toHaveCount(1);
  await expect(hit.locator("mark")).toHaveText("teapot");
  await hit.getByRole("link", { name: "Onboarding guide" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Onboarding guide" }),
  ).toBeVisible();

  expect(requests.filter((r) => r.url.endsWith("/api/search"))).toHaveLength(1);
  // The search term is personal text once unlocked, so it is in no address either.
  for (const text of [
    "kettle",
    "draft",
    "Onboarding",
    "onboarding.md",
    "teapot",
  ]) {
    expect(
      requests.filter((r) => r.url.includes(text)).map((r) => r.url),
    ).toEqual([]);
  }
});

test("a save that finishes after the person left the editor leaves them where they went", async ({
  page,
  baseURL,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const made = await page.request.post("/api/notes", {
    data: {
      scope: "org",
      path: "guides/left-early.md",
      title: "Left early",
      body: "Before.",
    },
    headers: { origin: baseURL ?? "" },
  });
  expect(made.status()).toBe(201);
  const { id } = (await made.json()) as Summary;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/notes/${id}`, async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });

  await page.goto(`/notes/${id}/edit`);
  await page.getByLabel("Body").fill("After, about a samovar.");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByLabel("Search notes").fill("samovar");
  const saved = page.waitForResponse((r) => r.request().method() === "PUT");
  release();
  expect((await saved).status()).toBe(200);

  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "Results" }).getByRole("listitem"),
  ).toHaveCount(1);
  await expect(page).toHaveURL(/\/search$/);
});

test("a member sees no Edit button on an org note", async ({
  page,
  seedInfo,
  signInAs,
}) => {
  // The editor sees one, so a renamed control cannot pass the count below.
  await signInAs(page, "alice");
  await page.goto(`/notes/${seedInfo.orgNoteId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(editLinks(page)).toHaveCount(1);

  await signInAs(page, "carol");
  await page.goto(`/notes/${seedInfo.orgNoteId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(editLinks(page)).toHaveCount(0);
});

test('a member who opens an org note\'s editor by its address sees "Not found"', async ({
  page,
  seedInfo,
  signInAs,
}) => {
  await signInAs(page, "carol");
  await page.goto(`/notes/${seedInfo.orgNoteId}/edit`);
  await expect(
    page.getByRole("heading", { name: "Not found", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Body")).toHaveCount(0);
});

test("an import that stopped part way says how many files were saved", async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "alice");
  await page.route("**/api/import", (r) =>
    r.fulfill({
      status: 409,
      json: {
        error: {
          code: "IMPORT_CONFLICT",
          message:
            "Another save changed a note this import writes. Import again to save on top of it.",
        },
        committed: 3,
      },
    }),
  );
  await page.goto("/org/transfer");
  await page.getByLabel("Zip file").setInputFiles(HOSTILE_ZIP.pathname);
  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Another save changed a note this import writes. Import again to save on top of it. 3 files were saved before the import stopped. Importing again adds a new revision to each of them.",
  );
});

test("a second tab's save is refused and keeps the typed text", async ({
  page,
  context,
  seedInfo,
  signInAs,
  baseURL,
}) => {
  await signInAs(page, "alice");
  const r = await page.request.post("/api/notes", {
    headers: { origin: baseURL ?? "" },
    data: {
      scope: "team",
      teamId: seedInfo.teams.t1,
      path: "two-tabs.md",
      title: "Two tabs",
      body: "Original text.",
    },
  });
  expect(r.status()).toBe(201);
  const { id } = (await r.json()) as { id: string };

  const a = page;
  const b = await context.newPage();
  for (const p of [a, b]) {
    await p.goto(`/notes/${id}/edit`);
    await expect(p.getByLabel("Body")).toHaveValue("Original text.");
  }

  await a.getByLabel("Body").fill("text typed in A");
  await a.getByRole("button", { name: "Save" }).click();
  await expect(a.getByRole("heading", { level: 1 })).toHaveText("Two tabs");

  await b.getByLabel("Body").fill("text typed in B");
  await b.getByRole("button", { name: "Save" }).click();
  await expect(b.getByRole("alert")).toContainText(
    "This note changed while you were editing",
  );
  await expect(b.getByLabel("Body")).toHaveValue("text typed in B");

  await b.getByRole("button", { name: "View current" }).click();
  await expect(
    b.getByRole("region", { name: "Current version" }),
  ).toContainText("text typed in A");
  await b.getByRole("button", { name: "Overwrite" }).click();
  await expect(b.getByRole("heading", { level: 1 })).toHaveText("Two tabs");
  await expect(b.getByText("text typed in B")).toBeVisible();
  await b.close();
});

test('another team\'s note id shows "Not found"', async ({
  page,
  seedInfo,
  signInAs,
}) => {
  await signInAs(page, "bob");
  await page.goto(`/notes/${seedInfo.t1NoteId}`);
  await expect(
    page.getByRole("heading", { name: "Not found", exact: true }),
  ).toBeVisible();
});

test("uploading the hostile zip reports each rejection and creates no note outside the chosen scope", async ({
  page,
  seedInfo,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const t1 = `scope=team&teamId=${seedInfo.teams.t1}`;
  const orgBefore = await list(page.request, "scope=org");
  await page.goto(`/teams/${seedInfo.teams.t1}`);
  const notes = page.getByRole("list", { name: "Notes" }).getByRole("listitem");
  await expect(notes.first()).toBeVisible();
  const before = await notes.count();

  await page.getByRole("link", { name: "Import or export" }).click();
  await page.getByLabel("Zip file").setInputFiles(HOSTILE_ZIP.pathname);
  await page.getByRole("button", { name: "Import" }).click();
  const result = page.getByRole("region", { name: "Import result" });
  await expect(result).toContainText("1 accepted");
  await expect(result).toContainText("3 rejected");
  const rejected = result.getByRole("listitem");
  await expect(rejected).toHaveCount(3);
  for (const [path, words] of [
    ["../escape.md", "leaves the archive"],
    ["/absolute.md", "absolute"],
    ["link.md", "symbolic link"],
  ] as const) {
    await expect(rejected.filter({ hasText: path })).toContainText(words);
  }

  await page.goto(`/teams/${seedInfo.teams.t1}`);
  await expect(notes).toHaveCount(before + 1);
  await expect(
    page.getByRole("link", { name: "Imported from the hostile zip" }),
  ).toBeVisible();
  const paths = (await list(page.request, t1)).map((n) => n.path);
  expect(paths.filter((p) => /escape|absolute|link/.test(p))).toEqual([]);
  expect(await list(page.request, "scope=org")).toEqual(orgBefore);
});

test("an exported zip downloads and holds the scope's notes", async ({
  page,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const notes = await list(page.request, "scope=org");
  expect(notes.length).toBeGreaterThan(0);
  await page.goto("/org/transfer");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const file = await (await download).path();
  const entries = unzipSync(readFileSync(file));
  expect(Object.keys(entries).sort()).toEqual(notes.map((n) => n.path).sort());
  expect(new TextDecoder().decode(entries["seeded/org.md"])).toContain(
    "Seeded text for seeded/org.md.",
  );
});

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

/** The Shell's word on a save that failed after the person left the editor. */
const UNSAVED = "Your note may not be saved. Your text is still here.";
const unsaved = (page: Page) =>
  page.getByRole("alert").filter({ hasText: UNSAVED });
const backToText = (page: Page) =>
  page.getByRole("link", { name: "Go back to your text" });

/** Makes an org note, presses Save on `typed`, and leaves for Search while the save is held. Returns what lets it go. */
async function leaveWhileSaving(
  page: Page,
  baseURL: string | undefined,
  name: string,
  typed: string,
) {
  const headers = { origin: baseURL ?? "" };
  const made = await page.request.post("/api/notes", {
    data: {
      scope: "org",
      path: `guides/${name}.md`,
      title: name,
      body: "Before.",
    },
    headers,
  });
  expect(made.status()).toBe(201);
  const note = (await made.json()) as Summary;
  let release = (_how: "send" | "fail") => {};
  const held = new Promise<"send" | "fail">((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/notes/${note.id}`, async (route) => {
    if (route.request().method() === "PUT" && (await held) === "fail")
      return route.fulfill({
        status: 500,
        json: { error: { code: "INTERNAL", message: "It broke." } },
      });
    await route.continue();
  });
  await page.goto(`/notes/${note.id}/edit`);
  await page.getByLabel("Body").fill(typed);
  await page.getByRole("button", { name: "Save" }).click();
  // Typed while it saves: the save does not carry it.
  await page.getByLabel("Body").press("ControlOrMeta+End");
  await page.getByLabel("Body").pressSequentially(" And after.");
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByLabel("Search notes")).toBeVisible();
  return {
    note,
    headers,
    release,
    letSave: () => page.unroute(`**/api/notes/${note.id}`),
  };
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
  await expect(unsaved(page)).toHaveCount(0);
});

test("a save that fails after the person left the editor says so and gives the text back", async ({
  page,
  baseURL,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const { note, release, letSave } = await leaveWhileSaving(
    page,
    baseURL,
    "failed-late",
    "Typed before a failure.",
  );
  release("fail");
  await expect(unsaved(page)).toBeVisible();
  await expect(page).toHaveURL(/\/search$/);
  await letSave();

  await backToText(page).click();
  await expect(page).toHaveURL(new RegExp(`/notes/${note.id}/edit$`));
  const text = "Typed before a failure. And after.";
  await expect(page.getByLabel("Body")).toHaveValue(text);
  await expect(page.getByRole("alert")).toHaveText("It broke.");
  // Leaving again without saving keeps it.
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await backToText(page).click();
  await expect(page.getByLabel("Body")).toHaveValue(text);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
  await expect(page.getByText(text)).toBeVisible();
  await expect(unsaved(page)).toHaveCount(0);
});

test("a save that loses to another one after the person left the editor gives the text back with the newer version", async ({
  page,
  baseURL,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const { note, headers, release } = await leaveWhileSaving(
    page,
    baseURL,
    "stale-late",
    "Typed before losing.",
  );
  const other = await page.request.put(`/api/notes/${note.id}`, {
    data: {
      baseRevision: 1,
      path: note.path,
      title: note.title,
      body: "Another person's text.",
    },
    headers,
  });
  expect(other.status()).toBe(200);
  release("send");
  await expect(unsaved(page)).toBeVisible();
  await expect(page).toHaveURL(/\/search$/);

  await backToText(page).click();
  await expect(page.getByLabel("Body")).toHaveValue(
    "Typed before losing. And after.",
  );
  await page.getByRole("button", { name: "View current" }).click();
  await expect(
    page.getByRole("region", { name: "Current version" }),
  ).toContainText("Another person's text.");
  await page.getByRole("button", { name: "Overwrite" }).click();
  await expect(page).toHaveURL(new RegExp(`/notes/${note.id}$`));
  await expect(page.getByText("Typed before losing.")).toBeVisible();
});

test("text a late save lost waits for its own author to sign in again, and nobody else sees it", async ({
  page,
  baseURL,
  seedInfo,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const { release } = await leaveWhileSaving(
    page,
    baseURL,
    "signed-out-late",
    "Typed before signing out.",
  );
  release("fail");
  await expect(unsaved(page)).toBeVisible();
  // The page is never reloaded: a reload would drop the text whatever the code did.
  const signIn = async (who: "alice" | "bob") => {
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByLabel("Email").fill(seedInfo.users[who].email);
    await page
      .getByLabel("Password", { exact: true })
      .fill(seedInfo.users[who].password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Welcome",
    );
  };
  await signIn("alice");
  await expect(unsaved(page)).toBeVisible();
  await signIn("bob");
  await expect(unsaved(page)).toHaveCount(0);
  await signIn("alice");
  await expect(unsaved(page)).toHaveCount(0);
});

test("text a late save lost is gone once discarded", async ({
  page,
  baseURL,
  signInAs,
}) => {
  await signInAs(page, "alice");
  const { release } = await leaveWhileSaving(
    page,
    baseURL,
    "discarded-late",
    "Typed and not wanted.",
  );
  release("fail");
  await expect(unsaved(page)).toBeVisible();
  await page.getByRole("button", { name: "Discard your text" }).click();
  await expect(unsaved(page)).toHaveCount(0);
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

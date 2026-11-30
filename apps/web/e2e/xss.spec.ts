import { readdirSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const DIR = new URL("./fixtures/xss/", import.meta.url);

/** The first line is the title and the rest the body, which holds one `probe…` word. */
const fixtures = readdirSync(DIR).map((file) => {
  const [title = "", ...rest] = readFileSync(new URL(file, DIR), "utf8").split(
    "\n",
  );
  const body = rest.join("\n");
  const word = /probe\w+/.exec(body)?.[0];
  if (word === undefined) throw new Error(`${file} has no probe word`);
  return { file, title, body, word };
});

for (const fixture of fixtures) {
  test(`stored ${fixture.file} runs nothing and loads nothing off-origin`, async ({
    page,
    seedInfo,
    signInAs,
    baseURL,
  }) => {
    const offOrigin: string[] = [];
    page.on("request", (r) => {
      if (!r.url().startsWith(baseURL ?? "")) offOrigin.push(r.url());
    });

    await signInAs(page, "alice");
    const saved = await page.request.post("/api/notes", {
      headers: { origin: baseURL ?? "" },
      data: {
        scope: "team",
        teamId: seedInfo.teams.t1,
        path: `xss/${fixture.file}`,
        title: fixture.title,
        body: fixture.body,
      },
    });
    expect(saved.status()).toBe(201);
    const { id } = (await saved.json()) as { id: string };

    await signInAs(page, "carol");
    await openNoteAsCarol(page, id, fixture.title);
    await searchAsCarol(page, fixture.word);

    expect(
      await page.evaluate(() => (window as { __x?: unknown }).__x),
    ).toBeUndefined();
    expect(offOrigin).toEqual([]);
  });
}

/**
 * Markup that could run or send something later: a click, a submit, a parser
 * that is not the browser's. innerHTML never runs a script and the policy
 * blocks inline code, so `__x` alone cannot catch these.
 */
async function expectNoActiveContent(page: Page) {
  const found = await page.evaluate(() =>
    [...document.querySelectorAll("*")]
      .filter(
        (e) =>
          e.matches(
            'script:not([src^="/"]), iframe, object, embed, base, form[action], meta[http-equiv]',
          ) ||
          [...e.attributes].some(
            (a) =>
              /^on/i.test(a.name) || /^\s*(javascript|data):/i.test(a.value),
          ),
      )
      .map((e) => e.outerHTML.slice(0, 80)),
  );
  expect(found).toEqual([]);
}

// The view, then the editor's preview: both render the stored body.
async function openNoteAsCarol(page: Page, id: string, title: string) {
  await page.goto(`/notes/${id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: title, exact: true }),
  ).toBeVisible();
  await expectNoActiveContent(page);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("region", { name: "Preview" })).toBeVisible();
  await expectNoActiveContent(page);
}

async function searchAsCarol(page: Page, word: string) {
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByLabel("Search notes").fill(word);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "Results" }).getByRole("listitem"),
  ).toHaveCount(1);
  await expectNoActiveContent(page);
}

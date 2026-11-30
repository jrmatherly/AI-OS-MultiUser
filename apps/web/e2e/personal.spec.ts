import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { PRIVACY_SENTENCE } from "../src/copy";
import { openRecoveryCode } from "../src/crypto/keys";
import { expect, type RecordedRequest, test } from "./fixtures";

const PASSPHRASE = "violet harbour lantern 42";
const NEW_PASSPHRASE = "quiet orchard compass 17";
const NO_WAY_BACK =
  "Without your passphrase or a recovery code, these notes cannot be recovered. Nothing has been deleted.";

const h1 = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

/** Sets up the personal space and returns the 8 codes as shown. */
async function setUp(page: Page): Promise<string[]> {
  await page.goto("/personal");
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  const shown = page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(shown).toHaveCount(8);
  const codes = await shown.allTextContents();
  await page.getByLabel("Type one of the codes").fill(codes[2] as string);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  return codes;
}

async function lock(page: Page) {
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
}

async function unlock(page: Page, passphrase = PASSPHRASE) {
  await page.getByLabel("Passphrase", { exact: true }).fill(passphrase);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Lock", exact: true }),
  ).toBeVisible();
}

const to = (path: string) => (r: RecordedRequest) =>
  new URL(r.url).pathname === path;

test("set up, see the codes once, confirm one, write a note, lock, unlock, read it", async ({
  page,
  personalUser: _,
  requests,
}) => {
  // Argon2id runs as WebAssembly under the real policy: no violation (the fixture) and no error.
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto("/personal");
  await expect(h1(page, "Set up your personal space")).toBeVisible();
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();

  const shown = page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(shown).toHaveCount(8);
  const codes = await shown.allTextContents();
  expect(new Set(codes).size).toBe(8);
  for (const c of codes) {
    expect(c).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/);
  }
  await page.getByLabel("Type one of the codes").fill("not one of them");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "That is not one of the codes above.",
  );
  // Typed loosely: lower case, no hyphens.
  await page
    .getByLabel("Type one of the codes")
    .fill((codes[5] as string).toLowerCase().replaceAll("-", ""));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  await expect(page.getByText(codes[0] as string)).toHaveCount(0);
  await page.reload();
  await expect(h1(page, "Personal")).toBeVisible();
  await expect(page.getByText(codes[0] as string)).toHaveCount(0);
  expect(errors).toEqual([]);

  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("diary/first.md");
  await page.getByLabel("Title").fill("First entry");
  await page.getByLabel("Body").fill("A private heron sighting.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "First entry")).toBeVisible();

  await lock(page);
  await expect(page.getByText("A private heron sighting.")).toHaveCount(0);
  await unlock(page);
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await page.getByRole("link", { name: "First entry" }).click();
  await expect(page.getByText("A private heron sighting.")).toBeVisible();

  for (const text of ["heron", "First", "first.md", "diary"]) {
    expect(
      requests.filter((r) => r.url.includes(text)).map((r) => r.url),
    ).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test("the full privacy sentence is on the setup page and the unlock page", async ({
  page,
  personalUser: _,
}) => {
  await page.goto("/personal");
  await expect(h1(page, "Set up your personal space")).toBeVisible();
  await expect(page.getByText(PRIVACY_SENTENCE)).toBeVisible();
  await setUp(page);
  await lock(page);
  await expect(page.getByText(PRIVACY_SENTENCE)).toBeVisible();
});

test("the passphrase and recovery codes never leave the browser", async ({
  page,
  personalUser: _,
  requests,
}) => {
  const codes = await setUp(page);
  await lock(page);
  await unlock(page);
  expect(requests.length).toBeGreaterThan(5);
  const secrets = [
    PASSPHRASE,
    ...codes.flatMap((c) => [c, c.replaceAll("-", "")]),
  ];
  for (const s of secrets) {
    const forms = [s, encodeURIComponent(s), s.toLowerCase()];
    expect(
      requests
        .filter((r) =>
          forms.some((f) => r.url.includes(f) || r.body?.includes(f)),
        )
        .map((r) => r.url),
    ).toEqual([]);
  }
});

test("after unlock, no web storage and no cookie holds the key", async ({
  page,
  personalUser: _,
  requests,
}) => {
  await setUp(page);
  await lock(page);
  await unlock(page);
  const keys = requests
    .filter(to("/api/personal/unlock"))
    .map((r) => (JSON.parse(r.body ?? "{}") as { dek: string }).dek);
  // Setup unlocks too, with the same key.
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  const key = keys[1] as string;
  expect(Buffer.from(key, "base64")).toHaveLength(32);
  const forms = [
    key,
    Buffer.from(key, "base64").toString("hex"),
    Buffer.from(key, "base64").toString("base64url"),
    PASSPHRASE,
  ];
  const storage = await page.evaluate(() =>
    JSON.stringify([
      { ...localStorage },
      { ...sessionStorage },
      document.cookie,
    ]),
  );
  const cookies = JSON.stringify(await page.context().cookies());
  for (const f of forms) {
    expect(storage).not.toContain(f);
    expect(cookies).not.toContain(f);
    expect(page.url()).not.toContain(f);
  }
});

test("a server that returns weak KDF parameters is refused by the client", async ({
  page,
  personalUser: _,
  requests,
}) => {
  await setUp(page);
  await lock(page);
  for (const [field, value] of [
    ["memoryKiB", 1024],
    // 2^32 + 1: hash-wasm would read it as 1.
    ["iterations", 4_294_967_297],
  ] as const) {
    await page.reload();
    await page.route("**/api/personal/key-material", async (route) => {
      const response = await route.fetch();
      const m = (await response.json()) as {
        kdfParams: Record<string, number>;
      };
      m.kdfParams[field] = value;
      await route.fulfill({ response, json: m });
    });
    const before = requests.filter(to("/api/personal/unlock")).length;
    await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText(
      "This server sent unsafe settings",
    );
    expect(requests.filter(to("/api/personal/unlock"))).toHaveLength(before);
    await page.unroute("**/api/personal/key-material");
  }
});

test("a restart while editing asks for the passphrase and then saves the typed text", async ({
  page,
  personalUser: _,
  restartServer,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("restart.md");
  await page.getByLabel("Title").fill("Restart");
  await page.getByLabel("Body").fill("typed before the restart");
  await restartServer();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "Your text is still here",
  );
  await expect(page.getByLabel("Body")).toHaveValue("typed before the restart");
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock and save" }).click();
  await expect(h1(page, "Restart")).toBeVisible();
  await expect(page.getByText("typed before the restart")).toBeVisible();

  const listed = (await (
    await page.request.get("/api/notes?scope=personal")
  ).json()) as { notes: { path: string }[] };
  expect(listed.notes.map((n) => n.path)).toEqual(["restart.md"]);
});

test("a recovery code unlocks, then forces a new passphrase", async ({
  page,
  personalUser: _,
  requests,
}) => {
  const codes = await setUp(page);
  await lock(page);
  await page
    .getByLabel("Passphrase", { exact: true })
    .fill("not my passphrase at all");
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  // The fifth code: the page tries the slots in turn, and a wrong slot burns nothing.
  await page.getByLabel("Recovery code").fill(codes[4] as string);
  await page
    .getByRole("button", { name: "Unlock with a recovery code" })
    .click();
  await expect(h1(page, "Choose a new passphrase")).toBeVisible();
  // The wrong passphrase's message does not follow onto the new form.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(h1(page, "Personal")).toHaveCount(0);
  const status = async () =>
    (await (await page.request.get("/api/personal/status")).json()) as {
      unlocked: boolean;
      recoveryCodesLeft: number;
    };
  expect(await status()).toMatchObject({
    unlocked: true,
    recoveryCodesLeft: 7,
  });
  expect(
    requests
      .filter((r) => /\/api\/personal\/recovery\/\d$/.test(r.url))
      .map((r) => r.url.slice(-1)),
  ).toEqual(["0", "1", "2", "3", "4"]);

  await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await page.getByRole("button", { name: "Save passphrase" }).click();
  await expect(h1(page, "Personal")).toBeVisible();

  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("with no codes left and a wrong passphrase the page says nothing was deleted", async ({
  page,
  personalUser,
  baseURL,
}) => {
  const codes = await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("kept.md");
  await page.getByLabel("Title").fill("Kept");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Kept")).toBeVisible();
  // Code i is in slot i, in the order shown.
  for (const [i, code] of codes.entries()) {
    const { proof } = await openRecoveryCode(code, personalUser.id);
    const r = await page.request.post(`/api/personal/recovery/${i}`, {
      data: { proof: Buffer.from(proof).toString("base64") },
      headers: { origin: baseURL ?? "" },
    });
    expect(r.status()).toBe(200);
  }
  await lock(page);
  await expect(page.getByLabel("Recovery code")).toHaveCount(0);
  await page
    .getByLabel("Passphrase", { exact: true })
    .fill("not my passphrase at all");
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(NO_WAY_BACK);
  await unlock(page);
  await expect(h1(page, "Kept")).toBeVisible();
});

test("exporting personal notes asks for the passphrase again and downloads a zip", async ({
  page,
  personalUser: _,
  requests,
  baseURL,
}) => {
  await setUp(page);
  const created = await page.request.post("/api/notes", {
    data: {
      scope: "personal",
      path: "export/me.md",
      title: "Export me",
      body: "an exported otter",
    },
    headers: { origin: baseURL ?? "" },
  });
  expect(created.status()).toBe(201);
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Export your personal notes" }).click();
  await expect(page.getByText(PRIVACY_SENTENCE)).toBeVisible();

  await page
    .getByLabel("Passphrase", { exact: true })
    .fill("not my passphrase at all");
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "That passphrase does not open your personal space",
  );
  expect(requests.filter(to("/api/export"))).toEqual([]);

  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const entries = unzipSync(readFileSync(await (await download).path()));
  expect(Object.keys(entries)).toEqual(["export/me.md"]);
  expect(new TextDecoder().decode(entries["export/me.md"])).toContain(
    "an exported otter",
  );
  const sent = requests.filter(to("/api/export"));
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({
    scope: "personal",
    dek: expect.any(String),
  });
});

test("settings change the passphrase, make new codes and replace the key, and the notes still open", async ({
  page,
  personalUser: _,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("rotated.md");
  await page.getByLabel("Title").fill("Rotated");
  await page.getByLabel("Body").fill("still readable after rotation");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Rotated")).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();

  const change = page.getByRole("region", { name: "Change your passphrase" });
  await change.getByLabel("Current passphrase").fill(PASSPHRASE);
  await change.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await change.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await change.getByRole("button", { name: "Change passphrase" }).click();
  await expect(change.getByRole("status")).toHaveText(
    "Your passphrase is changed.",
  );

  const codes = page.getByRole("region", { name: "Make new recovery codes" });
  await codes.getByLabel("Passphrase", { exact: true }).fill(NEW_PASSPHRASE);
  await codes.getByRole("button", { name: "Make new codes" }).click();
  const fresh = codes
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(fresh).toHaveCount(8);
  await codes
    .getByLabel("Type one of the codes")
    .fill((await fresh.first().textContent()) as string);
  await codes.getByRole("button", { name: "Continue" }).click();
  await expect(codes.getByRole("status")).toHaveText(
    "Your new codes are saved.",
  );

  const rotate = page.getByRole("region", { name: "Replace your key" });
  await rotate.getByLabel("Passphrase", { exact: true }).fill(NEW_PASSPHRASE);
  await rotate.getByRole("button", { name: "Replace key" }).click();
  const rotated = rotate
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(rotated).toHaveCount(8);
  await rotate
    .getByLabel("Type one of the codes")
    .fill((await rotated.last().textContent()) as string);
  await rotate.getByRole("button", { name: "Continue" }).click();
  await expect(rotate.getByRole("status")).toHaveText(
    "Your key is replaced and your new codes are saved.",
  );

  await lock(page);
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("does not open");
  await unlock(page, NEW_PASSPHRASE);
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await page.getByRole("link", { name: "Rotated" }).click();
  await expect(page.getByText("still readable after rotation")).toBeVisible();
});

test("over plain HTTP on a non-local address the page explains that a secure connection is needed", async ({
  page,
  personalUser: _,
}) => {
  const insecure = {
    status: 400,
    json: {
      error: {
        code: "INSECURE_ORIGIN",
        message: "The personal space is served over HTTPS only",
      },
    },
  };
  await setUp(page);
  await lock(page);
  await page.route("**/api/personal/unlock", (r) => r.fulfill(insecure));
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("secure connection");
  // Such a server refuses the first call, the status, the same way.
  await page.route("**/api/personal/status", (r) => r.fulfill(insecure));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("secure connection");
});

test("the personal pages have no accessibility violations", async ({
  page,
  personalUser: _,
}) => {
  const check = async (what: string) => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations, what).toEqual([]);
  };
  await page.goto("/personal");
  await expect(h1(page, "Set up your personal space")).toBeVisible();
  await check("setup");
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(
    page.getByRole("list", { name: "Recovery codes" }),
  ).toBeVisible();
  await check("codes");
  const first = await page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem")
    .first()
    .textContent();
  await page.getByLabel("Type one of the codes").fill(first as string);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  await check("notes");
  await page.getByRole("link", { name: "New note" }).click();
  await expect(h1(page, "New note")).toBeVisible();
  await check("new note");
  await page.goto("/personal/settings");
  await expect(h1(page, "Personal settings")).toBeVisible();
  await check("settings");
  await page.goto("/personal/transfer");
  await expect(h1(page, "Import and export")).toBeVisible();
  await check("transfer");
  await lock(page);
  await check("unlock");
  await page
    .getByLabel("Passphrase", { exact: true })
    .fill("not my passphrase at all");
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await check("unlock, wrong passphrase");
});

import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import type { Page, Route } from "@playwright/test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { PRIVACY_SENTENCE } from "../src/copy";
import { KDF_DEFAULT } from "../src/crypto/kdf";
import { openRecoveryCode } from "../src/crypto/keys";
import { expect, type RecordedRequest, test } from "./fixtures";

const PASSPHRASE = "violet harbour lantern 42";
const NEW_PASSPHRASE = "quiet orchard compass 17";
const NO_WAY_BACK =
  "Without your passphrase or a recovery code, these notes cannot be recovered. Nothing has been deleted.";
const UNSEEN_CODES = "The recovery codes on file may not be ones you have.";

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

const isTake = (r: RecordedRequest) =>
  /\/api\/personal\/recovery\/\d$/.test(r.url);

async function status(page: Page) {
  return (await (await page.request.get("/api/personal/status")).json()) as {
    unlocked: boolean;
    recoveryCodesLeft: number;
  };
}

/** The recovery form on the unlock page: the code and the new passphrase together. */
async function recover(page: Page, code: string) {
  const form = page.getByRole("region", { name: "Forgot your passphrase?" });
  await form.getByLabel("Recovery code").fill(code);
  await form.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await form.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await form
    .getByRole("button", { name: "Unlock with a recovery code" })
    .click();
}

/** A request that reaches the server, whose answer the page never gets. */
const dropAnswer = async (route: Route) => {
  await route.fetch();
  await route.abort();
};

/** The server's answer once a user has read the key material 10 times in 10 minutes. */
const LIMITED = {
  status: 429,
  json: {
    error: {
      code: "RATE_LIMITED",
      message: "Too many requests for the key material. Try again later.",
    },
  },
};

/** Fails the first request to `path` before it reaches the server, and lets the rest through. */
async function failOnce(page: Page, path: string) {
  let failed = false;
  await page.route(`**${path}`, (r) => {
    if (failed) return r.continue();
    failed = true;
    return r.abort();
  });
}

test("set up, see the codes once, confirm one, write a note, lock, unlock, read it", async ({
  page,
  personalUser: _,
  requests,
}) => {
  // Argon2id runs as WebAssembly under the real policy: no violation (the fixture) and no error.
  const errors: string[] = [];
  page.on("console", (m) => {
    // With the assistant off, the navigation's gate reads a 404 here by design, and Chromium logs it.
    const gate =
      m.location().url.endsWith("/api/assistant") &&
      m.text().includes("status of 404");
    if (m.type() === "error" && !gate) errors.push(m.text());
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
  personalUser,
  requests,
}) => {
  const webStorage = () =>
    page.evaluate(() =>
      JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        document.cookie,
      ]),
    );
  await page.goto("/personal");
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  const shown = page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(shown).toHaveCount(8);
  const codes = await shown.allTextContents();
  // While the codes are on screen, the only entry is the flag that they are unseen.
  const whileShown = await webStorage();
  expect(
    Object.entries(await page.evaluate(() => ({ ...localStorage }))),
  ).toEqual([[expect.stringContaining(personalUser.id), "1"]]);
  await page.getByLabel("Type one of the codes").fill(codes[0] as string);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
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
    ...codes.flatMap((c) => [c, c.replaceAll("-", ""), c.toLowerCase()]),
  ];
  const storage = await webStorage();
  const cookies = JSON.stringify(await page.context().cookies());
  for (const f of forms) {
    expect(whileShown).not.toContain(f);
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
  // Settings that are missing, null or not an object at all.
  for (const kdfParams of [undefined, null, "65536"]) {
    await page.reload();
    await page.route("**/api/personal/key-material", async (route) => {
      const response = await route.fetch();
      const m = (await response.json()) as Record<string, unknown>;
      await route.fulfill({ response, json: { ...m, kdfParams } });
    });
    const before = requests.filter(to("/api/personal/unlock")).length;
    await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(page.getByRole("alert"), String(kdfParams)).toContainText(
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

test("an existing note saved after a restart asks for the passphrase and keeps the typed text", async ({
  page,
  personalUser: _,
  restartServer,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("existing.md");
  await page.getByLabel("Title").fill("Existing");
  await page.getByLabel("Body").fill("the first text");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Existing")).toBeVisible();
  await page.getByRole("link", { name: "Edit" }).click();
  await page.getByLabel("Body").fill("typed after the lock");
  await restartServer();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page.getByRole("alert")).toContainText(
    "Your text is still here",
  );
  await expect(page.getByLabel("Body")).toHaveValue("typed after the lock");
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock and save" }).click();
  await expect(h1(page, "Existing")).toBeVisible();
  await expect(page.getByText("typed after the lock")).toBeVisible();
});

test("a note opened from the list after a restart asks for the passphrase, then shows the note", async ({
  page,
  personalUser: _,
  restartServer,
  baseURL,
}) => {
  await setUp(page);
  const created = await page.request.post("/api/notes", {
    data: {
      scope: "personal",
      path: "opened.md",
      title: "Opened",
      body: "a note behind the lock",
    },
    headers: { origin: baseURL ?? "" },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await expect(page.getByRole("link", { name: "Opened" })).toBeVisible();
  await restartServer();
  await page.getByRole("link", { name: "Opened" }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  await unlock(page);
  await expect(h1(page, "Opened")).toBeVisible();
  await expect(page.getByText("a note behind the lock")).toBeVisible();
});

test("a recovery code and a new passphrase unlock together, the passphrase saved first", async ({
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

  // A weak new passphrase is refused before the code is sent.
  const form = page.getByRole("region", { name: "Forgot your passphrase?" });
  await form.getByLabel("Recovery code").fill(codes[4] as string);
  await form.getByLabel("New passphrase").fill("short one");
  await form.getByLabel("Type it again").fill("short one");
  await form
    .getByRole("button", { name: "Unlock with a recovery code" })
    .click();
  await expect(form.getByRole("alert")).toHaveText(
    "Use at least 14 characters.",
  );
  expect(requests.filter(isTake)).toEqual([]);

  // The fifth code: the page tries the slots in turn, and a wrong slot burns nothing.
  await recover(page, codes[4] as string);
  await expect(h1(page, "Personal")).toBeVisible();
  expect(requests.filter(isTake).map((r) => r.url.slice(-1))).toEqual([
    "0",
    "1",
    "2",
    "3",
    "4",
  ]);
  // No unlock, so no notes, before the new passphrase is stored.
  const order = requests
    .map((r) => new URL(r.url).pathname)
    .filter((p) =>
      ["/api/personal/passphrase", "/api/personal/unlock"].includes(p),
    );
  expect(order.slice(-2)).toEqual([
    "/api/personal/passphrase",
    "/api/personal/unlock",
  ]);
  expect(await status(page)).toMatchObject({
    unlocked: true,
    recoveryCodesLeft: 7,
  });

  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("a reload after a recovery code is taken leaves the new passphrase working", async ({
  page,
  personalUser: _,
}) => {
  const codes = await setUp(page);
  await lock(page);
  await page.route("**/api/personal/unlock", (r) => r.abort());
  await recover(page, codes[0] as string);
  await expect(page.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await page.unroute("**/api/personal/unlock");
  await page.reload();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  expect(await status(page)).toMatchObject({
    unlocked: false,
    recoveryCodesLeft: 7,
  });
  await unlock(page, NEW_PASSPHRASE);
  await expect(h1(page, "Personal")).toBeVisible();
});

test("an unlock that fails after a recovery code is taken is retried without another take", async ({
  page,
  personalUser: _,
  requests,
}) => {
  const codes = await setUp(page);
  await lock(page);
  let failed = false;
  await page.route("**/api/personal/unlock", (r) => {
    if (failed) return r.continue();
    failed = true;
    return r.abort();
  });
  await recover(page, codes[1] as string);
  await expect(page.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await expect(h1(page, "Finish with your recovery code")).toBeFocused();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  expect(requests.filter(isTake).map((r) => r.url.slice(-1))).toEqual([
    "0",
    "1",
  ]);
  expect(await status(page)).toMatchObject({
    unlocked: true,
    recoveryCodesLeft: 7,
  });
  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("a passphrase save that fails after a recovery code is taken is retried", async ({
  page,
  personalUser: _,
  requests,
}) => {
  const codes = await setUp(page);
  await lock(page);
  let failed = false;
  await page.route("**/api/personal/passphrase", (r) => {
    if (failed) return r.continue();
    failed = true;
    return r.abort();
  });
  await recover(page, codes[0] as string);
  // Said to someone who forgot their passphrase: nothing about the current one.
  await expect(page.getByRole("alert")).toHaveText(
    "Your new passphrase is not saved.",
  );
  await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await page.getByRole("button", { name: "Save passphrase" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  expect(requests.filter(isTake)).toHaveLength(1);
  expect(await status(page)).toMatchObject({ recoveryCodesLeft: 7 });
  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("a recovery whose read-back meets the key-material limit saves the passphrase and unlocks", async ({
  page,
  personalUser: _,
  requests,
}) => {
  const codes = await setUp(page);
  await lock(page);
  await page.route("**/api/personal/key-material", (r) =>
    requests.some(to("/api/personal/passphrase"))
      ? r.fulfill(LIMITED)
      : r.continue(),
  );
  await recover(page, codes[0] as string);
  await expect(h1(page, "Personal")).toBeVisible();
  expect(requests.filter(isTake)).toHaveLength(1);
  expect(requests.filter(to("/api/personal/passphrase"))).toHaveLength(1);
  expect(await status(page)).toMatchObject({
    unlocked: true,
    recoveryCodesLeft: 7,
  });
  await page.unroute("**/api/personal/key-material");
  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("leaving before a recovery's new passphrase is saved asks first", async ({
  page,
  personalUser: _,
}) => {
  const codes = await setUp(page);
  await lock(page);
  await failOnce(page, "/api/personal/passphrase");
  await recover(page, codes[0] as string);
  await expect(h1(page, "Finish with your recovery code")).toBeVisible();
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Your recovery code is already used",
  );
  await page.getByRole("button", { name: "Stay on this page" }).click();
  await expect(h1(page, "Finish with your recovery code")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/personal");

  await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await page.getByRole("button", { name: "Save passphrase" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(h1(page, "Search")).toBeVisible();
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
  requests,
}) => {
  // The server allows 10 key-material reads per 10 minutes. Each flow's reads are counted.
  const keyMaterial = () =>
    requests.filter(to("/api/personal/key-material")).length;
  await setUp(page);
  expect(keyMaterial(), "setup").toBe(1);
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
  expect(keyMaterial(), "change: open, then read back").toBe(3);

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
  expect(keyMaterial(), "new codes").toBe(4);

  const rotate = page.getByRole("region", { name: "Replace your key" });
  await rotate.getByLabel("Passphrase", { exact: true }).fill(NEW_PASSPHRASE);
  await rotate.getByRole("button", { name: "Replace key" }).click();
  const rotated = rotate
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(rotated).toHaveCount(8);
  // The rotation replaced the codes, so until one is typed back they are unseen.
  await expect(page.getByText(UNSEEN_CODES)).toBeVisible();
  await rotate
    .getByLabel("Type one of the codes")
    .fill((await rotated.last().textContent()) as string);
  await rotate.getByRole("button", { name: "Continue" }).click();
  await expect(rotate.getByRole("status")).toHaveText(
    "Your key is replaced and your new codes are saved.",
  );
  await expect(page.getByText(UNSEEN_CODES)).toHaveCount(0);
  // The rotation unlocks with the key it made, not with a second read.
  expect(keyMaterial(), "rotate").toBe(5);

  await lock(page);
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("does not open");
  await unlock(page, NEW_PASSPHRASE);
  // Two ordinary unlocks on top, and still under the limit.
  expect(keyMaterial()).toBe(7);
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await page.getByRole("link", { name: "Rotated" }).click();
  await expect(page.getByText("still readable after rotation")).toBeVisible();
});

test("a reload on the setup codes screen leaves a notice until new codes are typed back", async ({
  page,
  personalUser: _,
}) => {
  await page.goto("/personal");
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(
    page.getByRole("list", { name: "Recovery codes" }).getByRole("listitem"),
  ).toHaveCount(8);
  await page.reload();
  await expect(h1(page, "Personal")).toBeVisible();
  await expect(page.getByText(UNSEEN_CODES)).toBeVisible();
  await lock(page);
  await expect(page.getByText(UNSEEN_CODES)).toBeVisible();
  await unlock(page);

  await page.getByRole("link", { name: "Make new codes" }).click();
  await expect(h1(page, "Personal settings")).toBeVisible();
  const codes = page.getByRole("region", { name: "Make new recovery codes" });
  await codes.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await codes.getByRole("button", { name: "Make new codes" }).click();
  const fresh = codes
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(fresh).toHaveCount(8);
  await codes
    .getByLabel("Type one of the codes")
    .fill((await fresh.nth(3).textContent()) as string);
  await codes.getByRole("button", { name: "Continue" }).click();
  await expect(codes.getByRole("status")).toHaveText(
    "Your new codes are saved.",
  );
  await expect(page.getByText(UNSEEN_CODES)).toHaveCount(0);
  await page.reload();
  await expect(h1(page, "Personal settings")).toBeVisible();
  await expect(page.getByText(UNSEEN_CODES)).toHaveCount(0);
});

test("new codes whose answer is lost leave the notice", async ({
  page,
  personalUser: _,
}) => {
  await setUp(page);
  await expect(page.getByText(UNSEEN_CODES)).toHaveCount(0);
  await page.goto("/personal/settings");
  await page.route("**/api/personal/recovery", dropAnswer);
  const codes = page.getByRole("region", { name: "Make new recovery codes" });
  await codes.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await codes.getByRole("button", { name: "Make new codes" }).click();
  await expect(codes.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await expect(page.getByText(UNSEEN_CODES)).toBeVisible();
});

test("a rotation that meets the key-material limit after its commit still unlocks and shows the codes", async ({
  page,
  personalUser: _,
  requests,
}) => {
  await setUp(page);
  await page.goto("/personal/settings");
  await page.route("**/api/personal/key-material", (r) =>
    requests.some(to("/api/personal/rotate"))
      ? r.fulfill(LIMITED)
      : r.continue(),
  );
  const rotate = page.getByRole("region", { name: "Replace your key" });
  const rotateOnce = async (last: boolean) => {
    await rotate.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
    await rotate.getByRole("button", { name: "Replace key" }).click();
    const shown = rotate
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem");
    await expect(shown).toHaveCount(8);
    expect(await status(page)).toMatchObject({ unlocked: true });
    if (!last) {
      await rotate
        .getByLabel("Type one of the codes")
        .fill((await shown.first().textContent()) as string);
      await rotate.getByRole("button", { name: "Continue" }).click();
    }
  };
  await rotateOnce(false);
  // Once more with the answer lost after the commit: the page must learn of the commit without the key material.
  await page.unroute("**/api/personal/key-material");
  await page.route("**/api/personal/rotate", dropAnswer);
  await page.route("**/api/personal/key-material", (r) =>
    requests.filter(to("/api/personal/rotate")).length > 1
      ? r.fulfill(LIMITED)
      : r.continue(),
  );
  await rotateOnce(true);
});

test("a passphrase change whose read-back meets the key-material limit says it changed", async ({
  page,
  personalUser: _,
  requests,
}) => {
  await setUp(page);
  await page.goto("/personal/settings");
  await page.route("**/api/personal/key-material", (r) =>
    requests.some(to("/api/personal/passphrase"))
      ? r.fulfill(LIMITED)
      : r.continue(),
  );
  const change = page.getByRole("region", { name: "Change your passphrase" });
  await change.getByLabel("Current passphrase").fill(PASSPHRASE);
  await change.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await change.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await change.getByRole("button", { name: "Change passphrase" }).click();
  await expect(change.getByRole("status")).toHaveText(
    "Your passphrase is changed.",
  );
  await page.unroute("**/api/personal/key-material");
  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("the unseen-codes flag is set before the setup request is sent", async ({
  page,
  personalUser,
}) => {
  let atSend: [string, string][] | undefined;
  await page.route("**/api/personal/setup", async (route) => {
    atSend = Object.entries(await page.evaluate(() => ({ ...localStorage })));
    await route.continue();
  });
  await page.goto("/personal");
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(h1(page, "Save your recovery codes")).toBeVisible();
  expect(atSend).toEqual([[expect.stringContaining(personalUser.id), "1"]]);
});

test("a missing note whose status read fails is not found, not locked", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  const headers = { origin: baseURL ?? "" };
  const created = await page.request.post("/api/notes", {
    data: { scope: "personal", path: "gone.md", title: "Gone", body: "soon" },
    headers,
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await page.reload();
  await expect(page.getByRole("link", { name: "Gone" })).toBeVisible();
  const deleted = await page.request.delete(`/api/notes/${id}`, { headers });
  expect(deleted.ok()).toBe(true);
  await page.route("**/api/personal/status", (r) => r.abort());
  await page.getByRole("link", { name: "Gone" }).click();
  await expect(h1(page, "Not found")).toBeVisible();
});

test("a passphrase change whose answer is lost says which passphrase opens the space", async ({
  page,
  personalUser: _,
}) => {
  await setUp(page);
  await page.goto("/personal/settings");
  const change = page.getByRole("region", { name: "Change your passphrase" });
  const changeTo = async (next: string) => {
    await change.getByLabel("Current passphrase").fill(PASSPHRASE);
    await change.getByLabel("New passphrase").fill(next);
    await change.getByLabel("Type it again").fill(next);
    await change.getByRole("button", { name: "Change passphrase" }).click();
  };
  // Lost before the server saw it: nothing changed.
  await page.route("**/api/personal/passphrase", (r) => r.abort());
  await changeTo("never stored passphrase 9");
  await expect(change.getByRole("alert")).toHaveText(
    "Your passphrase is not changed. Your current passphrase still opens your personal space.",
  );
  await page.unroute("**/api/personal/passphrase");
  // Lost after the server stored it: the new one opens.
  await page.route("**/api/personal/passphrase", dropAnswer);
  await changeTo(NEW_PASSPHRASE);
  await expect(change.getByRole("status")).toHaveText(
    "Your passphrase is changed.",
  );
  await lock(page);
  await unlock(page, NEW_PASSPHRASE);
});

test("an import while locked goes to the unlock page", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  await page.goto("/personal/transfer");
  await expect(h1(page, "Import and export")).toBeVisible();
  const locked = await page.request.post("/api/personal/lock", {
    headers: { origin: baseURL ?? "" },
  });
  expect(locked.status()).toBe(204);
  await page.getByLabel("Zip file").setInputFiles({
    name: "notes.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(zipSync({ "imported.md": strToU8("# Imported") })),
  });
  await page.getByRole("button", { name: "Import" }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  await unlock(page);
  await expect(h1(page, "Import and export")).toBeVisible();
});

test("focus moves to the heading of each new personal screen", async ({
  page,
  personalUser: _,
  restartServer,
}) => {
  await page.goto("/personal");
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(h1(page, "Save your recovery codes")).toBeFocused();
  const first = await page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem")
    .first()
    .textContent();
  await page.getByLabel("Type one of the codes").fill(first as string);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeFocused();

  // Settings: the section's heading once its new codes are confirmed.
  await page.getByRole("link", { name: "Settings" }).click();
  const section = page.getByRole("region", {
    name: "Make new recovery codes",
  });
  await section.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await section.getByRole("button", { name: "Make new codes" }).click();
  const fresh = section
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(fresh).toHaveCount(8);
  const codes = await fresh.allTextContents();
  await section.getByLabel("Type one of the codes").fill(codes[0] as string);
  await section.getByRole("button", { name: "Continue" }).click();
  await expect(
    section.getByRole("heading", { name: "Make new recovery codes" }),
  ).toBeFocused();

  // The editor: the locked notice's heading.
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("focus.md");
  await page.getByLabel("Title").fill("Focus");
  await restartServer();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByRole("heading", { name: "Unlock to save" }),
  ).toBeFocused();
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock and save" }).click();
  await expect(h1(page, "Focus")).toBeVisible();
  await page.getByRole("link", { name: "Notes", exact: true }).click();

  await lock(page);
  await expect(h1(page, "Unlock your personal space")).toBeFocused();

  // The finish screen, again when it turns from unsaved to saved.
  await failOnce(page, "/api/personal/passphrase");
  await failOnce(page, "/api/personal/unlock");
  await recover(page, codes[1] as string);
  const finish = h1(page, "Finish with your recovery code");
  await expect(finish).toBeFocused();
  await expect(page.getByText("Enter your new passphrase again")).toBeVisible();
  await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await page.getByRole("button", { name: "Save passphrase" }).click();
  await expect(page.getByText("Your new passphrase is saved")).toBeVisible();
  await expect(finish).toBeFocused();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(h1(page, "Personal")).toBeFocused();
});

test("new wraps use the default key derivation settings", async ({
  page,
  personalUser: _,
  requests,
}) => {
  await setUp(page);
  await page.goto("/personal/settings");
  const change = page.getByRole("region", { name: "Change your passphrase" });
  await change.getByLabel("Current passphrase").fill(PASSPHRASE);
  await change.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await change.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await change.getByRole("button", { name: "Change passphrase" }).click();
  await expect(change.getByRole("status")).toHaveText(
    "Your passphrase is changed.",
  );
  for (const path of ["/api/personal/setup", "/api/personal/passphrase"]) {
    const sent = requests.filter(to(path));
    expect(sent, path).toHaveLength(1);
    const body = JSON.parse(sent[0]?.body ?? "{}") as {
      kdfParams: unknown;
      kdfSalt: string;
    };
    expect(body.kdfParams, path).toEqual(KDF_DEFAULT);
    expect(Buffer.from(body.kdfSalt, "base64"), path).toHaveLength(16);
  }
});

test("a weak new passphrase shows the rule and sends nothing", async ({
  page,
  personalUser: _,
  requests,
}) => {
  await page.goto("/personal");
  await expect(h1(page, "Set up your personal space")).toBeVisible();
  const before = requests.length;
  await page.getByLabel("New passphrase").fill("short one");
  await page.getByLabel("Type it again").fill("short one");
  await page.getByRole("button", { name: "Set up" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Use at least 14 characters.",
  );
  expect(requests.slice(before).map((r) => r.url)).toEqual([]);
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

const random = (n: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString("base64");

/** A vault with `notes` notes of random bytes, posted as a device would: the server cannot tell them from real ones. */
async function seedVault(page: Page, notes: number, origin: string) {
  const headers = { origin };
  const made = await page.request.post("/api/vault", {
    data: { checkValue: random(32) },
    headers,
  });
  expect(made.status(), "vault").toBe(201);
  for (let i = 0; i < notes; i++) {
    const saved = await page.request.post("/api/vault/notes", {
      data: {
        id: crypto.randomUUID(),
        nonce: random(12),
        ciphertext: random(64),
      },
      headers,
    });
    expect(saved.status(), "vault note").toBe(201);
  }
}

const VAULT_LINE =
  "You have two vault notes. They open only in the desktop app.";

test("a person with two vault notes is told so under their personal list, and neither is listed", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  await seedVault(page, 2, baseURL ?? "");
  await page.reload();
  await expect(page.getByText(VAULT_LINE, { exact: true })).toBeVisible();
  await expect(page.getByText("No notes yet.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Notes" })).toHaveCount(0);
});

test("a person with none sees no such line", async ({
  page,
  personalUser: _,
  baseURL,
  requests,
}) => {
  await setUp(page);
  await seedVault(page, 0, baseURL ?? "");
  const from = requests.length;
  await page.reload();
  await expect(page.getByText("No notes yet.")).toBeVisible();
  await expect
    .poll(() => requests.slice(from).some(to("/api/vault")))
    .toBe(true);
  await expect(page.getByText("vault", { exact: false })).toHaveCount(0);
});

test("no request the page makes names /api/vault/notes", async ({
  page,
  personalUser: _,
  baseURL,
  requests,
}) => {
  await setUp(page);
  await seedVault(page, 2, baseURL ?? "");
  const from = requests.length;
  await page.reload();
  await expect(page.getByText(VAULT_LINE, { exact: true })).toBeVisible();
  const made = requests.slice(from);
  expect(made.some(to("/api/vault"))).toBe(true);
  expect(made.filter((r) => r.url.includes("/api/vault/notes"))).toEqual([]);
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
  // Left without typing one back, so every page from here shows the notice.
  await page.reload();
  await expect(h1(page, "Personal")).toBeVisible();
  await expect(page.getByText(UNSEEN_CODES)).toBeVisible();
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

test("a save refused as locked after the person left the editor gives the text back once unlocked", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("late.md");
  await page.getByLabel("Title").fill("Late");
  await page.getByLabel("Body").fill("Typed before the lock.");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/notes", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByLabel("Search notes")).toBeVisible();
  const locked = await page.request.post("/api/personal/lock", {
    data: {},
    headers: { origin: baseURL ?? "" },
  });
  expect(locked.ok()).toBe(true);
  release();
  // Its title, "Late", is not said: the page it shows on may be seen by others.
  const said = page.getByRole("alert").filter({
    hasText: /^Your personal note may not be saved\. Your text is still here\./,
  });
  await expect(said).toBeVisible();
  await expect(page).toHaveURL(/\/search$/);

  await page.getByRole("link", { name: "Go back to your text" }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  await expect(page.getByText("Typed before the lock.")).toHaveCount(0);
  await unlock(page);
  await expect(page.getByLabel("Body")).toHaveValue("Typed before the lock.");
  await expect(h1(page, "New note")).toBeFocused();

  // It locks again with the person there, who leaves the unlock panel.
  const again = await page.request.post("/api/personal/lock", {
    data: {},
    headers: { origin: baseURL ?? "" },
  });
  expect(again.ok()).toBe(true);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByRole("heading", { name: "Unlock to save" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await page.getByRole("link", { name: "Go back to your text" }).click();
  await unlock(page);
  await expect(page.getByLabel("Body")).toHaveValue("Typed before the lock.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Late")).toBeVisible();
  await expect(said).toHaveCount(0);
});

test("text a late save lost survives the personal area finding itself locked as the editor opens again", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("late-edit.md");
  await page.getByLabel("Title").fill("Late edit");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Late edit")).toBeVisible();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel("Body").fill("Typed before the lock.");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/notes/*", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Save" }).click();
  // Still inside the area, which has not heard of the lock.
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  const locked = await page.request.post("/api/personal/lock", {
    data: {},
    headers: { origin: baseURL ?? "" },
  });
  expect(locked.ok()).toBe(true);
  release();
  await expect(
    page.getByRole("alert").filter({
      hasText:
        /^Your personal note may not be saved\. Your text is still here\./,
    }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Go back to your text" }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  await unlock(page);
  await expect(page.getByLabel("Body")).toHaveValue("Typed before the lock.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Late edit")).toBeVisible();
  await expect(page.getByText("Typed before the lock.")).toBeVisible();
});

test("a kept personal text is not shown while its space is locked, though the area has not heard", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("late-new.md");
  await page.getByLabel("Title").fill("Late new");
  await page.getByLabel("Body").fill("Typed before the lock.");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/notes", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  const locked = await page.request.post("/api/personal/lock", {
    data: {},
    headers: { origin: baseURL ?? "" },
  });
  expect(locked.ok()).toBe(true);
  release();

  let answer = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/personal/status", async (route) => {
    await asked;
    await route.continue();
  });
  await page.getByRole("link", { name: "Go back to your text" }).click();
  await expect(page).toHaveURL(/\/personal\/new$/);
  await expect(h1(page, "Personal")).toHaveCount(0);
  // Not even until the status answers.
  await expect(page.getByLabel("Body")).toHaveCount(0);
  answer();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
  await expect(page.getByLabel("Body")).toHaveCount(0);
  await unlock(page);
  await expect(page.getByLabel("Body")).toHaveValue("Typed before the lock.");
});

test("an unlock that fails after the person left the editor keeps the text", async ({
  page,
  personalUser: _,
  baseURL,
}) => {
  await setUp(page);
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("late-unlock.md");
  await page.getByLabel("Title").fill("Late unlock");
  await page.getByLabel("Body").fill("Typed before the lock.");
  const locked = await page.request.post("/api/personal/lock", {
    data: {},
    headers: { origin: baseURL ?? "" },
  });
  expect(locked.ok()).toBe(true);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(
    page.getByRole("heading", { name: "Unlock to save" }),
  ).toBeVisible();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/personal/key-material", async (route) => {
    await held;
    await route.abort();
  });
  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Unlock and save" }).click();
  await page.getByRole("link", { name: "Search", exact: true }).click();
  await expect(page.getByLabel("Search notes")).toBeVisible();
  release();
  await page.getByRole("link", { name: "Go back to your text" }).click();
  await page.unroute("**/api/personal/key-material");
  await unlock(page);
  await expect(page.getByLabel("Body")).toHaveValue("Typed before the lock.");
});

import AxeBuilder from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { PRIVACY_SENTENCE } from "../src/copy";
import {
  combineShares,
  custodianKey,
  openShare,
  requestFingerprint,
  storedContext,
} from "../src/crypto/escrow";
import type { Bytes } from "../src/crypto/keys";
import { REQUEST_KEY_DB } from "../src/crypto/request-key";
import { expect, test } from "./fixtures";
import type { Custodian, EscrowSeed, SeedInfo } from "./seed";

// Some tests spend seed state once (carol's password and pending key, each
// `unshared` member), so a second run of one fails. playwright.config.ts sets
// no retries.
// Every test here runs against the escrow server: RECOVERY_MODE=escrow, a
// threshold of 2, and alice, bob and carol as custodians (seed.ts, global-setup.ts).

const PASSPHRASE = "violet harbour lantern 42";
const NEW_PASSPHRASE = "quiet orchard compass 17";
const NOTE = "A private heron sighting.";
const POLL = 15_000;

const ASK = (fingerprint: string) =>
  `Ask two of these people to help: alice (alice@example.com), bob (bob@example.com) and carol (carol@example.com). Speak to each of them. Read them this code, so they know they are answering this request and not another: ${fingerprint}. The request lasts 7 days. Keep using this browser, and keep the request code below. Either one is enough to finish the request. Without both, it cannot be finished.`;
const KEEP_CODE =
  "Keep it somewhere only you can reach. It is not sent to the server and cannot be shown again.";
const ROTATING =
  "Making a new key for your notes, so the shares the custodians used stop working.";
const ANSWERS_FAILED =
  "The custodians' answers did not open your notes. Ask again.";
const KEY_MISSING =
  "This request was started in another browser, or this browser's storage was cleared. Start a new request.";
const TYPE_CODE =
  "If you kept the request code, type it to finish this request here.";
const BAD_CODE = "The recovery code is not valid";
const MISMATCH =
  "This request does not match the key this browser made. Do not read any code to the custodians. Start a new request, and tell an owner.";
const UNROTATED =
  "Your personal space is open with your new passphrase, but your key was not replaced. Replace it in your personal settings, so the shares the custodians used stop working.";
const DUE =
  "A recovery of your personal space through the custodians was completed, and your key has not been replaced since. It is replaced now, before your personal space opens, so the shares the custodians used stop working.";
const DUE_UNROTATED =
  "Your personal space is open, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings, so the shares the custodians used stop working.";
const BEFORE_YOU_ANSWER =
  "Before you answer, speak to the person, by voice or in person, on a number you already had. Check that the code they read you matches the one shown here. If you cannot reach them, do not answer. A password reset or a directory change shortly before a request is what an attack looks like. A sign-in through your organization's identity provider leaves no event here.";
const SENT = "Your share was sent. Two custodians must answer.";
const SHARE_DID_NOT_OPEN =
  "Your share did not open. Do not answer again, and tell whoever runs this server.";
const PENDING =
  /^Your new key is not in use yet\. Give these two values to whoever runs this server yourself, by voice or in person, never through this app and never through someone else: your user id \S+ and your key's fingerprint [0-9A-HJKMNP-TV-Z]{26}\.$/;

const h1 = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

const escrowOf = (seedInfo: SeedInfo): EscrowSeed => {
  if (seedInfo.escrow === undefined) throw new Error("not the escrow seed");
  return seedInfo.escrow;
};

const b64 = (b: Bytes) => Buffer.from(b).toString("base64");
const bytes = (s: string): Bytes => new Uint8Array(Buffer.from(s, "base64"));

type Ann = { id: string; email: string; name: string };

/** Ticks the box, sets up, confirms a code, writes a note and locks. */
async function joinAndWrite(page: Page) {
  await page.goto("/personal");
  await expect(h1(page, "Set up your personal space")).toBeVisible();
  await page.getByLabel("New passphrase").fill(PASSPHRASE);
  await page.getByLabel("Type it again").fill(PASSPHRASE);
  await page.getByLabel("I have read who the custodians are").check();
  await page.getByRole("button", { name: "Set up" }).click();
  const shown = page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(shown).toHaveCount(8);
  await page
    .getByLabel("Type one of the codes")
    .fill((await shown.first().textContent()) as string);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(h1(page, "Personal")).toBeVisible();
  await page.getByRole("link", { name: "New note" }).click();
  await page.getByLabel("Path").fill("diary/heron.md");
  await page.getByLabel("Title").fill("Heron");
  await page.getByLabel("Body").fill(NOTE);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(h1(page, "Heron")).toBeVisible();
  await lock(page);
}

async function lock(page: Page) {
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await expect(h1(page, "Unlock your personal space")).toBeVisible();
}

async function unlock(page: Page, passphrase = PASSPHRASE) {
  await page.getByLabel("Passphrase", { exact: true }).fill(passphrase);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
}

const locked = (page: Page) =>
  expect(page.getByRole("button", { name: "Lock", exact: true })).toBeVisible();

/** Presses "Ask the custodians" and returns the code read to them and the request code. */
async function ask(page: Page) {
  await page.getByRole("button", { name: "Ask the custodians" }).click();
  const paragraph = page.getByText("Ask two of these people to help");
  await expect(paragraph).toBeVisible();
  const fingerprint = (await paragraph.locator("code").textContent()) ?? "";
  expect(fingerprint).toMatch(
    /^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/,
  );
  await expect(paragraph).toHaveText(ASK(fingerprint));
  const shown = page.getByText("Your request code:");
  const code = (await shown.locator("code").textContent()) ?? "";
  expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/);
  await expect(shown).toHaveText(`Your request code: ${code}`);
  await expect(page.getByText(KEEP_CODE)).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(
    "0 of 2 custodians have answered.",
  );
  return { fingerprint, code };
}

const answered = (page: Page, n: number) =>
  expect(page.getByRole("status")).toHaveText(
    `${n} of 2 custodians have answered.`,
  );

let ipSeq = 0;

/** A custodian, or anyone, signed in on a page of their own. */
async function signedIn(
  browser: Browser,
  baseURL: string | undefined,
  user: { email: string; password: string },
): Promise<Page> {
  ipSeq += 1;
  const context = await browser.newContext({
    baseURL,
    // Its own address, apart from the fixture's.
    extraHTTPHeaders: {
      "x-real-ip": `10.250.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`,
    },
  });
  const page = await context.newPage();
  const r = await page.request.post("/api/auth/sign-in/email", {
    data: user,
    headers: { origin: baseURL ?? "" },
  });
  expect(r.status(), `sign-in as ${user.email}`).toBe(200);
  return page;
}

/** `ann`'s request on a custodian's page. */
const requestOf = (page: Page, ann: Ann) =>
  page.getByRole("listitem").filter({ hasText: ann.email });

/** Releases the custodian's share of `ann`'s request after checking the code, and returns the release's answer. */
async function release(
  page: Page,
  ann: Ann,
  fingerprint: string,
  code: string,
): Promise<{ sealed: string }> {
  await page.goto("/custodian");
  await expect(page.getByText(BEFORE_YOU_ANSWER)).toBeVisible();
  const item = requestOf(page, ann);
  await expect(item.getByRole("heading", { level: 3 })).toHaveText(
    `${ann.name} ${ann.email}`,
  );
  await expect(item).toContainText(`The code is ${fingerprint}.`);
  await item.getByLabel("Custodian code").fill(code);
  const [answer] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/release"),
    ),
    item.getByRole("button", { name: "Release my share" }).click(),
  ]);
  await expect(item.getByRole("status")).toHaveText(SENT);
  return (await answer.json()) as { sealed: string };
}

/** Holds `ann`'s rotation until the page says it is running, then checks the codes and the note. */
async function finish(page: Page) {
  await expect(h1(page, "Choose a new passphrase")).toBeVisible();
  await expect(
    page.getByText("Enough custodians have answered."),
  ).toBeVisible();
  let go = () => {};
  const held = new Promise<void>((r) => {
    go = r;
  });
  await page.route("**/api/personal/rotate", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
  await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
  await page.getByRole("button", { name: "Save passphrase" }).click();
  await expect(page.getByRole("status")).toHaveText(ROTATING);
  go();
  await expect(h1(page, "Save your new recovery codes")).toBeVisible();
  const codes = page
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(codes).toHaveCount(8);
  await page
    .getByLabel("Type one of the codes")
    .fill((await codes.last().textContent()) as string);
  await page.getByRole("button", { name: "Continue" }).click();
  await locked(page);
  await page.getByRole("link", { name: "Notes", exact: true }).click();
  await page.getByRole("link", { name: "Heron" }).click();
  await expect(page.getByText(NOTE)).toBeVisible();
}

/** The request keys this browser holds. */
const storedRequestKeys = (page: Page) =>
  page.evaluate(
    (name) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => open.result.createObjectStore("keys");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const count = open.result
            .transaction("keys")
            .objectStore("keys")
            .count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
    REQUEST_KEY_DB,
  );

type Custodians = Record<"alice" | "bob", Page>;

/** Ann asks; alice and bob answer; ann's page counts them and asks for a new passphrase. */
async function answeredByTwo(
  page: Page,
  ann: Ann,
  custodians: Custodians,
  escrow: EscrowSeed,
) {
  await page.goto("/personal");
  const asked = await ask(page);
  const answers = [];
  for (const [n, who] of (["alice", "bob"] as const).entries()) {
    answers.push({
      who,
      ...(await release(
        custodians[who],
        ann,
        asked.fingerprint,
        escrow.custodians[who].code,
      )),
    });
    await page.clock.fastForward(POLL);
    if (n === 0) await answered(page, 1);
  }
  await expect(h1(page, "Choose a new passphrase")).toBeVisible();
  return { asked, answers };
}

async function broughtBack(
  page: Page,
  ann: Ann,
  custodians: Custodians,
  escrow: EscrowSeed,
) {
  const answered = await answeredByTwo(page, ann, custodians, escrow);
  await finish(page);
  return answered;
}

test.describe("@escrow", () => {
  // A ceremony is a set-up, two custodians and a rotation, each with Argon2id.
  test.describe.configure({ timeout: 120_000 });
  let custodians: Custodians;
  test.beforeEach(async ({ browser, baseURL, seedInfo }) => {
    const { users } = seedInfo;
    custodians = {
      alice: await signedIn(browser, baseURL, users.alice),
      bob: await signedIn(browser, baseURL, users.bob),
    };
  });
  test.afterEach(async () => {
    await custodians.alice.context().close();
    await custodians.bob.context().close();
  });

  test("two custodians bring a person back", async ({
    page,
    personalUser: ann,
    seedInfo,
    requests,
  }) => {
    await page.clock.install();
    await joinAndWrite(page);
    const { asked } = await broughtBack(
      page,
      ann,
      custodians,
      escrowOf(seedInfo),
    );

    // The request's key went with the request.
    expect(await storedRequestKeys(page)).toBe(0);
    // The request code reached the server in no form.
    for (const form of [asked.code, asked.code.replaceAll("-", "")]) {
      expect(
        requests.filter((r) => `${r.url} ${r.body ?? ""}`.includes(form)),
      ).toEqual([]);
    }

    await page.goto("/personal/settings");
    const activity = page.getByRole("list", { name: "Recovery activity" });
    await expect(activity).toContainText("Completed.");
    await expect(activity).toContainText("alice released a share on");
    await expect(activity).toContainText("bob released a share on");
    await page.reload();
    await expect(
      page.getByRole("complementary", { name: "Recovery activity" }),
    ).toBeVisible();
  });

  test("the shares the custodians used open nothing afterwards", async ({
    page,
    personalUser: ann,
    seedInfo,
    baseURL,
    requests,
  }) => {
    const escrow = escrowOf(seedInfo);
    await page.clock.install();
    await joinAndWrite(page);
    const { answers } = await broughtBack(page, ann, custodians, escrow);

    const shares = await Promise.all(
      answers.map(async ({ who, sealed }) => {
        const { id, code } = escrow.custodians[who as Custodian];
        const { privateKey } = await custodianKey(code, id);
        return openShare(bytes(sealed), privateKey, storedContext(ann.id, id));
      }),
    );
    const old = await combineShares(shares);
    // The key ann's page rebuilt, and the server took, before the rotation.
    const rebuilt = requests
      .filter((q) => new URL(q.url).pathname === "/api/personal/passphrase")
      .map((q) => (JSON.parse(q.body ?? "{}") as { dek: string }).dek);
    expect(rebuilt).toEqual([b64(old)]);
    const r = await page.request.post("/api/personal/unlock", {
      data: { dek: b64(old) },
      headers: { origin: baseURL ?? "" },
    });
    expect(r.status()).toBe(401);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
      "WRONG_KEY",
    );
  });

  test("one custodian is not enough", async ({
    page,
    personalUser: ann,
    seedInfo,
    browser,
    baseURL,
  }) => {
    const escrow = escrowOf(seedInfo);
    await page.clock.install();
    await joinAndWrite(page);

    // An administrator resets ann's password, and she signs in and changes it.
    const admin = await signedIn(browser, baseURL, seedInfo.users.admin);
    const reset = await admin.request.post(
      `/api/admin/users/${encodeURIComponent(ann.id)}/reset-password`,
      { data: {}, headers: { origin: baseURL ?? "" } },
    );
    expect(reset.status()).toBe(200);
    const { temporaryPassword } = (await reset.json()) as {
      temporaryPassword: string;
    };
    await admin.context().close();
    const headers = { origin: baseURL ?? "" };
    expect(
      (
        await page.request.post("/api/auth/sign-in/email", {
          data: { email: ann.email, password: temporaryPassword },
          headers,
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.post("/api/auth/change-password", {
          data: {
            currentPassword: temporaryPassword,
            newPassword: "personal-secret-2",
          },
          headers,
        })
      ).status(),
    ).toBe(200);

    await page.goto("/personal");
    const asked = await ask(page);

    // A share the server answers with that does not open shows a fixed sentence, and nothing is sent.
    const bob = custodians.bob;
    const releases: string[] = [];
    bob.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/release"))
        releases.push(r.url());
    });
    await bob.goto("/custodian");
    const item = requestOf(bob, ann);
    await item.getByLabel("Custodian code").fill(escrow.custodians.alice.code);
    await item.getByRole("button", { name: "Release my share" }).click();
    await expect(item.getByRole("alert")).toHaveText(
      "That is not your custodian code.",
    );
    expect(releases, "a wrong code sends no release").toEqual([]);
    for (const sealed of [
      new Uint8Array(0),
      new Uint8Array(5),
      new Uint8Array(93),
      crypto.getRandomValues(new Uint8Array(93)),
    ]) {
      await bob.route("**/release", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ json: { sealed: b64(sealed as Bytes) } })
          : route.abort(),
      );
      await item.getByLabel("Custodian code").fill(escrow.custodians.bob.code);
      await item.getByRole("button", { name: "Release my share" }).click();
      await expect(item.getByRole("alert")).toHaveText(SHARE_DID_NOT_OPEN);
      await bob.unrouteAll();
    }

    const alice = custodians.alice;
    await alice.goto("/custodian");
    const events = requestOf(alice, ann);
    await expect(events).toContainText(
      /An administrator reset this person's password on \S+\./,
    );
    await expect(events).toContainText(
      /This person's notes were last opened on \S+\./,
    );
    await expect(events).toContainText(
      /This person's account was made on \S+\./,
    );
    await release(alice, ann, asked.fingerprint, escrow.custodians.alice.code);

    await page.clock.fastForward(POLL);
    await answered(page, 1);
    await page.clock.fastForward(POLL);
    await answered(page, 1);
    await expect(h1(page, "Choose a new passphrase")).toHaveCount(0);

    // A custodian saw a share: the passphrase opens the notes only after new shares.
    await unlock(page);
    await expect(
      h1(
        page,
        "The custodians have changed, or a custodian has seen one share of your key",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await locked(page);
  });

  test("set-up cannot continue until the box is ticked, and the prompt offers Refuse only to a person who holds no shares", async ({
    page,
    personalUser: _,
    seedInfo,
    browser,
    baseURL,
  }) => {
    await page.goto("/personal");
    await expect(h1(page, "Set up your personal space")).toBeVisible();
    await page.getByLabel("New passphrase").fill(PASSPHRASE);
    await page.getByLabel("Type it again").fill(PASSPHRASE);
    await page.getByRole("button", { name: "Set up" }).click();
    const box = page.getByLabel("I have read who the custodians are");
    expect(await box.evaluate((b: HTMLInputElement) => b.validity.valid)).toBe(
      false,
    );
    await expect(h1(page, "Set up your personal space")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Recovery codes" }),
    ).toHaveCount(0);
    await box.check();
    await page.getByRole("button", { name: "Set up" }).click();
    const shown = page
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem");
    await expect(shown).toHaveCount(8);
    await page
      .getByLabel("Type one of the codes")
      .fill((await shown.first().textContent()) as string);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(h1(page, "Personal")).toBeVisible();
    await lock(page);
    // Ann joined: no prompt.
    await unlock(page);
    await locked(page);

    const [unshared] = escrowOf(seedInfo).unshared;
    if (unshared === undefined) throw new Error("no member without shares");
    const other = await signedIn(browser, baseURL, unshared);
    await other.goto("/personal");
    await expect(other.getByText(PRIVACY_SENTENCE)).toBeVisible();
    await unlock(other, unshared.passphrase);
    await expect(h1(other, "Recovery through custodians")).toBeVisible();
    await expect(
      other.getByText(
        "Owners and administrators can see whether you joined or refused.",
      ),
    ).toBeVisible();
    for (const name of ["Join", "Refuse", "Not now"]) {
      await expect(other.getByRole("button", { name })).toBeVisible();
    }
    await other.getByRole("button", { name: "Not now" }).click();
    await locked(other);
    const view = (await (
      await other.request.get("/api/personal/escrow")
    ).json()) as { me: { shares: number; decision: string | null } };
    expect(view.me).toMatchObject({ shares: 0, decision: null });
    await other.context().close();
  });

  test("a person who refused is not prompted, and can join from their settings", async ({
    seedInfo,
    browser,
    baseURL,
  }) => {
    const unshared = escrowOf(seedInfo).unshared[1];
    if (unshared === undefined) throw new Error("no member without shares");
    const page = await signedIn(browser, baseURL, unshared);
    await page.goto("/personal");
    await unlock(page, unshared.passphrase);
    await page.getByRole("button", { name: "Refuse" }).click();
    await locked(page);
    await lock(page);
    await unlock(page, unshared.passphrase);
    await locked(page);
    await expect(h1(page, "Recovery through custodians")).toHaveCount(0);

    await page.goto("/personal/settings");
    const recovery = page.getByRole("region", {
      name: "Recovery",
      exact: true,
    });
    await expect(recovery).toContainText(
      "The custodians hold no share of your key.",
    );
    await recovery
      .getByLabel("Passphrase", { exact: true })
      .fill(unshared.passphrase);
    await recovery.getByRole("button", { name: "Join" }).click();
    await expect(recovery.getByRole("status")).toHaveText("You joined.");
    await expect(recovery).toContainText(
      "The custodians hold shares of your key.",
    );
    await page.context().close();
  });

  test("the administrator sees counts and no names", async ({
    page,
    personalUser: ann,
    signInAs,
  }) => {
    await page.clock.install();
    await joinAndWrite(page);
    await page.goto("/personal");
    await ask(page);

    await signInAs(page, "admin");
    await page.goto("/members");
    await expect(
      page.getByText(
        /^Recovery through custodians: \d+ of \d+ members have joined under the current custodians, \d+ under earlier ones, \d+ refused\.$/,
      ),
    ).toBeVisible();
    const row = page
      .getByRole("list", { name: "Members", exact: true })
      .getByRole("listitem")
      .filter({ hasText: ann.email });
    await expect(row).toBeVisible();
    await expect(row).not.toContainText(
      /join|refus|request|recover|custodian/i,
    );
    const counts = await (await page.request.get("/api/admin/escrow")).json();
    expect(Object.keys(counts).sort()).toEqual([
      "current",
      "members",
      "older",
      "refused",
    ]);
  });

  test("a key made in a custodian's session after a password reset changes nothing", async ({
    page,
    personalUser: _,
    seedInfo,
    browser,
    baseURL,
  }) => {
    await joinAndWrite(page);
    await unlock(page);
    await locked(page);

    const admin = await signedIn(browser, baseURL, seedInfo.users.admin);
    const carolId = escrowOf(seedInfo).custodians.carol.id;
    const reset = await admin.request.post(
      `/api/admin/users/${encodeURIComponent(carolId)}/reset-password`,
      { data: {}, headers: { origin: baseURL ?? "" } },
    );
    expect(reset.status()).toBe(200);
    const { temporaryPassword } = (await reset.json()) as {
      temporaryPassword: string;
    };
    await admin.context().close();

    const carol = await signedIn(browser, baseURL, {
      email: seedInfo.users.carol.email,
      password: temporaryPassword,
    });
    await carol.goto("/");
    await expect(h1(carol, "Choose a new password")).toBeVisible();
    await carol.getByLabel("Current password").fill(temporaryPassword);
    await carol.getByLabel("New password").fill("carol-taken-over-1");
    await carol.getByRole("button", { name: "Change password" }).click();
    await expect(h1(carol, "Choose a new password")).toHaveCount(0);
    await carol.goto("/custodian");
    await expect(carol.getByText("You are a custodian.")).toBeVisible();
    await carol.getByRole("button", { name: "Make a new key" }).click();
    await carol.getByRole("button", { name: "Make a new key" }).click();
    const code = (await carol.locator("p.secret code").textContent()) ?? "";
    await carol.getByLabel("Type the code").fill(code);
    await carol.getByRole("button", { name: "Make the key" }).click();
    await expect(carol.getByText(/^Your new key is not in use yet/)).toHaveText(
      PENDING,
    );
    await carol.context().close();

    await page.goto("/personal/settings");
    const recovery = page.getByRole("region", {
      name: "Recovery",
      exact: true,
    });
    await expect(
      recovery.getByRole("list", { name: "Custodians" }).getByRole("listitem"),
    ).toHaveCount(3);
    await expect(recovery).toContainText(
      "The custodians hold shares of your key.",
    );
  });

  test("an administrator is told they cannot be a custodian", async ({
    page,
    signInAs,
  }) => {
    await signInAs(page, "admin");
    await page.goto("/custodian");
    await expect(
      page.getByText("An owner or an administrator cannot be a custodian."),
    ).toBeVisible();
    expect(
      await (await page.request.get("/api/custodian/requests")).json(),
    ).toEqual([]);
  });

  test("a cleared browser cannot finish the request", async ({
    page,
    personalUser: ann,
    seedInfo,
  }) => {
    const escrow = escrowOf(seedInfo);
    await page.clock.install();
    await joinAndWrite(page);
    await page.goto("/personal");
    const asked = await ask(page);
    await page.evaluate(
      (name) =>
        new Promise((resolve, reject) => {
          const del = indexedDB.deleteDatabase(name);
          del.onsuccess = resolve;
          del.onerror = () => reject(del.error);
        }),
      REQUEST_KEY_DB,
    );
    for (const who of ["alice", "bob"] as const) {
      await release(
        custodians[who],
        ann,
        asked.fingerprint,
        escrow.custodians[who].code,
      );
    }
    await page.clock.fastForward(POLL);
    await expect(page.getByText(KEY_MISSING)).toBeVisible();
    await expect(page.getByText(TYPE_CODE)).toBeVisible();

    // A mistyped code, then one well formed but not this request's.
    const field = page.getByLabel("Request code");
    const use = page.getByRole("button", { name: "Use the code" });
    for (const wrong of ["not a code", "ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZ"]) {
      await field.fill(wrong);
      await use.click();
      await expect(
        page.getByRole("alert").filter({ hasText: BAD_CODE }),
      ).toHaveText(BAD_CODE);
    }
    await field.fill(asked.code);
    await use.click();
    await expect(h1(page, "Choose a new passphrase")).toBeVisible();

    // The server refuses the key: the page offers a new request.
    await page.route("**/api/personal/passphrase", (route) =>
      route.fulfill({
        status: 401,
        json: { error: { code: "WRONG_KEY", message: "Wrong key" } },
      }),
    );
    await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
    await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
    await page.getByRole("button", { name: "Save passphrase" }).click();
    await expect(page.getByText(ANSWERS_FAILED)).toBeVisible();
    await page.getByRole("button", { name: "Start a new request" }).click();
    await answered(page, 0);
  });

  test("a recovery after a rotation still opens the notes", async ({
    page,
    personalUser: ann,
    seedInfo,
  }) => {
    await page.clock.install();
    await joinAndWrite(page);
    await unlock(page);
    await locked(page);
    await page.goto("/personal/settings");
    const rotate = page.getByRole("region", { name: "Replace your key" });
    await rotate.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
    await rotate.getByRole("button", { name: "Replace key" }).click();
    const rotated = rotate
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem");
    await expect(rotated).toHaveCount(8);
    await rotate
      .getByLabel("Type one of the codes")
      .fill((await rotated.first().textContent()) as string);
    await rotate.getByRole("button", { name: "Continue" }).click();
    await expect(rotate.getByRole("status")).toHaveText(
      "Your key is replaced and your new codes are saved.",
    );
    await page.goto("/personal");
    await lock(page);
    await broughtBack(page, ann, custodians, escrowOf(seedInfo));
  });

  test("the code read to the custodians comes from this browser's key", async ({
    page,
    personalUser: _,
  }) => {
    await page.clock.install();
    await joinAndWrite(page);
    await page.goto("/personal");
    const asked = await ask(page);

    // After a reload the same code shows, and the request code does not.
    await page.reload();
    const paragraph = page.getByText("Ask two of these people to help");
    await expect(paragraph).toHaveText(ASK(asked.fingerprint));
    await expect(page.getByText("Your request code:")).toHaveCount(0);

    // A server that answers with another key gets no code read out.
    const swapped = crypto.getRandomValues(new Uint8Array(32)) as Bytes;
    await page.route("**/api/personal/escrow/requests/open", async (route) => {
      const real = (await (await route.fetch()).json()) as object;
      await route.fulfill({ json: { ...real, recipientKey: b64(swapped) } });
    });
    await page.clock.fastForward(POLL);
    await expect(page.getByRole("alert")).toHaveText(MISMATCH);
    await expect(paragraph).toHaveCount(0);
    await expect(page.getByText(await requestFingerprint(swapped))).toHaveCount(
      0,
    );
    await expect(page.getByText(asked.fingerprint)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Start a new request" }),
    ).toBeVisible();
  });

  test("a rotation that fails after the custodians answered says the shares still work", async ({
    page,
    personalUser: ann,
    seedInfo,
  }) => {
    await page.clock.install();
    await joinAndWrite(page);
    await answeredByTwo(page, ann, custodians, escrowOf(seedInfo));
    await page.route("**/api/personal/rotate", (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: "INTERNAL", message: "Internal error" } },
      }),
    );
    await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
    await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
    await page.getByRole("button", { name: "Save passphrase" }).click();
    await expect(h1(page, "Replace your key")).toBeVisible();
    await expect(page.getByText(UNROTATED)).toBeVisible();
    await expect(page.getByRole("alert")).toHaveText("Internal error");
    const status = (await (
      await page.request.get("/api/personal/status")
    ).json()) as { unlocked: boolean };
    expect(status.unlocked).toBe(true);
    await page.getByRole("button", { name: "Continue" }).click();
    await locked(page);
  });

  test("a recovery whose tab closed before the rotation demands it at the next unlock", async ({
    page,
    personalUser: ann,
    seedInfo,
    baseURL,
  }) => {
    const escrow = escrowOf(seedInfo);
    await page.clock.install();
    await joinAndWrite(page);
    const { answers } = await answeredByTwo(page, ann, custodians, escrow);
    // The new passphrase is saved, and the tab closes before the rotation reaches the server.
    await page.route("**/api/personal/rotate", (route) => route.abort());
    await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
    await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
    await page.getByRole("button", { name: "Save passphrase" }).click();
    await expect(h1(page, "Replace your key")).toBeVisible();
    const headers = { origin: baseURL ?? "" };
    const fresh = await page.context().newPage();
    await page.close();
    expect(
      (await fresh.request.post("/api/personal/lock", { headers })).status(),
    ).toBe(204);
    const due = async () =>
      (
        (await (await fresh.request.get("/api/personal/escrow")).json()) as {
          me: { rotationDue: boolean };
        }
      ).me.rotationDue;
    expect(await due()).toBe(true);

    await fresh.goto("/personal");
    await unlock(fresh, NEW_PASSPHRASE);
    await expect(h1(fresh, "Replace your key")).toBeVisible();
    await expect(fresh.getByText(DUE)).toBeVisible();
    await expect(fresh.getByText(UNROTATED)).toHaveCount(0);

    // A replacement that fails opens the space with the old key, and the next unlock asks again.
    await fresh.route("**/api/personal/rotate", (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: "INTERNAL", message: "Internal error" } },
      }),
    );
    await fresh.getByRole("button", { name: "Continue" }).click();
    await expect(fresh.getByText(DUE_UNROTATED)).toBeVisible();
    await expect(fresh.getByRole("alert")).toHaveText("Internal error");
    await fresh.unrouteAll();
    await fresh.getByRole("button", { name: "Continue" }).click();
    await locked(fresh);
    expect(await due()).toBe(true);
    await lock(fresh);
    await unlock(fresh, NEW_PASSPHRASE);
    await expect(h1(fresh, "Replace your key")).toBeVisible();
    await expect(fresh.getByText(DUE)).toBeVisible();
    await expect(
      fresh.getByText(
        "Continue makes new shares for these custodians and deletes the old ones.",
      ),
    ).toBeVisible();
    await expect(
      fresh.getByRole("list", { name: "Custodians" }).getByRole("listitem"),
    ).toHaveCount(3);
    await expect(fresh.getByRole("button", { name: "Not now" })).toHaveCount(0);
    const status = (await (
      await fresh.request.get("/api/personal/status")
    ).json()) as { unlocked: boolean };
    expect(status.unlocked, "the passphrase alone does not unlock").toBe(false);
    await fresh.getByRole("button", { name: "Continue" }).click();
    await expect(h1(fresh, "Save your new recovery codes")).toBeVisible();
    const codes = fresh
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem");
    await expect(codes).toHaveCount(8);
    await fresh
      .getByLabel("Type one of the codes")
      .fill((await codes.first().textContent()) as string);
    await fresh.getByRole("button", { name: "Continue" }).click();
    await locked(fresh);
    await fresh.getByRole("link", { name: "Notes", exact: true }).click();
    await fresh.getByRole("link", { name: "Heron" }).click();
    await expect(fresh.getByText(NOTE)).toBeVisible();
    expect(await due()).toBe(false);

    // The shares alice and bob saw rebuild the old key, which opens nothing now.
    const shares = await Promise.all(
      answers.map(async ({ who, sealed }) => {
        const { id, code } = escrow.custodians[who as Custodian];
        const { privateKey } = await custodianKey(code, id);
        return openShare(bytes(sealed), privateKey, storedContext(ann.id, id));
      }),
    );
    const r = await fresh.request.post("/api/personal/unlock", {
      data: { dek: b64(await combineShares(shares)) },
      headers,
    });
    expect(r.status()).toBe(401);
  });

  test("a passphrase unlock that completes an answered request replaces the key in the same visit", async ({
    page,
    personalUser: ann,
    seedInfo,
  }) => {
    const escrow = escrowOf(seedInfo);
    await page.clock.install();
    await joinAndWrite(page);
    await page.goto("/personal");
    const asked = await ask(page);
    for (const who of ["alice", "bob"] as const) {
      await release(
        custodians[who],
        ann,
        asked.fingerprint,
        escrow.custodians[who].code,
      );
    }
    // Ann remembers her passphrase before this page polls for the answers.
    await unlock(page);
    await expect(
      h1(
        page,
        "The custodians have changed, or a custodian has seen one share of your key",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(h1(page, "Replace your key")).toBeVisible();
    await expect(page.getByText(DUE)).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(h1(page, "Save your new recovery codes")).toBeVisible();
    const codes = page
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem");
    await page
      .getByLabel("Type one of the codes")
      .fill((await codes.first().textContent()) as string);
    await page.getByRole("button", { name: "Continue" }).click();
    await locked(page);
    const view = (await (
      await page.request.get("/api/personal/escrow")
    ).json()) as { me: { rotationDue: boolean } };
    expect(view.me.rotationDue).toBe(false);
  });

  test("a person who puts off the prompt while an answered request is open still replaces the key in the same visit", async ({
    page,
    personalUser: ann,
    seedInfo,
  }) => {
    const escrow = escrowOf(seedInfo);
    await page.clock.install();
    await joinAndWrite(page);
    await page.goto("/personal");
    const asked = await ask(page);
    for (const who of ["alice", "bob"] as const) {
      await release(
        custodians[who],
        ann,
        asked.fingerprint,
        escrow.custodians[who].code,
      );
    }
    await unlock(page);
    await expect(
      h1(
        page,
        "The custodians have changed, or a custodian has seen one share of your key",
      ),
    ).toBeVisible();
    // Not now joins nothing: the unlock alone completes the request.
    await page.getByRole("button", { name: "Not now" }).click();
    await expect(h1(page, "Replace your key")).toBeVisible();
    await expect(page.getByText(DUE)).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(h1(page, "Save your new recovery codes")).toBeVisible();
    const codes = page
      .getByRole("list", { name: "Recovery codes" })
      .getByRole("listitem");
    await page
      .getByLabel("Type one of the codes")
      .fill((await codes.first().textContent()) as string);
    await page.getByRole("button", { name: "Continue" }).click();
    await locked(page);
    const view = (await (
      await page.request.get("/api/personal/escrow")
    ).json()) as { me: { rotationDue: boolean } };
    expect(view.me.rotationDue).toBe(false);
  });

  test("after a recovery the new shares go to the custodians the person was shown", async ({
    page,
    personalUser: ann,
    seedInfo,
  }) => {
    await page.clock.install();
    await joinAndWrite(page);
    await answeredByTwo(page, ann, custodians, escrowOf(seedInfo));
    const shown = (
      (await (await page.request.get("/api/personal/escrow")).json()) as {
        listHash: string;
      }
    ).listHash;
    // What the page asks for once the passphrase is saved, in order.
    const asked: string[] = [];
    const bodies: { escrow?: { listHash: string } }[] = [];
    await page.route("**/api/personal/escrow", async (route) => {
      asked.push("view");
      await route.continue();
    });
    await page.route("**/api/personal/rotate", async (route) => {
      asked.push("rotate");
      bodies.push(route.request().postDataJSON());
      // The first time, the server says the custodians changed.
      if (bodies.length === 1) {
        await route.fulfill({
          status: 409,
          json: {
            error: {
              code: "ESCROW_LIST_CHANGED",
              message: "The custodians changed. Load the list again.",
            },
          },
        });
        return;
      }
      await route.continue();
    });
    await page.getByLabel("New passphrase").fill(NEW_PASSPHRASE);
    await page.getByLabel("Type it again").fill(NEW_PASSPHRASE);
    await page.getByRole("button", { name: "Save passphrase" }).click();
    await expect(h1(page, "Replace your key")).toBeVisible();
    await expect(
      page.getByText(
        "Continue makes new shares for these custodians and deletes the old ones.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Custodians" }).getByRole("listitem"),
    ).toHaveCount(3);
    expect(asked, "the first rotation uses the list already shown").toEqual([
      "rotate",
      "view",
    ]);
    expect(bodies[0]?.escrow?.listHash).toBe(shown);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(h1(page, "Save your new recovery codes")).toBeVisible();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]?.escrow?.listHash).toBe(shown);
  });

  test("an expired request leaves the page offering to ask again", async ({
    page,
    personalUser: _,
  }) => {
    // The server holds its PGlite database, so no test can move expires_at.
    // The 404 it answers for an expired request (escrow.test.ts) is routed here.
    await page.clock.install();
    await joinAndWrite(page);
    await page.goto("/personal");
    // A request the server refuses leaves no key behind.
    await page.route("**/api/personal/escrow/requests", (route) =>
      route.fulfill({
        status: 429,
        json: {
          error: { code: "RATE_LIMITED", message: "Too many requests today" },
        },
      }),
    );
    await page.getByRole("button", { name: "Ask the custodians" }).click();
    await expect(page.getByRole("alert")).toHaveText("Too many requests today");
    expect(await storedRequestKeys(page)).toBe(0);
    await page.unrouteAll();
    await ask(page);
    await page.route("**/api/personal/escrow/requests/open", (route) =>
      route.fulfill({
        status: 404,
        json: { error: { code: "NOT_FOUND", message: "Not found" } },
      }),
    );
    await page.clock.fastForward(POLL);
    await expect(
      page.getByRole("button", { name: "Ask the custodians" }),
    ).toBeVisible();
    await expect(page.getByText("custodians have answered")).toHaveCount(0);
  });

  test("opening the settings while locked does not dismiss the notice", async ({
    page,
    personalUser: _,
  }) => {
    await joinAndWrite(page);
    await page.goto("/personal");
    await ask(page);
    const notice = page.getByRole("complementary", {
      name: "Recovery activity",
    });
    await page.reload();
    await expect(notice).toBeVisible();
    await page.goto("/personal/settings");
    await expect(h1(page, "Unlock your personal space")).toBeVisible();
    await page.goto("/");
    await expect(notice).toBeVisible();
  });

  test("the pages pass axe", async ({
    page,
    personalUser: ann,
    seedInfo,
    browser,
    baseURL,
  }) => {
    const escrow = escrowOf(seedInfo);
    const check = async (on: Page, what: string) => {
      const { violations } = await new AxeBuilder({ page: on }).analyze();
      expect(violations, what).toEqual([]);
    };
    await page.clock.install();
    await page.goto("/personal");
    await expect(h1(page, "Set up your personal space")).toBeVisible();
    await check(page, "set-up with the box");
    await joinAndWrite(page);
    await page.goto("/personal");
    const asked = await ask(page);
    await check(page, "the request");

    const alice = custodians.alice;
    await alice.goto("/custodian");
    await expect(requestOf(alice, ann)).toBeVisible();
    await check(alice, "a custodian's request");
    await release(alice, ann, asked.fingerprint, escrow.custodians.alice.code);
    await check(alice, "a released share");
    await page.clock.fastForward(POLL);
    await answered(page, 1);
    await check(page, "waiting");

    const unshared = escrow.unshared[2];
    if (unshared === undefined) throw new Error("no member without shares");
    const other = await signedIn(browser, baseURL, unshared);
    await other.goto("/personal");
    await unlock(other, unshared.passphrase);
    await expect(h1(other, "Recovery through custodians")).toBeVisible();
    await check(other, "the prompt");
    await other.getByRole("button", { name: "Not now" }).click();
    await locked(other);
    await other.goto("/personal/settings");
    await expect(
      other.getByRole("region", { name: "Recovery", exact: true }),
    ).toBeVisible();
    await check(other, "the settings' Recovery section");
    await other.context().close();
  });
});

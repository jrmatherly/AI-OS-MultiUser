import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { openBackup, readKey } from "../src/standalone/backup.js";
import { keyOfRecovery } from "../src/vault/key.js";
import {
  APP_DIR,
  chooseStandalone,
  h1,
  launch,
  openVault,
  PASSPHRASE,
  unlock,
  windowAt,
} from "./app.js";
import { leaksIn } from "./proxy.js";

const KEY_SENTENCE =
  "A backup of this computer's notes can only be opened with this key. Keep it with your recovery codes. It is shown once.";
const WRONG_KEY = "The backup key does not open this file.";
const NOT_A_BACKUP = "That file is not an AIOS backup.";
const NOT_A_KEY =
  "That is not a backup key. A key has 52 characters: the letters A to Z and the digits 2 to 7, never 0 or 1.";
const NO_NOTES = "No notes on this computer";
const UNFINISHED_PAGE =
  "AIOS could not settle an earlier restore, so it starts nothing. Your earlier notes and their keys are in place or in a folder named replaced- and the date, in the app's folder. Nothing has been deleted. Choose Start again to try once more. Do not move or rename anything in that folder, and restore again only after this page is gone, or contact whoever set up this computer.";
const UNFINISHED =
  "An earlier restore has not been settled, so this one cannot begin. Nothing was changed. Choose Start again on the page about it.";
const ROLLED_BACK =
  "The restore did not finish. Your earlier notes are unchanged. Try again.";
// A key in the right form that opens nothing here.
const OTHER_KEY =
  "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567 ABCD EFGH IJKL MNOP QRST";

test.describe.configure({ mode: "serial" });

let dir: string;
let app: ElectronApplication | undefined;
let page: Page;
const install = (name: string) => join(dir, name);
let keyA = "";

async function quit() {
  await app?.close();
  app = undefined;
}

const logOf = (userData: string) =>
  readFileSync(join(userData, "logs", "app.log"), "utf8");

/** Every native open and save dialog answers `path` from now on, and is counted. */
async function answerDialogs(a: ElectronApplication, path: string) {
  await a.evaluate(({ dialog }, p) => {
    const g = globalThis as { dialogCalls?: string[] };
    g.dialogCalls = [];
    dialog.showSaveDialog = (async () => {
      g.dialogCalls?.push("save");
      return { canceled: false, filePath: p };
    }) as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => {
      g.dialogCalls?.push("open");
      return { canceled: false, filePaths: [p] };
    }) as typeof dialog.showOpenDialog;
  }, path);
}

const dialogCalls = (a: ElectronApplication) =>
  a.evaluate(() => (globalThis as { dialogCalls?: string[] }).dialogCalls);

async function openSettings(a: ElectronApplication) {
  await a.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === "Settings…")
      ?.click(),
  );
  const shell = await windowAt(a, "app://shell");
  await expect(h1(shell, "Settings")).toBeVisible();
  return shell;
}

async function backUpTo(a: ElectronApplication, file: string) {
  const shell = await openSettings(a);
  await answerDialogs(a, file);
  await shell.getByRole("button", { name: "Back up now" }).click();
  await expect(shell.getByText(`Backup saved: ${file}`)).toBeVisible({
    timeout: 60_000,
  });
}

/** Types `key` on the restore form of whatever the shell shows, and picks `file`. */
async function restoreFrom(
  a: ElectronApplication,
  shell: Page,
  key: string,
  file: string,
) {
  await answerDialogs(a, file);
  await shell.getByRole("button", { name: "Restore from a backup" }).click();
  await shell.getByLabel("Backup key").fill(key);
  await shell.getByRole("button", { name: "Choose the backup file" }).click();
}

/** First run up to the codes page: the key shown there, then the codes confirmed. */
async function setUpShowingKey(p: Page): Promise<string> {
  await p.getByLabel("New passphrase").fill(PASSPHRASE);
  await p.getByLabel("Type it again").fill(PASSPHRASE);
  await p.getByRole("button", { name: "Set up" }).click();
  const shown = p
    .getByRole("list", { name: "Recovery codes" })
    .getByRole("listitem");
  await expect(shown).toHaveCount(8, { timeout: 30_000 });
  await expect(p.getByRole("heading", { name: "Backup key" })).toBeVisible();
  await expect(p.getByText(KEY_SENTENCE)).toBeVisible();
  const key = (await p.locator("p.secret code").textContent()) ?? "";
  expect(key).toMatch(/^([A-Z2-7]{4} ){12}[A-Z2-7]{4}$/);
  await p
    .getByLabel("Type one of the codes")
    .fill((await shown.first().textContent()) ?? "");
  await p.getByRole("button", { name: "Continue" }).click();
  await expect(h1(p, "Personal")).toBeVisible();
  return key;
}

async function writeNote(p: Page, path: string, title: string, body: string) {
  await p.getByLabel("Path").fill(path);
  await p.getByLabel("Title").fill(title);
  await p.getByLabel("Body").fill(body);
  await p.getByRole("button", { name: "Save" }).click();
  await expect(h1(p, title)).toBeVisible();
}

async function personalNote(p: Page, title: string, body: string) {
  await p.goto("app://aios/personal");
  await p.getByRole("link", { name: "New note" }).click();
  await writeNote(p, `${title}.md`, title, body);
}

async function seesNote(p: Page, space: string, title: string, body: string) {
  await p.goto(`app://aios/${space}`);
  await p.getByRole("link", { name: title }).click();
  await expect(p.getByText(body)).toBeVisible();
}

const takeBackupKey = (p: Page) =>
  p.evaluate(() =>
    (
      window as unknown as {
        aiosDesktop?: { takeBackupKey(): Promise<string | null> };
      }
    ).aiosDesktop?.takeBackupKey(),
  );

const replacedIn = (userData: string) =>
  readdirSync(userData)
    .filter((n) => n.startsWith("replaced-"))
    .sort();

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-backup-"));
  mkdirSync(join(dir, "backups"));
});

test.afterAll(async () => {
  await quit();
  rmSync(dir, { recursive: true, force: true });
});

// Chromium saves Preferences through a "Preferences<uuid>.tmp" file at moments of its own choosing.
const listing = (folder: string) =>
  readdirSync(folder)
    .filter((name) => !name.endsWith(".tmp"))
    .sort();

test("the backup key is shown with the recovery codes, once", async () => {
  app = await launch(install("a"));
  page = await chooseStandalone(app);
  await expect(h1(page, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
  keyA = await setUpShowingKey(page);
  // A call from the loaded app://aios page reaches the main process, and the key is gone.
  expect(await takeBackupKey(page)).toBe(null);

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const codes = page.getByRole("region", { name: "Make new recovery codes" });
  await codes.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await codes.getByRole("button", { name: "Make new codes" }).click();
  await expect(
    codes.getByRole("heading", { name: "Save your new codes" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Backup key" })).toHaveCount(
    0,
  );
  await expect(page.getByText(keyA)).toHaveCount(0);
});

test("back up, wipe, restore", async () => {
  test.setTimeout(240_000);
  const userData = install("a");
  await personalNote(page, "A personal", "A heron by the pond.");
  await page.goto("app://aios/org/new");
  await writeNote(page, "a-team.md", "A team", "The team meets on Monday.");
  const file = join(dir, "backups", "a.aiosbackup");
  await backUpTo(app as ElectronApplication, file);
  expect(existsSync(file)).toBe(true);
  // The key and the pepper are not in the file as text.
  expect(readFileSync(file).includes(keyA.replaceAll(" ", ""))).toBe(false);

  await quit();
  rmSync(join(userData, "data"), { recursive: true });
  rmSync(join(userData, "secrets.bin"));
  app = await launch(userData);
  const shell = await windowAt(app, "app://shell");
  await expect(h1(shell, NO_NOTES)).toBeVisible({ timeout: 60_000 });
  // Nothing is made that a restore would then have to replace.
  expect(existsSync(join(userData, "data"))).toBe(false);
  expect(existsSync(join(userData, "secrets.bin"))).toBe(false);
  await restoreFrom(app, shell, keyA.toLowerCase(), file);
  page = await windowAt(app, "app://aios");
  await unlock(page);
  await seesNote(page, "personal", "A personal", "A heron by the pond.");
  await seesNote(page, "org", "A team", "The team meets on Monday.");
  expect(replacedIn(userData)).toHaveLength(0);
});

test("a restore over existing data keeps the old folder and its keys", async () => {
  const shell = await openSettings(app as ElectronApplication);
  const closed = page.waitForEvent("close");
  await restoreFrom(
    app as ElectronApplication,
    shell,
    keyA,
    join(dir, "backups", "a.aiosbackup"),
  );
  await closed;
  page = await windowAt(app as ElectronApplication, "app://aios");
  await unlock(page);
  const replaced = replacedIn(install("a"));
  expect(replaced).toHaveLength(1);
  expect(readdirSync(join(install("a"), replaced[0] as string)).sort()).toEqual(
    ["data", "secrets.bin"],
  );
  expect(existsSync(join(install("a"), "restore-pending.json"))).toBe(false);
});

test("a wrong key is refused and nothing changes", async () => {
  const before = listing(install("a"));
  const shell = await openSettings(app as ElectronApplication);
  await restoreFrom(
    app as ElectronApplication,
    shell,
    OTHER_KEY,
    join(dir, "backups", "a.aiosbackup"),
  );
  await expect(shell.getByRole("alert")).toHaveText(WRONG_KEY);
  expect(listing(install("a"))).toEqual(before);
  // The server never stopped: the same page still reads the note.
  await seesNote(page, "personal", "A personal", "A heron by the pond.");
});

test("text that is not a key is called that, and nothing changes", async () => {
  const before = listing(install("a"));
  const shell = await openSettings(app as ElectronApplication);
  await restoreFrom(
    app as ElectronApplication,
    shell,
    // A zero where the key has a letter: no key holds a 0 or a 1.
    `0${keyA.slice(1)}`,
    join(dir, "backups", "a.aiosbackup"),
  );
  await expect(shell.getByRole("alert")).toHaveText(NOT_A_KEY);
  expect(listing(install("a"))).toEqual(before);
});

test("the replaced folder still opens", async () => {
  test.setTimeout(300_000);
  await quit();
  // Install B, with a note of its own and its own key.
  app = await launch(install("b"));
  page = await chooseStandalone(app);
  await expect(h1(page, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
  const keyB = await setUpShowingKey(page);
  expect(keyB).not.toBe(keyA);
  await personalNote(page, "B personal", "B keeps bees.");
  const fileB = join(dir, "backups", "b.aiosbackup");
  await backUpTo(app, fileB);
  await quit();

  // B's backup over A.
  app = await launch(install("a"));
  const old = await windowAt(app, "app://aios");
  const closed = old.waitForEvent("close");
  await restoreFrom(app, await openSettings(app), keyB, fileB);
  await closed;
  page = await windowAt(app, "app://aios");
  await unlock(page);
  await seesNote(page, "personal", "B personal", "B keeps bees.");
  await quit();

  // A's own folder and keys, moved back by hand.
  const a = install("a");
  const newest = replacedIn(a).at(-1) as string;
  mkdirSync(join(dir, "b-in-a"));
  for (const name of ["data", "secrets.bin"]) {
    renameSync(join(a, name), join(dir, "b-in-a", name));
    renameSync(join(a, newest, name), join(a, name));
  }
  app = await launch(a);
  page = await windowAt(app, "app://aios");
  await unlock(page);
  await seesNote(page, "personal", "A personal", "A heron by the pond.");
});

test("an interrupted restore rolls back", async () => {
  test.setTimeout(240_000);
  await quit();
  const a = install("a");
  const replacedBefore = replacedIn(a);
  app = await electron.launch({
    args: [APP_DIR, `--user-data-dir=${a}`],
    env: { ...process.env, AIOS_TEST_STOP_AFTER_MOVE: "1" },
  });
  const running = app;
  const exited = new Promise<void>((r) => running.once("close", () => r()));
  await windowAt(running, "app://aios");
  await restoreFrom(
    running,
    await openSettings(running),
    keyA,
    join(dir, "backups", "a.aiosbackup"),
  );
  await exited;
  app = undefined;
  expect(logOf(a)).toContain("stopping after the move, for a test");
  // Old keys and no data: what the launch must not mistake for a first run.
  expect(existsSync(join(a, "restore-pending.json"))).toBe(true);
  expect(existsSync(join(a, "data"))).toBe(false);
  expect(existsSync(join(a, "secrets.bin"))).toBe(false);

  app = await launch(a);
  const shell = await windowAt(app, "app://shell");
  await expect(shell.getByText(ROLLED_BACK)).toBeVisible({ timeout: 60_000 });
  expect(existsSync(join(a, "restore-pending.json"))).toBe(false);
  expect(readdirSync(a).filter((n) => n.endsWith(".incoming"))).toEqual([]);
  expect(replacedIn(a)).toEqual(replacedBefore);

  // As a roll-back that stopped after taking the copies out of place leaves it:
  // the journal, the originals in their folder, the copies as .incoming.
  const stuck = "replaced-20000101-000000";
  mkdirSync(join(a, stuck));
  for (const name of ["data", "secrets.bin"])
    renameSync(join(a, name), join(a, stuck, name));
  mkdirSync(join(a, "data.incoming"));
  writeFileSync(join(a, "data.incoming", "PG_VERSION"), "a copy\n");
  writeFileSync(join(a, "secrets.bin.incoming"), "a copy");
  writeFileSync(
    join(a, "restore-pending.json"),
    JSON.stringify({
      replaced: stuck,
      moved: ["data", "secrets"],
      startedAt: new Date().toISOString(),
    }),
  );
  // Start again settles the marker first: the originals come back, and no new keys are made.
  await shell.getByRole("button", { name: "Start again" }).click();
  await expect
    .poll(() => existsSync(join(a, "restore-pending.json")))
    .toBe(false);
  expect(existsSync(join(a, stuck))).toBe(false);
  expect(readdirSync(a).filter((n) => n.endsWith(".incoming"))).toEqual([]);
  await expect(shell.getByText(ROLLED_BACK)).toBeVisible();
  await shell.getByRole("button", { name: "Start again" }).click();
  page = await windowAt(app, "app://aios");
  await unlock(page);
  await seesNote(page, "personal", "A personal", "A heron by the pond.");
});

test("no backup is written before the key has been seen", async () => {
  await quit();
  const c = install("c");
  app = await launch(c);
  page = await chooseStandalone(app);
  await expect(h1(page, "Set up your personal space")).toBeVisible({
    timeout: 60_000,
  });
  await quit();
  const folder = join(dir, "c-backups");
  mkdirSync(folder);
  const settings = JSON.parse(readFileSync(join(c, "settings.json"), "utf8"));
  writeFileSync(
    join(c, "settings.json"),
    JSON.stringify({
      ...settings,
      backupDir: folder,
      lastBackupAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    }),
  );
  app = await launch(c);
  page = await windowAt(app, "app://aios");
  await expect
    .poll(() => logOf(c).match(/automatic backup: .*/g), { timeout: 60_000 })
    .toEqual(["automatic backup: waiting until the backup key has been seen"]);
  expect(readdirSync(folder)).toEqual([]);
});

test("Back up now shows the key first", async () => {
  const running = app as ElectronApplication;
  const file = join(dir, "c-backups", "now.aiosbackup");
  const shell = await openSettings(running);
  await answerDialogs(running, file);
  await shell.getByRole("button", { name: "Back up now" }).click();
  await expect(h1(shell, "Backup key")).toBeVisible();
  await expect(shell.getByText(KEY_SENTENCE)).toBeVisible();
  expect(await dialogCalls(running)).toEqual([]);
  expect(existsSync(file)).toBe(false);
  await shell.getByRole("button", { name: "I have saved it" }).click();
  await expect(shell.getByText(`Backup saved: ${file}`)).toBeVisible({
    timeout: 60_000,
  });
  expect(await dialogCalls(running)).toEqual(["save"]);
  expect(existsSync(file)).toBe(true);
  // Seen now, on the codes page too.
  expect(await takeBackupKey(page)).toBe(null);
});

test("a text file is refused", async () => {
  const running = app as ElectronApplication;
  const text = join(dir, "notes.txt");
  writeFileSync(text, "just some notes\n");
  const before = listing(install("c"));
  // With text that is not a key either: the file is named first.
  await restoreFrom(
    running,
    await openSettings(running),
    `0${OTHER_KEY.slice(1)}`,
    text,
  );
  const shell = await windowAt(running, "app://shell");
  await expect(shell.getByRole("alert")).toHaveText(NOT_A_BACKUP);
  expect(listing(install("c"))).toEqual(before);
});

test("a journal that cannot be read blocks the start and changes nothing", async () => {
  await quit();
  const d = install("d");
  mkdirSync(d);
  writeFileSync(join(d, "settings.json"), '{ "mode": "standalone" }\n');
  writeFileSync(join(d, "restore-pending.json"), "{ not a journal");
  // Electron makes folders of its own in userData; these are the app's.
  const files = () => ({
    names: readdirSync(d).filter(
      (n) =>
        n === "data" ||
        n.startsWith("secrets.bin") ||
        n.startsWith("replaced-") ||
        n.includes("incoming") ||
        n.startsWith("restore-pending"),
    ),
    journal: readFileSync(join(d, "restore-pending.json"), "utf8"),
    settings: readFileSync(join(d, "settings.json"), "utf8"),
  });
  const before = files();
  app = await launch(d);
  let shell = await windowAt(app, "app://shell");
  await expect(shell.getByText(UNFINISHED_PAGE)).toBeVisible({
    timeout: 60_000,
  });
  await expect(
    shell.getByRole("button", { name: "Restore from a backup" }),
  ).toHaveCount(0);
  await shell.getByRole("button", { name: "Start again" }).click();
  await expect(shell.getByText(UNFINISHED_PAGE)).toBeVisible();
  // Settings still offers a restore, and it is refused before any dialog.
  shell = await openSettings(app);
  await restoreFrom(app, shell, keyA, join(dir, "backups", "a.aiosbackup"));
  await expect(shell.getByRole("alert")).toHaveText(UNFINISHED);
  expect(await dialogCalls(app)).toEqual([]);
  await quit();
  expect(files()).toEqual(before);
  expect(existsSync(join(d, "secrets.bin"))).toBe(false);
  expect(existsSync(join(d, "data"))).toBe(false);
  expect(logOf(d)).toContain("an unfinished restore could not be settled");
});

test("a restore made in connect mode leaves no sign-in that a late link could finish", async () => {
  await quit();
  const e = install("e");
  mkdirSync(e);
  // Connect mode with no saved session: the Sign in view, and nothing sent to the address.
  writeFileSync(
    join(e, "settings.json"),
    JSON.stringify({ mode: "connect", serverUrl: "http://127.0.0.1:9" }),
  );
  app = await launch(e);
  const running = app;
  const shell = await windowAt(running, "app://shell");
  await expect(h1(shell, "Sign in")).toBeVisible();
  await answerDialogs(running, join(dir, "backups", "a.aiosbackup"));
  expect(
    await shell.evaluate(
      (key) =>
        (
          window as unknown as {
            aiosShell: { restore(k: string): Promise<unknown> };
          }
        ).aiosShell.restore(key),
      keyA,
    ),
  ).toEqual({ ok: true });
  page = await windowAt(running, "app://aios");
  await unlock(page);
  const settings = JSON.parse(readFileSync(join(e, "settings.json"), "utf8"));
  expect(settings).toMatchObject({
    mode: "standalone",
    serverUrl: "http://127.0.0.1:9",
  });
  // A link now finds no connect client: by the next turn of the main process, nothing has logged it.
  await running.evaluate(async ({ app }) => {
    app.emit(
      "open-url",
      { preventDefault() {} },
      "aios:/auth/callback#token=x",
    );
    await new Promise((r) => setImmediate(r));
  });
  expect(logOf(e)).toContain("restored from a backup");
  expect(logOf(e)).not.toContain("sign-in link:");
  await seesNote(page, "personal", "A personal", "A heron by the pond.");
});

test.describe("the vault", () => {
  const VAULT_PASS = "amber falcon meadow 77";
  const NOTE = {
    path: "kept.md",
    title: "Kept",
    body: "The vault keeps the heron's secret.",
  };
  const before = () => join(dir, "backups", "before-vault.aiosbackup");
  const withVault = () => join(dir, "backups", "with-vault.aiosbackup");
  let backupKey = "";
  let vaultKey = "";

  async function makeVault(v: Page) {
    await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
    await v.getByLabel("Vault passphrase", { exact: true }).fill(VAULT_PASS);
    await v.getByLabel("Type it again").fill(VAULT_PASS);
    await v.getByRole("button", { name: "Continue" }).click();
    const key =
      (await v.locator("code").textContent({ timeout: 30_000 })) ?? "";
    await v.getByLabel("Type your vault recovery key").fill(key);
    await v.getByRole("button", { name: "Make the vault" }).click();
    await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });
    return key;
  }

  async function unlockVault(v: Page) {
    await expect(h1(v, "Unlock your vault")).toBeVisible({ timeout: 30_000 });
    await v.getByLabel("Vault passphrase", { exact: true }).fill(VAULT_PASS);
    await v.getByRole("button", { name: "Unlock", exact: true }).click();
  }

  async function recoverVault(v: Page) {
    await v.getByLabel("Type your vault recovery key").fill(vaultKey);
    await v.getByLabel("Vault passphrase", { exact: true }).fill(VAULT_PASS);
    await v.getByLabel("Type it again").fill(VAULT_PASS);
    await v.getByRole("button", { name: "Continue" }).click();
  }

  async function seesVaultNote(v: Page) {
    await v
      .getByRole("link", { name: NOTE.path, exact: true })
      .click({ timeout: 30_000 });
    await expect(v.getByText(NOTE.body)).toBeVisible();
  }

  /** A restore over this install's data from Settings, and the product window that comes back. */
  async function restoreHere(file: string) {
    const running = app as ElectronApplication;
    const closed = page.waitForEvent("close");
    await restoreFrom(running, await openSettings(running), backupKey, file);
    await closed;
    page = await windowAt(running, "app://aios");
  }

  test("a backup taken with a vault holds the ciphertext and no vault key", async () => {
    test.setTimeout(300_000);
    await quit();
    app = await launch(install("v"));
    page = await chooseStandalone(app);
    await expect(h1(page, "Set up your personal space")).toBeVisible({
      timeout: 60_000,
    });
    backupKey = await setUpShowingKey(page);
    await backUpTo(app, before());
    const v = await openVault(app);
    vaultKey = await makeVault(v);
    await v.getByRole("button", { name: "New note" }).click();
    await v.getByLabel("Path").fill(NOTE.path);
    await v.getByLabel("Title").fill(NOTE.title);
    await v.getByLabel("Body").fill(NOTE.body);
    await v.getByRole("button", { name: "Save", exact: true }).click();
    await expect(h1(v, NOTE.title)).toBeVisible({ timeout: 30_000 });
    await backUpTo(app, withVault());

    const heads = await page.evaluate(async () => {
      const r = await fetch("/api/vault/notes");
      return ((await r.json()) as { notes: { ciphertext: string }[] }).notes;
    });
    expect(heads).toHaveLength(1);
    const contents = openBackup(
      readFileSync(withVault()),
      readKey(backupKey) as Buffer,
      await app.evaluate(({ app }) => app.getVersion()),
    );
    const data = Buffer.concat([
      Buffer.from(JSON.stringify(contents.secrets)),
      gunzipSync(contents.archive),
    ]);
    for (const h of heads)
      expect(data.includes(Buffer.from(h.ciphertext, "base64"))).toBe(true);
    expect(
      leaksIn(data, {
        "the vault key": keyOfRecovery(vaultKey),
        "the vault recovery key": Buffer.from(vaultKey),
        "the vault recovery key without hyphens": Buffer.from(
          vaultKey.replaceAll("-", ""),
        ),
        "the vault passphrase": Buffer.from(VAULT_PASS),
        "the note's text": Buffer.from(NOTE.body),
      }),
    ).toEqual([]);
  });

  test("a restore into a new data folder asks for the vault recovery key", async () => {
    test.setTimeout(240_000);
    await quit();
    const w = install("w");
    mkdirSync(w);
    // As a computer whose notes are gone: offered a restore, not a first run.
    writeFileSync(
      join(w, "settings.json"),
      JSON.stringify({ mode: "standalone", notesMade: true }),
    );
    app = await launch(w);
    const shell = await windowAt(app, "app://shell");
    await expect(h1(shell, NO_NOTES)).toBeVisible({ timeout: 60_000 });
    await restoreFrom(app, shell, backupKey, withVault());
    page = await windowAt(app, "app://aios");
    const v = await openVault(app);
    await expect(h1(v, "Your vault needs its recovery key")).toBeVisible({
      timeout: 30_000,
    });
    await recoverVault(v);
    await seesVaultNote(v);
  });

  test("a restore on the same computer of a backup that holds the same vault opens with the passphrase as before", async () => {
    test.setTimeout(240_000);
    await quit();
    app = await launch(install("v"));
    page = await windowAt(app, "app://aios");
    await restoreHere(withVault());
    const v = await openVault(app);
    await unlockVault(v);
    await seesVaultNote(v);
  });

  test("a restore on the same computer of a backup made before the vault was deleted and made again refuses the key on this computer and asks for the vault recovery key", async () => {
    test.setTimeout(240_000);
    const running = app as ElectronApplication;
    let v = await windowAt(running, "app://vault");
    const closed = v.waitForEvent("close");
    await v.getByRole("button", { name: "Lock", exact: true }).click();
    await closed;
    v = await openVault(running);
    await expect(h1(v, "Unlock your vault")).toBeVisible({ timeout: 30_000 });
    await v
      .getByRole("link", { name: "I forgot the vault passphrase" })
      .click();
    await v
      .getByRole("link", { name: "I do not have the recovery key" })
      .click();
    await v.getByLabel("Type delete my vault").fill("delete my vault");
    await v.getByRole("button", { name: "Delete the vault" }).click();
    expect(await makeVault(v)).not.toBe(vaultKey);

    await restoreHere(withVault());
    v = await openVault(running);
    await unlockVault(v);
    await expect(
      v.getByText(
        "The key on this computer does not match your vault. A backup from before this vault was restored. Type the vault recovery key to go on.",
      ),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      v.getByRole("heading", { name: "Open your vault with its recovery key" }),
    ).toBeVisible();
    await recoverVault(v);
    await seesVaultNote(v);
  });

  test("a restore of a backup made before any vault existed shows the key this computer holds as one the restored notes do not know, and offers to set it aside", async () => {
    test.setTimeout(240_000);
    const running = app as ElectronApplication;
    await restoreHere(before());
    const v = await openVault(running);
    await expect(
      h1(v, "This app holds a vault key its notes do not know"),
    ).toBeVisible({ timeout: 30_000 });
    await v.getByRole("button", { name: "Set the old key aside" }).click();
    await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
  });
});

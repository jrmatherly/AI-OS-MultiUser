import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  request as httpRequest,
  type RequestListener,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, type Server } from "node:https";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { certificate } from "../../server/src/testing/certificate.js";
import {
  type FakeModel,
  startFakeModel,
} from "../../server/src/testing/model.js";
import { closeLeftover } from "../src/assistant/memory-disk.js";
import { pathOf } from "../src/assistant/program.js";
import type { AssistantState } from "../src/ipc.js";
import {
  call,
  h1,
  noViolations,
  openSettings,
  serverPid,
  setUpPersonal,
  unlock,
  windowAt,
} from "./app.js";
import {
  claudesOf,
  disksOf,
  fakeAnthropic,
  KEY,
  listeningOn,
  placeClaude,
  relaunched,
} from "./assistant-mac.js";
import { start } from "./connect-helpers.js";

const SWITCH = "Use the assistant on this Mac";
const LOCAL_ONLY =
  "Your notes stay on this computer. Nothing is sent to a server.";
const REACHES =
  "Your notes are kept on this computer. When you ask the assistant, what it reads goes to Anthropic.";
const DOWNLOADS =
  "Turning it on downloads Claude Code from Anthropic, about 180 MB, and uses about 400 MB on this Mac.";
const KEPT = "A key is kept. Leave this empty to use it, or type another one.";
const REFUSED = "Anthropic did not accept this key.";
const UNREACHABLE =
  "The key could not be checked. Look at your connection and try again.";
const NOT_STORED =
  "This Mac's secure storage did not take the key, so nothing was changed.";
const RESTART = "Save your notes, then restart AIOS to finish.";
const FAILED =
  "The assistant is not running. Your notes are not affected. The log says where it stopped.";
const BAD_LIMIT = "Type an amount from 0 to 1 million, or choose No limit.";
/** Before a first turn-on, as the app says it. */
const OFF: AssistantState = {
  kind: "off",
  model: "claude-sonnet-5-6",
  hasKey: false,
  hasProgram: false,
  needsLimit: true,
};
const BUSY_KEY = "sk-ant-busy";
const SLOW_KEY = "sk-ant-slow";

test.describe.configure({ mode: "serial" });
test.skip(
  process.platform !== "darwin" || process.arch !== "arm64",
  "the assistant is on an Apple Silicon Mac alone",
);

let dir: string;
let folder: string;
let app: ElectronApplication | undefined;
let shell: Page;
/** The notes window. */
let page: Page;
let anthropic: Awaited<ReturnType<typeof fakeAnthropic>>;
let model: FakeModel;
let front: Server;
/** The keys that were checked. */
const checked: unknown[] = [];
/** Answers the check of SLOW_KEY. */
let answerSlow = () => {};
/** The download under way, or none when it is to fail. */
let slowDownload = true;
let download: ServerResponse | undefined;

const answer: RequestListener = (req, res) => {
  if (req.url === "/none.tgz") {
    if (!slowDownload) res.writeHead(404).end();
    else {
      download = res;
      res.writeHead(200).write(Buffer.alloc(3_500_000));
    }
    return;
  }
  const key = req.headers["x-api-key"];
  checked.push(key);
  if (key === SLOW_KEY) answerSlow = () => res.writeHead(401).end("{}");
  else
    res.writeHead(key === KEY ? 200 : key === BUSY_KEY ? 500 : 401).end("{}");
};

const running = () => app as ElectronApplication;
const saved = () =>
  JSON.parse(readFileSync(join(folder, "settings.json"), "utf8"));
const box = () => shell.locator("#assistant");
const heading = () => shell.getByRole("heading", { name: "Assistant" });
const toggle = () => shell.getByRole("switch", { name: SWITCH });
const key = () => shell.getByLabel("Anthropic API key");
const models = () => shell.getByRole("combobox", { name: "Model" });
const limit = () => shell.getByLabel("Spending limit, in dollars a month");
const noLimit = () => shell.getByRole("checkbox", { name: "No limit" });
const press = (name: string) => box().getByRole("button", { name }).click();
const alerts = () => box().getByRole("alert");

async function quit() {
  await app?.close();
  app = undefined;
}

/** Starts the app and opens its settings once the start is over. */
async function open() {
  app = await start(folder);
  const product = await windowAt(app, "app://aios");
  shell = await openSettings(app);
  return product;
}

/** "Restart AIOS": the test plays the start that follows. */
async function restart() {
  const before = relaunched(folder);
  const closed = running().waitForEvent("close");
  await press("Restart AIOS").catch(() => {});
  await closed;
  app = undefined;
  expect(relaunched(folder)).toBe(before + 1);
}

/** Tells the page what the app would, at a moment the test picks. */
const tell = (state: AssistantState) =>
  running().evaluate(({ BrowserWindow }, s) => {
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().startsWith("app://shell/"))
      ?.webContents.send("shell:assistant-changed", s);
  }, state);

const width = (px: number) =>
  running().evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows().find((x) =>
      x.webContents.getURL().startsWith("app://shell/"),
    );
    win?.setContentSize(w, 640);
    return win?.getMinimumSize()[0];
  }, px);

/** For the owner to look at, when AIOS_SCREENSHOTS names a folder. */
async function shot(name: string) {
  const into = process.env.AIOS_SCREENSHOTS;
  if (into === undefined) return;
  mkdirSync(into, { recursive: true });
  await shell.emulateMedia({ colorScheme: "light" });
  await shell.screenshot({ path: join(into, `${name}.png`), fullPage: true });
  await shell.emulateMedia({ colorScheme: null });
}

/** The field that `alert` is tied to, and that says it is wrong. */
async function tiedTo(field: ReturnType<typeof key>, text: string) {
  await expect(alerts()).toHaveText([text]);
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(new RegExp(`^${text}`));
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-mac-assistant-"));
  folder = join(dir, "user-data");
  mkdirSync(folder);
  folder = realpathSync(folder);
  writeFileSync(join(folder, "settings.json"), '{"mode":"standalone"}');
  anthropic = await fakeAnthropic(answer);
  model = await startFakeModel([]);
  const tls = certificate(dir, "model");
  // The server takes an https address alone, and the fake model speaks http.
  front = createHttpsServer(
    { cert: readFileSync(tls.cert), key: readFileSync(tls.key) },
    (req, res) => {
      const { method, headers } = req;
      const to = httpRequest(
        `${model.url}${req.url}`,
        { method, headers },
        (back) => {
          res.writeHead(back.statusCode ?? 502, back.headers);
          back.pipe(res);
        },
      );
      to.on("error", () => res.destroy());
      req.pipe(to);
    },
  );
  await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
  const { port } = front.address() as AddressInfo;
  // In place before any launch: no question of these tests may reach Anthropic.
  process.env.AIOS_TEST_MODEL_URL = `https://localhost:${port}`;
  process.env.AIOS_TEST_MODEL_CA = tls.cert;
});

test.afterAll(async () => {
  await quit();
  anthropic?.close();
  front?.closeAllConnections();
  front?.close();
  await model?.close();
  for (const name of ["MODEL_URL", "MODEL_CA", "METER_PORT"])
    delete process.env[`AIOS_TEST_${name}`];
  if (dir === undefined) return;
  // Left by an app that a test killed and nothing started again.
  if (folder !== undefined && disksOf(folder) > 0)
    await closeLeftover(
      join(folder, "assistant", "memory"),
      pathOf(join(folder, "assistant")),
    );
  rmSync(dir, { recursive: true, force: true });
});

test("without the preview line the settings page has nothing of it", async () => {
  const product = await open();
  await setUpPersonal(product);
  await expect(shell.getByRole("heading", { name: "AI apps" })).toBeVisible();
  // Asked after the page's own question, so the page has had its answer.
  await call(shell, "assistant");
  await expect(box()).toBeEmpty();
  await expect(heading()).toHaveCount(0);
  await expect(shell.getByText(LOCAL_ONLY)).toBeVisible();
  // As narrow as the notes window goes.
  expect(await width(560)).toBe(390);
  await quit();
  writeFileSync(
    join(folder, "settings.json"),
    JSON.stringify({ ...saved(), assistantPreview: true }),
  );
});

test("off, it says what is needed, and the page itself refuses a missing key and a wrong limit", async () => {
  await open();
  await expect(heading()).toBeVisible();
  await expect(
    box().getByText(
      "Ask questions about your notes. You need your own Anthropic API key, and Anthropic charges you for what you use.",
    ),
  ).toBeVisible();
  await expect(box().getByText(DOWNLOADS)).toBeVisible();
  await expect(shell.getByText(LOCAL_ONLY)).toBeVisible();
  await expect(toggle()).not.toBeChecked();
  await expect(key()).toHaveAttribute("type", "password");
  await expect(key()).toHaveAttribute("autocomplete", "off");
  await expect(key()).toHaveAccessibleDescription(
    "Kept in this Mac's secure storage. It is not in the backups AIOS makes.",
  );
  await expect(models().locator("option")).toHaveText([
    "Claude Sonnet 5.6",
    "Claude Haiku 5.5",
    "Claude Opus 5.6",
  ]);
  await expect(models()).toHaveValue("claude-sonnet-5-6");
  await expect(limit()).toHaveValue("20");
  await expect(limit()).toHaveAccessibleDescription(
    "AIOS stops at this limit. You can also set one in your Anthropic account.",
  );
  await expect(noLimit()).not.toBeChecked();
  expect((await noLimit().boundingBox())?.width).toBeLessThan(30);
  await expect(box().getByRole("button")).toHaveCount(0);
  await noViolations(shell, "off");
  await shot("off");

  await toggle().click();
  await tiedTo(key(), "Type your Anthropic API key.");
  await expect(key()).toBeFocused();
  await key().fill(KEY);
  // An empty limit is no limit of 0.
  for (const bad of ["", " ", "abc", "-1", "1000001", "0x10", "1e3"]) {
    await limit().fill(bad);
    await toggle().click();
    await tiedTo(limit(), BAD_LIMIT);
    await expect(limit()).toBeFocused();
    await expect(key()).toHaveValue(KEY);
  }
  expect(checked).toEqual([]);
});

test("a key that is refused or cannot be checked is said at its field, and the model and the limit stay", async () => {
  await models().selectOption("claude-opus-5-6");
  await limit().fill("35");
  for (const [typed, text] of [
    ["sk-ant-wrong", REFUSED],
    [BUSY_KEY, UNREACHABLE],
  ] as const) {
    await key().fill(typed);
    await toggle().click();
    await tiedTo(key(), text);
    await expect(key()).toHaveValue("");
    await expect(models()).toHaveValue("claude-opus-5-6");
    await expect(limit()).toHaveValue("35");
    await expect(toggle()).toBeFocused();
    await expect(toggle()).not.toBeChecked();
    if (text === REFUSED) await shot("off-refused");
  }
  expect(checked).toEqual(["sk-ant-wrong", BUSY_KEY]);
  await expect(box().getByText(KEPT)).toHaveCount(0);
});

test("while a key is checked the page says so and a second press does nothing, whichever news comes first", async () => {
  checked.length = 0;
  await key().fill(SLOW_KEY);
  await toggle().click();
  await expect(box().getByRole("status")).toHaveText(
    "Checking the key with Anthropic.",
  );
  await expect(key()).toHaveValue("");
  await expect(alerts()).toHaveCount(0);
  await expect.poll(() => checked).toEqual([SLOW_KEY]);
  await expect(toggle()).toHaveAttribute("aria-disabled", "true");
  await key().fill("sk-ant-second");
  // Not a click, which Playwright holds back while the switch says that it is disabled.
  await toggle().press("Space");
  await shot("off-checking");
  // The app's own news ahead of its answer.
  await tell({ ...OFF, hasKey: true });
  await expect(box().getByText(KEPT)).toBeVisible();
  await expect(toggle()).toBeFocused();
  await expect(models()).toHaveValue("claude-opus-5-6");
  await expect(limit()).toHaveValue("35");
  await expect(key()).toHaveValue("sk-ant-second");
  await expect(alerts()).toHaveCount(0);
  answerSlow();
  await tiedTo(key(), REFUSED);
  await expect(box().getByRole("status")).toHaveText("");
  // And behind it.
  await tell(OFF);
  await expect(box().getByText(KEPT)).toHaveCount(0);
  await tiedTo(key(), REFUSED);
  await expect(models()).toHaveValue("claude-opus-5-6");
  await expect(limit()).toHaveValue("35");
  await expect(toggle()).toBeFocused();
  expect(checked).toEqual([SLOW_KEY]);
  // The same news again is not said again.
  const said = await alerts().elementHandle();
  await tell(OFF);
  await shell.waitForTimeout(300);
  expect(await said?.evaluate((e) => e.isConnected)).toBe(true);

  // Focus outside the box is left alone.
  const back = shell.getByRole("button", { name: "Back", exact: true });
  await back.focus();
  await tell({ ...OFF, hasKey: true });
  await expect(box().getByText(KEPT)).toBeVisible();
  await expect(back).toBeFocused();
});

test("a key that the secure storage does not take is said once", async () => {
  const blocked = join(folder, "secrets.bin.tmp");
  mkdirSync(blocked);
  await key().fill(KEY);
  await toggle().click();
  await tiedTo(key(), NOT_STORED);
  // The state says it as well as the answer.
  await expect
    .poll(() => call(shell, "assistant"))
    .toMatchObject({ failed: "not-stored" });
  await tiedTo(key(), NOT_STORED);
  rmSync(blocked, { recursive: true });
});

test("a download shows how far it is, keeps the focus on its button, and can be stopped", async () => {
  await key().fill(KEY);
  await toggle().click();
  const seen = shell.locator("#assistant-progress");
  await expect(seen).toHaveText("Downloading: 3 of 181 MB.");
  await expect(heading()).toBeFocused();
  await expect(toggle()).toHaveCount(0);
  await expect(shell.getByText(LOCAL_ONLY)).toBeVisible();
  await noViolations(shell, "downloading");
  await shot("downloading");
  const stop = box().getByRole("button", { name: "Stop the download" });
  await stop.focus();
  const button = await stop.elementHandle();
  download?.write(Buffer.alloc(3_000_000));
  await expect(seen).toHaveText("Downloading: 6 of 181 MB.");
  await expect(stop).toBeFocused();
  // The same button and not another in its place, which a screen reader would read again.
  expect(await button?.evaluate((e) => e.isConnected)).toBe(true);
  await shell.keyboard.press("Enter");
  await expect(toggle()).not.toBeChecked();
  await expect(heading()).toBeFocused();
  await expect(alerts()).toHaveCount(0);
  // The key passed its check, so it is kept, and the choices are still there for the next try.
  await expect(box().getByText(KEPT)).toBeVisible();
  await expect(models()).toHaveValue("claude-opus-5-6");
  await expect(limit()).toHaveValue("35");
});

test("a screen reader hears of the download at most every ten seconds", async () => {
  const heard = box().getByRole("status");
  const seen = shell.locator("#assistant-progress");
  const at = async (done: number) => {
    await tell({ kind: "downloading", done: done * 1e6, total: 181e6 });
    await expect(seen).toHaveText(`Downloading: ${done} of 181 MB.`);
  };
  // The page's clock stands still but where the test moves it.
  await shell.clock.install({ time: 0 });
  await shell.clock.pauseAt(1_000);
  await at(1);
  await expect(heard).toHaveText("Downloading: 1 of 181 MB.");
  await shell.clock.runFor(9_999);
  await at(2);
  await expect(heard).toHaveText("Downloading: 1 of 181 MB.");
  await shell.clock.runFor(1);
  await at(3);
  await expect(heard).toHaveText("Downloading: 3 of 181 MB.");
  await at(4);
  await expect(heard).toHaveText("Downloading: 3 of 181 MB.");
  await shell.clock.resume();
});

test("each way a download fails has its sentence, and the kept key needs no typing", async () => {
  for (const [failed, text] of [
    [
      "space",
      "There is not enough space on this Mac. The assistant needs about 1 GB free while it is set up.",
    ],
    [
      "check",
      "The download is not what Anthropic published, so AIOS did not keep it. Try again later.",
    ],
  ] as const) {
    await tell({ ...OFF, hasKey: true, failed });
    await expect(alerts()).toHaveText([text]);
    await expect(key()).not.toHaveAttribute("aria-invalid");
  }
  slowDownload = false;
  checked.length = 0;
  await toggle().click();
  await expect(alerts()).toHaveText([
    "The download did not finish. Try again.",
  ]);
  expect(checked).toEqual([KEY]);
  await shot("off-download-failed");

  // A new try does not say again how the last one ended.
  await key().fill(SLOW_KEY);
  await toggle().click();
  await expect(box().getByRole("status")).toHaveText(
    "Checking the key with Anthropic.",
  );
  await expect(alerts()).toHaveCount(0);
  await expect.poll(() => checked).toEqual([KEY, SLOW_KEY]);
  answerSlow();
  await tiedTo(key(), REFUSED);
});

test("the key can be forgotten, and Claude Code removed, and what did not work is said and logged", async () => {
  const blocked = join(folder, "secrets.bin.tmp");
  mkdirSync(blocked);
  await press("Forget the key");
  await expect(shell.getByRole("alert")).toHaveText([
    "That did not work. The log says why.",
  ]);
  expect(readFileSync(join(folder, "logs", "app.log"), "utf8")).toContain(
    "shell:forget-model-key did not work: ERR_FS_EISDIR",
  );
  rmSync(blocked, { recursive: true });
  await press("Forget the key");
  await expect(box().getByText(KEPT)).toHaveCount(0);
  await expect(
    box().getByRole("button", { name: "Forget the key" }),
  ).toHaveCount(0);
  await expect(heading()).toBeFocused();
  await toggle().click();
  await tiedTo(key(), "Type your Anthropic API key.");

  const claude = placeClaude(folder);
  shell = await openSettings(running());
  await expect(box().getByText(DOWNLOADS)).toHaveCount(0);
  const remove = box().getByRole("button", { name: "Remove Claude Code" });
  await expect(remove).toHaveAccessibleDescription(
    "Frees about 400 MB. Your notes and your key stay.",
  );
  const kept = join(folder, "assistant");
  chmodSync(kept, 0o500);
  chmodSync(join(claude, ".."), 0o500);
  try {
    await remove.click();
    await expect(alerts()).toHaveText([
      "Claude Code was not removed. The log says why.",
    ]);
    await expect(remove).toBeFocused();
  } finally {
    chmodSync(kept, 0o700);
    chmodSync(join(claude, ".."), 0o700);
  }
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(box().getByText(DOWNLOADS)).toBeVisible();
  await expect(alerts()).toHaveCount(0);
  expect(existsSync(claude)).toBe(false);
});

test("the answer to the page's first question does not replace later news", async () => {
  await running().evaluate(({ ipcMain }) => {
    const g = globalThis as { late?: () => void };
    ipcMain.removeHandler("shell:assistant");
    ipcMain.handle(
      "shell:assistant",
      () =>
        new Promise((done) => {
          g.late = () => done({ kind: "hidden" });
        }),
    );
  });
  shell = await openSettings(running());
  await expect(box()).toBeEmpty();
  await tell({ kind: "restart", to: "on" });
  await expect(box().getByText(RESTART)).toBeVisible();
  await running().evaluate(() =>
    (globalThis as { late?: () => void }).late?.(),
  );
  // Long enough for the late answer to be drawn, had it been taken.
  await shell.waitForTimeout(300);
  await expect(box().getByText(RESTART)).toBeVisible();
  await quit();
  placeClaude(folder);
});

test("by keyboard alone, in the narrowest window, a person turns it on", async () => {
  await open();
  await expect(toggle()).toBeVisible();
  await width(390);
  await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(390);
  const fits = () =>
    shell.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement;
      return scrollWidth <= clientWidth;
    });
  expect(await fits()).toBe(true);
  const tabTo = async (to: ReturnType<typeof key>) => {
    for (let i = 0; i < 30; i++) {
      if (await to.evaluate((e) => e === document.activeElement)) break;
      await shell.keyboard.press("Tab");
    }
    await expect(to).toBeFocused();
    expect(await to.evaluate((e) => getComputedStyle(e).outlineStyle)).not.toBe(
      "none",
    );
  };
  await shell.locator("h1").focus();
  await tabTo(key());
  await shell.keyboard.type(KEY);
  await tabTo(models());
  await shell.keyboard.type("Claude O");
  await expect(models()).toHaveValue("claude-opus-5-6");
  await tabTo(limit());
  await shell.keyboard.type("12.50");
  await tabTo(noLimit());
  await shell.keyboard.press("Space");
  await expect(noLimit()).toBeChecked();
  await expect(limit()).toBeDisabled();
  await shell.keyboard.press("Space");
  await expect(limit()).toBeEnabled();
  await expect(limit()).toHaveValue("12.50");
  await tabTo(toggle());
  await shell.keyboard.press("Space");
  await expect(box().getByText(RESTART)).toBeVisible();
  await expect(heading()).toBeFocused();
  await expect(toggle()).toHaveCount(0);
  await expect(shell.getByText(REACHES)).toBeVisible();
  await expect(shell.getByText(LOCAL_ONLY)).toHaveCount(0);
  expect(await fits()).toBe(true);
  expect(saved().assistant).toEqual({
    enabled: true,
    model: "claude-opus-5-6",
    newLimit: 12.5,
  });
  await noViolations(shell, "restart");
  await width(560);
  await shot("restart");

  const before = relaunched(folder);
  await tabTo(box().getByRole("button", { name: "Restart AIOS" }));
  const closed = running().waitForEvent("close");
  await shell.keyboard.press("Enter").catch(() => {});
  await closed;
  app = undefined;
  expect(relaunched(folder)).toBe(before + 1);
});

test("on, it names its one port, and a question is answered with the person's key", async () => {
  const product = await open();
  await expect(toggle()).toBeChecked();
  const text = await box().locator("p").first().textContent();
  const port =
    /^The assistant is on\. It uses port (\d+) on this Mac\. Only programs on this Mac can reach it, and it refuses requests without AIOS's key\.$/.exec(
      text ?? "",
    )?.[1];
  expect(port).toBeDefined();
  expect((await listeningOn(running(), folder)).sort()).toEqual([
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
  ]);
  await expect(shell.getByText(REACHES)).toBeVisible();
  await expect(models()).toHaveValue("claude-opus-5-6");
  await expect(limit()).toHaveCount(0);
  await expect(noLimit()).toHaveCount(0);
  await noViolations(shell, "on");
  await shot("on");
  await width(390);
  await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(390);
  expect(
    await shell.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  await product
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Assistant" })
    .click();
  await expect(h1(product, "Assistant")).toBeVisible();
  model.script([{ text: "There is one note about herons." }]);
  await product.getByLabel("Ask the assistant").fill("What do I have?");
  await product.getByRole("button", { name: "Send" }).click();
  await expect(
    product
      .getByRole("log", { name: "Conversation" })
      .getByText("There is one note about herons."),
  ).toBeVisible({ timeout: 60_000 });
  expect(model.requests).toHaveLength(1);
  expect(model.requests[0]?.headers["x-api-key"]).toBe(KEY);
  expect(model.requests[0]?.body.model).toBe("claude-opus-5-6");
  page = product;
});

test("a refused key and an empty account are said in the answer", async () => {
  const log = page.getByRole("log", { name: "Conversation" });
  for (const [status, text] of [
    [401, "Anthropic refused your key. Check it in AIOS's settings."],
    [
      402,
      "Your Anthropic account has no credit left, or has reached a limit of its own. Look at your account with Anthropic.",
    ],
  ] as const) {
    model.script([{ status }]);
    await page.getByLabel("Ask the assistant").fill("And now?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(log.getByRole("alert").filter({ hasText: text })).toBeVisible({
      timeout: 60_000,
    });
  }
});

test("the assistant's pages speak to one person, who changes their one limit", async () => {
  const others =
    /administrator|your organization|the organization|\bowner|everyone|nobody|other people/i;
  const main = page.getByRole("main");
  const go = async (name: string) => {
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name, exact: true })
      .click();
    await expect(h1(page, name)).toBeVisible();
  };
  const shots = process.env.AIOS_SCREENSHOTS;
  for (const name of ["Assistant", "Skills", "Usage"]) {
    await go(name);
    // Its own request has been answered.
    if (name === "Assistant")
      await expect(main.getByText(/^You have used /)).toBeVisible();
    if (name === "Skills")
      await expect(main.getByRole("link").first()).toBeVisible();
    if (name === "Usage")
      await expect(
        main.getByText("Your limit is $12.50 a month."),
      ).toBeVisible();
    // Without a skill's own description: "onboard-organization" is about one.
    const ours = await main.evaluate((e) => {
      const copy = e.cloneNode(true) as HTMLElement;
      for (const p of copy.querySelectorAll("p.value")) p.remove();
      return copy.textContent;
    });
    expect(ours).not.toMatch(others);
    if (shots !== undefined)
      await page.screenshot({
        path: join(shots, `page-${name.toLowerCase()}.png`),
        fullPage: true,
      });
  }
  await expect(main.getByRole("table")).toHaveCount(1);
  await main.getByLabel("Your limit, in dollars a month").fill("30");
  await main
    .locator("form")
    .filter({ hasText: "Your limit, in dollars a month" })
    .getByRole("button", { name: "Save" })
    .click();
  await expect(main.getByText("Your limit is now $30.00.")).toBeVisible();
  await expect(main.getByText("Your limit is $30.00 a month.")).toBeVisible();

  await go("Skills");
  await main.getByRole("link").first().click();
  await expect(
    main.getByRole("heading", { level: 1, name: /^Version / }),
  ).toBeVisible();
  // The skill's own text may name anyone.
  await expect(
    main.getByText(
      "If you approve it, the assistant follows this whenever it uses the skill.",
    ),
  ).toBeVisible();
});

test("on, a refused new key changes nothing, and a new model waits for a restart", async () => {
  await models().selectOption("claude-haiku-5-5");
  await key().fill("sk-ant-wrong");
  await press("Save");
  await tiedTo(key(), REFUSED);
  await expect(toggle()).toBeChecked();
  await expect(models()).toHaveValue("claude-haiku-5-5");
  expect(saved().assistant.model).toBe("claude-opus-5-6");
  checked.length = 0;
  await press("Save");
  await expect(box().getByText(RESTART)).toBeVisible();
  expect(checked).toEqual([KEY]);
  expect(saved().assistant).toEqual({
    enabled: true,
    model: "claude-haiku-5-5",
  });
  await restart();
});

test("when its port is taken it says that it is not running, and can be turned off", async () => {
  const holder = createServer((socket) => socket.destroy());
  await new Promise<void>((r) => holder.listen(0, "127.0.0.1", r));
  process.env.AIOS_TEST_METER_PORT = String(
    (holder.address() as AddressInfo).port,
  );
  try {
    await open();
    await expect(box().getByText(FAILED)).toBeVisible();
  } finally {
    delete process.env.AIOS_TEST_METER_PORT;
    holder.close();
  }
  await expect(toggle()).toBeChecked();
  await expect(models()).toHaveValue("claude-haiku-5-5");
  await expect(shell.getByText(REACHES)).toBeVisible();
  await noViolations(shell, "failed");
  await shot("failed");
  // A new key whose download then failed.
  await tell({
    kind: "failed",
    model: "claude-haiku-5-5",
    failed: "download",
  });
  await expect(alerts()).toHaveText([
    "The download did not finish. Try again.",
  ]);
  await restart();

  await open();
  await expect(box().getByText(/^The assistant is on\./)).toBeVisible();
  await expect(models()).toHaveValue("claude-haiku-5-5");
  await toggle().click();
  await expect(box().getByText(RESTART)).toBeVisible();
  await expect(toggle()).toHaveCount(0);
  await restart();
});

test("off again, no port is open, and turning it on asks for no limit", async () => {
  await open();
  await expect(toggle()).not.toBeChecked();
  await expect(shell.getByText(LOCAL_ONLY)).toBeVisible();
  await expect(box().getByText(KEPT)).toBeVisible();
  await expect(limit()).toHaveCount(0);
  expect(await listeningOn(running(), folder)).toEqual([]);
  await shot("off-again");
  // With the key it has, and the limit that is already set.
  await toggle().click();
  await expect(box().getByText(RESTART)).toBeVisible();
  expect(saved().assistant).toEqual({
    enabled: true,
    model: "claude-haiku-5-5",
  });
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The files under the app's folder that hold `word`, the disk in memory included. */
const holding = (word: string): string[] => {
  try {
    return search(word);
  } catch (e) {
    // A folder that the running app removed during the walk.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return holding(word);
    throw e;
  }
};
const search = (word: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      try {
        return readFileSync(file).includes(word);
      } catch (e) {
        // The app that runs removes files of its own meanwhile.
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw e;
      }
    })
    .map((file) => relative(folder, file));

test("an app that is killed during an answer takes Claude Code with it, and the next launch leaves no text of the note", async () => {
  test.setTimeout(240_000);
  const memory = join(folder, "assistant", "memory");
  const word = `heron${randomBytes(8).toString("hex")}`;
  await restart();
  const product = await open();
  await expect(box().getByText(/^The assistant is on\./)).toBeVisible();
  await unlock(product);
  const id = await product.evaluate(async (body) => {
    const r = await fetch("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "personal",
        path: "killed/birds.md",
        title: "Birds",
        body,
      }),
    });
    return ((await r.json()) as { id: string }).id;
  }, `By the pond: ${word}.`);
  await product
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Assistant" })
    .click();
  const personal = product.getByRole("checkbox", {
    name: "Use my personal notes",
  });
  await personal.click();
  await product
    .getByRole("button", { name: "Let the assistant read my personal notes" })
    .click();
  await expect(personal).toBeChecked();
  // Nothing has written the note's text down before the assistant reads it.
  expect(holding(word)).toEqual([]);

  model.script([
    { tool: "mcp__notes__read_personal_note", input: { id } },
    { hang: true },
  ]);
  await product.getByLabel("Ask the assistant").fill("What is by the pond?");
  await product.getByRole("button", { name: "Send" }).click();
  // The second request carries the note, and its answer never ends.
  await expect.poll(() => model.open(), { timeout: 60_000 }).toBe(1);
  expect(model.requests).toHaveLength(2);
  expect(JSON.stringify(model.requests[1]?.body.messages)).toContain(word);

  const onDiskAlone = async () => {
    await expect.poll(() => holding(word)).not.toEqual([]);
    for (const file of holding(word))
      expect(file).toMatch(/^assistant\/memory\//);
  };
  await onDiskAlone();
  const claudes = claudesOf(folder);
  expect(claudes).toHaveLength(1);
  expect(disksOf(folder)).toBe(1);
  const made = statSync(memory).birthtimeMs;
  const server = (await serverPid(running())) as number;
  expect(alive(server)).toBe(true);

  const closed = running().waitForEvent("close");
  process.kill(running().process().pid as number, "SIGKILL");
  await closed;
  app = undefined;
  await expect
    .poll(() => [alive(server), claudesOf(folder)], { timeout: 10_000 })
    .toEqual([false, []]);
  // The disk outlives the app, so the text is there until the next launch.
  expect(disksOf(folder)).toBe(1);
  await onDiskAlone();

  await unlock(await open());
  await expect(box().getByText(/^The assistant is on\./)).toBeVisible();
  expect(holding(word)).toEqual([]);
  expect(claudesOf(folder)).toEqual([]);
  expect(disksOf(folder)).toBe(1);
  expect(statSync(memory).birthtimeMs).toBeGreaterThan(made);
});

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  chromium,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { type SeedInfo, seed } from "../../web/e2e/seed.js";
import { chooseStandalone, h1, launch, windowAt } from "./app.js";
import {
  signedInContext,
  signInThroughBrowser,
  start,
} from "./connect-helpers.js";
import { startServer } from "./server.js";

// The page's words, from apps/web/src/copy.ts.
const ASK = "Ask the assistant";
const READ_A_NOTE = "It read a note.";
const STOPPED = "This answer was stopped.";

test.describe.configure({ mode: "serial" });

let dir: string;
let info: SeedInfo;
let server: Awaited<ReturnType<typeof startServer>>;
let browser: Browser;
let app: ElectronApplication | undefined;
let page: Page;

const transcript = () => page.getByRole("log", { name: "Conversation" });

// The scripted server runs the SDK's bundled claude, which claudeBinary resolves without
// Windows' .exe. Windows meets the assistant only through an organization's server.
const noLocalClaude = process.platform === "win32";

async function ask(prompt: string) {
  await page.getByLabel(ASK).fill(prompt);
  await page.getByRole("button", { name: "Send" }).click();
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-assistant-"));
  const serverDir = join(dir, "server");
  mkdirSync(serverDir);
  info = await seed(serverDir);
  if (!noLocalClaude)
    server = await startServer(serverDir, { assistant: true });
  browser = await chromium.launch();
});

test.afterAll(async () => {
  await app?.close();
  await browser?.close();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("connected, an answer arrives as it is written", async () => {
  test.skip(noLocalClaude, "no scripted assistant server on Windows");
  app = await start(join(dir, "user-data"));
  const shell = await windowAt(app, "app://shell");
  await shell
    .getByRole("button", { name: "Connect to my organization's server" })
    .click();
  await shell.getByLabel("Server address").fill(server.url);
  await shell.getByRole("button", { name: "Connect" }).click();
  await expect(h1(shell, "Sign in")).toBeVisible();
  const alice = await signedInContext(browser, server.url, info.users.alice);
  page = await signInThroughBrowser(app, shell, alice, server.url);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Assistant" })
    .click();
  await expect(h1(page, "Assistant")).toBeVisible();

  await server.script([
    { tool: "mcp__notes__read_note", input: { id: info.orgNoteId } },
    { text: "It is the seeded note.", delayMs: 3000 },
  ]);
  await ask("Which note is about the organization?");
  await expect(transcript().getByText(READ_A_NOTE)).toBeVisible({
    timeout: 30_000,
  });
  const toolShown = Date.now();
  await expect(transcript().getByText("It is the seeded note.")).toBeVisible({
    timeout: 30_000,
  });
  // Held back until the end, the tool line and the answer would show together.
  expect(Date.now() - toolShown).toBeGreaterThanOrEqual(2000);
});

test("connected, Stop ends an answer", async () => {
  test.skip(noLocalClaude, "no scripted assistant server on Windows");
  await server.script([{ hang: true }]);
  await ask("Never mind");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(
    transcript().getByRole("alert").filter({ hasText: STOPPED }),
  ).toBeVisible();
  await app?.close();
  app = undefined;
});

test("on this computer only, there is no Assistant entry", async () => {
  app = await launch(join(dir, "standalone-data"));
  const product = await chooseStandalone(app);
  const nav = product.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Audit log" })).toBeVisible({
    timeout: 60_000,
  });
  // Asked after the page's own read, so the entry has had its answer.
  expect(
    await product.evaluate(async () => (await fetch("/api/assistant")).status),
  ).toBe(404);
  await expect(nav.getByRole("link", { name: "Assistant" })).toHaveCount(0);
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { descendants, listening } from "../scripts/check-packaged.mjs";

const ACCOUNT = {
  email: "owner@example.com",
  password: "desktop-e2e-password-1",
};
const MiB = 1024 * 1024;

test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "aios-e2e-"));
  app = await electron.launch({
    args: [
      join(import.meta.dirname, ".."),
      `--user-data-dir=${join(dir, "user-data")}`,
      "--mode=standalone",
    ],
    env: { ...process.env, AIOS_E2E_ACCOUNT: JSON.stringify(ACCOUNT) },
  });
  page = await app.firstWindow();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible({
    timeout: 60_000,
  });
});

test.afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A stored zip of `size` bytes: padding, then one Markdown note, then the directory the server reads from the end. */
function zipOf(size: number): Buffer {
  const name = Buffer.from("note.md");
  const body = Buffer.from("# Imported\n\nWhole.\n");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(body), 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc32(body), 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + name.length, 12);
  const rest =
    local.length + name.length + body.length + central.length + name.length;
  const padding = size - rest - eocd.length;
  central.writeUInt32LE(padding, 42);
  eocd.writeUInt32LE(padding + local.length + name.length + body.length, 16);
  return Buffer.concat([
    Buffer.alloc(padding, 0x61),
    local,
    name,
    body,
    central,
    name,
    eocd,
  ]);
}

test("the window loads the web UI from app://aios", async () => {
  expect(
    await page.evaluate(() => ({
      origin: location.origin,
      secure: isSecureContext,
    })),
  ).toEqual({ origin: "app://aios", secure: true });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
});

test("the page cannot see a cookie", async () => {
  expect(
    await page.evaluate(async (account) => {
      const signIn = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(account),
      });
      const me = await fetch("/api/me");
      return {
        signIn: signIn.status,
        cookie: document.cookie,
        me: me.status,
      };
    }, ACCOUNT),
  ).toEqual({ signIn: 200, cookie: "", me: 200 });
});

test("the page has no Node", async () => {
  expect(await page.evaluate(() => [typeof require, typeof process])).toEqual([
    "undefined",
    "undefined",
  ]);
});

test("a new window is refused", async () => {
  expect(
    await page.evaluate(() => window.open("https://example.com") === null),
  ).toBe(true);
  expect(app.windows()).toHaveLength(1);
});

test("a page on another session cannot reach the handler", async () => {
  const outcome = await app.evaluate(async ({ BrowserWindow, session }) => {
    const other = new BrowserWindow({
      show: false,
      webPreferences: {
        session: session.fromPartition("other"),
        sandbox: true,
        contextIsolation: true,
      },
    });
    await other.loadURL("data:text/html,<title>other</title>");
    try {
      return await other.webContents.executeJavaScript(
        `fetch("app://aios/api/me", { mode: "no-cors" }).then(() => "reached", () => "failed")`,
      );
    } finally {
      other.destroy();
    }
  });
  expect(outcome).toBe("failed");
});

test("every permission is denied", async () => {
  expect(
    await page.evaluate(async () => ({
      geolocation: (await navigator.permissions.query({ name: "geolocation" }))
        .state,
      microphone: await navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then(
          () => "granted",
          () => "rejected",
        ),
    })),
  ).toEqual({ geolocation: "denied", microphone: "rejected" });
});

test("no process of the app listens on TCP", async () => {
  const pids = descendants(app.process().pid);
  expect(pids.length).toBeGreaterThan(1);
  // Playwright's own --inspect=0 and --remote-debugging-port=0, which a packaged build cannot take.
  const inspector = new URL(
    await app.evaluate(
      () => process.getBuiltinModule("node:inspector").url() ?? "",
    ),
  ).port;
  const devtools = readFileSync(
    join(dir, "user-data", "DevToolsActivePort"),
    "utf8",
  ).split("\n")[0];
  const all = listening(pids).split("\n").slice(1);
  expect(all.length).toBeGreaterThan(0);
  expect(
    all.filter(
      (line: string) =>
        !line.endsWith(`:${inspector} (LISTEN)`) &&
        !line.endsWith(`:${devtools} (LISTEN)`),
    ),
  ).toEqual([]);
});

test("a 50 MiB import arrives whole and a 51 MiB one gets the server's 413", async () => {
  const post = async (size: number) => {
    const file = join(dir, `import-${size}.zip`);
    writeFileSync(file, zipOf(size));
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "import-file";
      document.body.append(input);
    });
    await page.setInputFiles("#import-file", file);
    return page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>("#import-file");
      const form = new FormData();
      form.set("scope", "org");
      form.set("file", input?.files?.[0] ?? "");
      input?.remove();
      const r = await fetch("/api/import", { method: "POST", body: form });
      return { status: r.status, body: await r.json() };
    });
  };
  // The form's boundaries and the scope field take the last few hundred bytes.
  expect(await post(50 * MiB - 4096)).toEqual({
    status: 200,
    body: { created: 1, revised: 0, rejected: [] },
  });
  const over = await post(51 * MiB);
  expect(over.status).toBe(413);
  expect(over.body.error.code).toBe("IMPORT_TOO_LARGE");
});

// Last: Playwright waits on the refused navigation before its next file action.
test("navigation away is refused", async () => {
  await page
    .evaluate(() => {
      location.href = "https://example.com";
    })
    .catch(() => undefined);
  await page.waitForTimeout(1_000);
  expect(await page.evaluate(() => location.origin)).toBe("app://aios");
});

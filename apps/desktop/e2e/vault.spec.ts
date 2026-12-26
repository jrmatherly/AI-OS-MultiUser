import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer, request as forward, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@aios/core";
import { dumpSql } from "@aios/core/testing";
import { schemaConfig } from "@aios/server/testing";
import AxeBuilder from "@axe-core/playwright";
import {
  type Browser,
  type BrowserContext,
  chromium,
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import { unzipSync } from "fflate";
import { type SeedInfo, seed } from "../../web/e2e/seed.js";
import {
  keyOfRecovery,
  MistypedRecoveryKeyError,
  recoveryKeyOf,
} from "../src/vault/key.js";
import {
  APP_DIR,
  chooseStandalone,
  clickToClose,
  h1,
  launch,
  openVault,
  vaultOpen,
  windowAt,
} from "./app.js";
import {
  opened,
  signedInContext,
  signInThroughBrowser,
  start,
} from "./connect-helpers.js";
import { formsOf, leaksIn, recordingProxy } from "./proxy.js";
import { startServer } from "./server.js";

test.describe.configure({ mode: "serial" });

const PASS = "amber falcon meadow 77";
const NEW_PASS = "quiet copper river 31";
const ONLY_HERE =
  "Type these only in this window, opened from the menu. No other page will ask for them.";

type Note = { path: string; title: string; body: string };

/** The vault window's own BrowserWindow, closed as a person closes it. */
const closeVault = (a: ElectronApplication) =>
  a.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find(
        (w) =>
          !w.isDestroyed() &&
          !w.webContents.isDestroyed() &&
          w.webContents.getURL().startsWith("app://vault/"),
      )
      ?.close(),
  );

/** Every message box the main process shows is recorded and answered with button `response`. */
const answerDialogs = (a: ElectronApplication, response: number) =>
  a.evaluate(({ dialog }, r) => {
    const g = globalThis as { dialogs?: string[] };
    g.dialogs = [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const o = args[args.length - 1] as { message: string; detail?: string };
      g.dialogs?.push(`${o.message} ${o.detail ?? ""}`.trim());
      return { response: r, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
const dialogs = (a: ElectronApplication) =>
  a.evaluate(() => (globalThis as { dialogs?: string[] }).dialogs ?? []);

async function makeVault(v: Page): Promise<string> {
  await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
  await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
  await v.getByLabel("Type it again").fill(PASS);
  await v.getByRole("button", { name: "Continue" }).click();
  await expect(h1(v, "Save your vault recovery key")).toBeVisible({
    timeout: 30_000,
  });
  const key = (await v.locator("code").textContent()) ?? "";
  expect(key).toMatch(/^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
  await v.getByLabel("Type your vault recovery key").fill(key);
  await v.getByRole("button", { name: "Make the vault" }).click();
  await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });
  return key;
}

async function unlockVault(v: Page, passphrase = PASS) {
  await expect(h1(v, "Unlock your vault")).toBeVisible({ timeout: 30_000 });
  await v.getByLabel("Vault passphrase", { exact: true }).fill(passphrase);
  await v.getByRole("button", { name: "Unlock", exact: true }).click();
}

async function writeNote(v: Page, note: Note) {
  await v.getByRole("button", { name: "New note" }).click();
  await expect(h1(v, "New note")).toBeVisible();
  await v.getByLabel("Path").fill(note.path);
  await v.getByLabel("Title").fill(note.title);
  await expect(v.getByLabel("Tags, separated by commas")).toBeVisible();
  await v.getByLabel("Body").fill(note.body);
  await v.getByRole("button", { name: "Save", exact: true }).click();
  await expect(h1(v, note.title)).toBeVisible({ timeout: 30_000 });
}

const openNote = async (v: Page, path: string, title: string) => {
  await v.getByRole("link", { name: path, exact: true }).click();
  await expect(h1(v, title)).toBeVisible();
};

/** One forgotten passphrase away from the recovery form. */
async function toRecovery(v: Page) {
  await expect(h1(v, "Unlock your vault")).toBeVisible({ timeout: 30_000 });
  await v.getByRole("link", { name: "I forgot the vault passphrase" }).click();
  await expect(v.getByLabel("Type your vault recovery key")).toBeVisible();
}

async function recover(v: Page, key: string, passphrase = PASS) {
  await v.getByLabel("Type your vault recovery key").fill(key);
  await v.getByLabel("Vault passphrase", { exact: true }).fill(passphrase);
  await v.getByLabel("Type it again").fill(passphrase);
  await v.getByRole("button", { name: "Continue" }).click();
}

/** A well-formed key whose check bits fail: one character of `key` changed. */
function mistyped(key: string): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  for (const c of alphabet) {
    const typo = `${c}${key.slice(1)}`;
    try {
      keyOfRecovery(typo);
    } catch (e) {
      if (e instanceof MistypedRecoveryKeyError) return typo;
    }
  }
  throw new Error("no one-character slip of this key fails its check");
}

/** Counts the calls that reach the main process's handler of `channel`. */
const countCalls = (a: ElectronApplication, channel: string) =>
  a.evaluate(({ ipcMain }, ch) => {
    const handlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, (...a: unknown[]) => unknown>;
      }
    )._invokeHandlers;
    const g = globalThis as { calls?: Record<string, number> };
    g.calls ??= {};
    g.calls[ch] = 0;
    const real = handlers.get(ch);
    if (real === undefined) throw new Error(`no handler for ${ch}`);
    handlers.set(ch, (...args) => {
      (g.calls as Record<string, number>)[ch] =
        ((g.calls as Record<string, number>)[ch] ?? 0) + 1;
      return real(...args);
    });
  }, channel);
const calls = (a: ElectronApplication, channel: string) =>
  a.evaluate(
    (_, ch) => (globalThis as { calls?: Record<string, number> }).calls?.[ch],
    channel,
  );

async function noViolations(v: Page, state: string) {
  // Legacy mode: the default opens a page of its own, which Electron does not support.
  const { violations } = await new AxeBuilder({ page: v })
    .setLegacyMode(true)
    .analyze();
  expect(
    violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target).join()}`),
    state,
  ).toEqual([]);
}

const lanAddress = () =>
  Object.values(networkInterfaces())
    .flat()
    .find((i) => i?.family === "IPv4" && !i.internal)?.address;

/** The app on `userData` in connect mode, signed in to `serverUrl` through `browser`. */
async function connectAs(
  userData: string,
  serverUrl: string,
  browser: BrowserContext,
) {
  const app = await start(userData);
  const shell = await windowAt(app, "app://shell");
  await shell
    .getByRole("button", { name: "Connect to my organization's server" })
    .click();
  await shell.getByLabel("Server address").fill(serverUrl);
  await shell.getByRole("button", { name: "Connect" }).click();
  await expect(h1(shell, "Sign in")).toBeVisible();
  const page = await signInThroughBrowser(app, shell, browser, serverUrl);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible({
    timeout: 60_000,
  });
  return app;
}

test("the leak search finds a value at each byte alignment, and nothing in noise", () => {
  const k = randomBytes(32);
  for (const encoding of ["base64", "base64url"] as const)
    for (const shift of [0, 1, 2]) {
      const carried = Buffer.concat([randomBytes(shift), k, randomBytes(2)]);
      const body = Buffer.from(`{"x":"${carried.toString(encoding)}"}`);
      expect(leaksIn(body, { k }), `${encoding}@${shift}`).not.toEqual([]);
    }
  expect(leaksIn(Buffer.from(k.toString("hex").toUpperCase()), { k })).toEqual([
    "k as HEX",
  ]);
  expect(leaksIn(randomBytes(65_536), { k })).toEqual([]);
});

test.describe("the proof", () => {
  let dir: string;
  let serverDir: string;
  let proxy: Awaited<ReturnType<typeof recordingProxy>>;
  let back: { port: number; stop(): Promise<void> } | undefined;
  let info: SeedInfo;
  let browser: Browser;
  let a: ElectronApplication | undefined;
  let b: ElectronApplication | undefined;

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "aios-e2e-vault-proof-"));
    serverDir = join(dir, "server");
    mkdirSync(serverDir);
    info = await seed(serverDir);
    proxy = await recordingProxy();
    back = await startServer(serverDir, { publicPort: proxy.port });
    proxy.target(back.port);
    browser = await chromium.launch();
  });

  test.afterAll(async () => {
    await a?.close();
    await b?.close();
    await browser?.close();
    await back?.stop();
    await proxy?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Stops the server and dumps its database. */
  async function dumpServer() {
    await back?.stop();
    back = undefined;
    const db = await openDatabase({
      ...schemaConfig,
      pgliteDir: join(serverDir, "db"),
    });
    try {
      return await dumpSql(db);
    } finally {
      await db.close();
    }
  }

  test("the server never receives a vault key", async () => {
    test.setTimeout(600_000);
    const alice = await signedInContext(
      browser,
      proxy.origin,
      info.users.alice,
    );
    const canary = `canary-${randomBytes(12).toString("hex")}`;
    const CANARY: Note = {
      path: "canary.md",
      title: "Canary",
      body: `The word is ${canary}.`,
    };
    const GONE: Note = {
      path: "gone.md",
      title: "Gone",
      body: "Deleted, then brought back.",
    };

    a = await connectAs(join(dir, "a"), proxy.origin, alice);
    let v = await openVault(a);
    const key = await makeVault(v);
    await writeNote(v, CANARY);
    await openNote(v, CANARY.path, CANARY.title);
    await expect(v.getByText(CANARY.body)).toBeVisible();
    await v.getByRole("searchbox", { name: "Search" }).fill(canary);
    await expect(
      v
        .getByRole("list", { name: "Search results" })
        .getByRole("link", { name: CANARY.path }),
    ).toBeVisible();
    await v.getByRole("searchbox", { name: "Search" }).fill("");

    await v
      .getByRole("button", { name: "Show the vault recovery key" })
      .click();
    await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await v
      .getByRole("main")
      .getByRole("button", { name: "Show the vault recovery key" })
      .last()
      .click();
    await expect(v.locator("code")).toHaveText(key, { timeout: 30_000 });

    await writeNote(v, GONE);
    await v.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(h1(v, "Vault")).toBeVisible();
    await v.getByRole("button", { name: "Recently deleted" }).click();
    await v
      .getByRole("list", { name: "Recently deleted" })
      .getByRole("listitem")
      .filter({ hasText: GONE.path })
      .getByRole("button", { name: "Restore" })
      .click();
    await expect(h1(v, GONE.title)).toBeVisible({ timeout: 30_000 });

    await a.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("lock-screen");
    });
    await unlockVault(v);
    await expect(v.getByRole("link", { name: CANARY.path })).toBeVisible({
      timeout: 30_000,
    });

    const out = join(dir, "vault-export.zip");
    await a.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: path,
      })) as unknown as typeof dialog.showSaveDialog;
    }, out);
    await v.getByRole("button", { name: "Export", exact: true }).click();
    await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await v
      .getByRole("main")
      .getByRole("button", { name: "Export" })
      .last()
      .click();
    await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true);

    await v.getByRole("button", { name: "Change vault passphrase" }).click();
    await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await v.getByLabel("New vault passphrase").fill(NEW_PASS);
    await v.getByLabel("Type it again").fill(NEW_PASS);
    await v
      .getByRole("main")
      .getByRole("button", { name: "Change vault passphrase" })
      .last()
      .click();
    await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });

    await clickToClose(v.getByRole("button", { name: "Lock", exact: true }));
    await expect.poll(() => vaultOpen(a as ElectronApplication)).toBe(false);
    v = await openVault(a);
    await unlockVault(v, NEW_PASS);
    await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });
    const openedByA = await opened(a);
    await a.close();
    a = undefined;

    b = await connectAs(join(dir, "b"), proxy.origin, alice);
    v = await openVault(b);
    await expect(h1(v, "Your vault needs its recovery key")).toBeVisible({
      timeout: 30_000,
    });
    await recover(v, key);
    await openNote(v, CANARY.path, CANARY.title);
    // Dumped while it holds the vault, since deleting the vault removes its rows.
    const withVault = await dumpServer();
    back = await startServer(serverDir, { publicPort: proxy.port });
    proxy.target(back.port);
    await clickToClose(v.getByRole("button", { name: "Lock", exact: true }));
    await expect.poll(() => vaultOpen(b as ElectronApplication)).toBe(false);
    v = await openVault(b);
    await toRecovery(v);
    await v
      .getByRole("link", { name: "I do not have the recovery key" })
      .click();
    await v.getByLabel("Type delete my vault").fill("delete my vault");
    await v.getByRole("button", { name: "Delete the vault" }).click();
    await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
    const openedByB = await opened(b);
    await b.close();
    b = undefined;
    const afterDelete = await dumpServer();

    const values = {
      "the vault key": keyOfRecovery(key),
      "the vault recovery key": Buffer.from(key),
      "the vault recovery key without hyphens": Buffer.from(
        key.replaceAll("-", ""),
      ),
      "the first passphrase": Buffer.from(PASS),
      "the second passphrase": Buffer.from(NEW_PASS),
      "the canary": Buffer.from(canary),
    };
    const requests = proxy.requests;
    // The vault's traffic went through the proxy, so finding nothing in it means something.
    const lines = requests.map((r) => `${r.method} ${r.url.split("?")[0]}`);
    for (const line of [
      "POST /api/vault",
      "POST /api/vault/notes",
      "GET /api/vault/deleted",
      "DELETE /api/vault",
    ])
      expect(lines, line).toContain(line);
    expect(lines.some((l) => l.startsWith("DELETE /api/vault/notes/"))).toBe(
      true,
    );
    const found: string[] = [];
    const search = (where: string, haystack: Buffer) => {
      for (const leak of leaksIn(haystack, values))
        found.push(`${where}: ${leak}`);
    };
    for (const [i, r] of requests.entries()) {
      let decoded = r.url;
      try {
        decoded = decodeURIComponent(r.url);
      } catch {}
      search(
        `request ${i}, ${r.method} ${r.url}`,
        Buffer.concat([
          Buffer.from(`${r.url}\n${decoded}\n${JSON.stringify(r.headers)}\n`),
          r.body,
        ]),
      );
    }
    const serverLogs = readdirSync(serverDir).filter((n) =>
      /^server-\d+\.log$/.test(n),
    );
    for (const n of serverLogs) search(n, readFileSync(join(serverDir, n)));
    const posted = requests.find(
      (r) => r.method === "POST" && r.url === "/api/vault",
    );
    const checkValue = Buffer.from(
      JSON.parse(posted?.body.toString() ?? "{}").checkValue ?? "",
      "base64",
    );
    expect(checkValue).toHaveLength(32);
    expect(withVault).toContain(checkValue.toString("hex"));
    expect(afterDelete).not.toContain(checkValue.toString("hex"));
    search("the dump with the vault", Buffer.from(withVault));
    search("the dump after its delete", Buffer.from(afterDelete));
    for (const who of ["a", "b"])
      search(
        `${who}'s app log`,
        readFileSync(join(dir, who, "logs", "app.log")),
      );
    search(
      "the addresses given to shell.openExternal",
      Buffer.from([...openedByA, ...openedByB].join("\n")),
    );
    const fromApp = requests.filter((r) =>
      String(r.headers["user-agent"]).includes("Electron"),
    ).length;
    console.log(
      `PROOF searched ${requests.length} requests (${fromApp} with Electron's user agent, ${lines.filter((l) => l.startsWith("/api/vault", l.indexOf(" ") + 1)).length} to /api/vault), ${serverLogs.length} server logs, two dumps of ${withVault.length} and ${afterDelete.length} characters, two app logs and ${openedByA.length + openedByB.length} external addresses, for ${Object.keys(values).length} values in ${formsOf(Buffer.alloc(1)).length} forms each`,
    );
    expect(found).toEqual([]);
  });
});

test.describe("connect", () => {
  let dir: string;
  let serverDir: string;
  let info: SeedInfo;
  let back: { url: string; port: number; stop(): Promise<void> };
  let front: Server;
  let frontPort = 0;
  let browser: Browser;
  let alice: BrowserContext;
  let a: ElectronApplication | undefined;
  let b: ElectronApplication | undefined;
  let serverUrl: string;
  let key = "";
  const SHARED: Note = {
    path: "shared.md",
    title: "Shared plans",
    body: "First draft of the shared plans.",
  };

  /** The server again on the same database, with `env` over its fixed environment. */
  async function restartServer(env?: Record<string, string>) {
    await back.stop();
    back = await startServer(serverDir, { publicPort: frontPort, env });
  }

  const connectApp = (userData: string) =>
    connectAs(userData, serverUrl, alice);

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "aios-e2e-vault-connect-"));
    serverDir = join(dir, "server");
    mkdirSync(serverDir);
    info = await seed(serverDir);
    // Forwards to the server, which it can be told about anew, and answers /spike with a page of the test's own.
    front = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/spike") {
        res
          .writeHead(200, { "content-type": "text/html" })
          .end("<!doctype html><title>Spike</title><p>spike</p>");
        return;
      }
      const up = forward(
        {
          host: "127.0.0.1",
          port: back.port,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      up.on("error", () => res.destroy());
      req.pipe(up);
    });
    await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
    frontPort = (front.address() as AddressInfo).port;
    back = await startServer(serverDir, { publicPort: frontPort });
    serverUrl = back.url;
    browser = await chromium.launch();
    alice = await signedInContext(browser, serverUrl, info.users.alice);
  });

  test.afterAll(async () => {
    // A test that failed with unsaved text would otherwise leave the quit waiting on its question.
    for (const x of [a, b]) if (x) await answerDialogs(x, 0).catch(() => {});
    await a?.close();
    await b?.close();
    await browser?.close();
    await back?.stop();
    front?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("spike: the served page cannot reach the vault window, and the vault window reaches no network", async () => {
    a = await connectApp(join(dir, "a"));
    const v = await openVault(a);
    await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
    await v.evaluate(() => localStorage.setItem("vault-spike", "written"));

    const page = await windowAt(a, "app://aios");
    await page.goto("app://aios/spike");
    await expect(page.getByText("spike")).toBeVisible();
    const fromPage = await page.evaluate(async () => {
      const out: Record<string, unknown> = {};
      out.openReturned =
        window.open("app://vault/") === null ? "null" : "a window";
      out.bridge = typeof (window as { aiosVault?: unknown }).aiosVault;
      try {
        const r = await fetch("app://vault/");
        out.fetch = `${r.status} ${(await r.text()).includes("vault")}`;
      } catch {
        out.fetch = "rejected";
      }
      const f = document.createElement("iframe");
      f.src = "app://vault/";
      document.body.append(f);
      await new Promise((r) => setTimeout(r, 1_500));
      try {
        out.frameDocument = f.contentDocument === null ? "null" : "readable";
      } catch {
        out.frameDocument = "threw";
      }
      out.storage = localStorage.getItem("vault-spike");
      return out;
    });
    const frame = page.frames().find((f) => f.url().startsWith("app://vault"));
    const frameText =
      frame === undefined
        ? "no frame"
        : await frame
            .evaluate(() => ({
              text: document.body?.textContent ?? "",
              bridge: typeof (window as { aiosVault?: unknown }).aiosVault,
            }))
            .catch(() => "unreadable");
    await page.evaluate(() => {
      location.href = "app://vault/";
    });
    await new Promise((r) => setTimeout(r, 1_000));
    const afterNavigation = page.url();
    const vaultWindows = await a.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter(
          (w) =>
            !w.isDestroyed() &&
            !w.webContents.isDestroyed() &&
            w.webContents.getURL().startsWith("app://vault/"),
        ).length,
    );
    console.log(
      `SPIKE from app://aios: ${JSON.stringify({ ...fromPage, frameText, afterNavigation, vaultWindows })}`,
    );
    expect(fromPage).toMatchObject({
      openReturned: "null",
      bridge: "undefined",
      storage: null,
    });
    expect(fromPage.fetch).not.toBe("200 true");
    expect(JSON.stringify(frameText)).not.toContain("Make your vault");
    expect(JSON.stringify(frameText)).not.toContain('"bridge":"object"');
    expect(afterNavigation).toBe("app://aios/spike");
    expect(vaultWindows).toBe(1);

    // Listeners on loopback and on this computer's network address.
    const seen: string[] = [];
    const tcp = createServer((req, res) => {
      seen.push(`http ${req.url}`);
      res.end("x");
    });
    tcp.on("connection", (s) =>
      seen.push(`tcp from ${s.remoteAddress}:${s.remotePort}`),
    );
    await new Promise<void>((r) => tcp.listen(0, "0.0.0.0", r));
    const tcpPort = (tcp.address() as AddressInfo).port;
    const udp = createSocket("udp4");
    udp.on("message", (_m, from) =>
      seen.push(`udp from ${from.address}:${from.port}`),
    );
    await new Promise<void>((r) => udp.bind(0, "0.0.0.0", r));
    const udpPort = udp.address().port;
    const lan = lanAddress();
    const hosts = ["127.0.0.1", ...(lan === undefined ? [] : [lan])];
    // A control: each listener sees a connection the test makes itself.
    for (const host of hosts) {
      await fetch(`http://${host}:${tcpPort}/control`);
      await new Promise<void>((r) =>
        udp.send("control", udpPort, host, () => r()),
      );
    }
    await expect.poll(() => seen.length).toBe(hosts.length * 3);
    seen.length = 0;
    try {
      const sdp = await v.evaluate(
        async ({ hosts, tcpPort, udpPort }) => {
          const quiet = (f: () => unknown) => {
            try {
              const r = f();
              if (r instanceof Promise) r.catch(() => {});
            } catch {}
          };
          quiet(() => fetch("https://example.com"));
          const sdps: string[] = [];
          for (const host of hosts) {
            const base = `http://${host}:${tcpPort}`;
            quiet(() => fetch(`${base}/fetch`));
            quiet(() => new WebSocket(`ws://${host}:${tcpPort}/ws`));
            quiet(() => navigator.sendBeacon(`${base}/beacon`, "x"));
            for (const rel of ["dns-prefetch", "preconnect"]) {
              const l = document.createElement("link");
              l.rel = rel;
              l.href = `${base}/${rel}`;
              document.head.append(l);
            }
            const d = document.createElement("a");
            d.href = `${base}/download`;
            d.download = "x.txt";
            document.body.append(d);
            d.click();
            const pc = new RTCPeerConnection({
              iceServers: [{ urls: `stun:${host}:${udpPort}` }],
            });
            pc.createDataChannel("spike");
            await pc.setLocalDescription(await pc.createOffer());
            await new Promise((r) => setTimeout(r, 5_000));
            sdps.push(pc.localDescription?.sdp ?? "");
            pc.close();
          }
          return sdps;
        },
        { hosts, tcpPort, udpPort },
      );
      await new Promise((r) => setTimeout(r, 1_000));
      console.log(
        `SPIKE from app://vault: hosts ${hosts.join(", ")}; seen ${JSON.stringify(seen)}; candidates ${JSON.stringify(sdp.map((s) => s.split("\n").filter((l) => l.startsWith("a=candidate"))))}`,
      );
      expect(seen).toEqual([]);
    } finally {
      tcp.close();
      udp.close();
    }
  });

  test("spike: two launches on two data folders run side by side", async () => {
    if (!a) throw new Error("the app is not running");
    b = await start(join(dir, "b"));
    const shell = await windowAt(b, "app://shell");
    await expect(
      shell.getByRole("button", {
        name: "Connect to my organization's server",
      }),
    ).toBeVisible();
    // The first is still there and answers.
    expect(await a.evaluate(({ app }) => app.getPath("userData"))).toMatch(
      /[/\\]a$/,
    );
    expect(await b.evaluate(({ app }) => app.getPath("userData"))).toMatch(
      /[/\\]b$/,
    );
    await b.close();
    b = undefined;
  });

  test("a second data folder signed in as the same person asks for the vault recovery key and then shows the note", async () => {
    if (!a) throw new Error("the app is not running");
    // A new window: the spike left a download and two link hints pending in the last one.
    await closeVault(a);
    await expect.poll(() => vaultOpen(a as ElectronApplication)).toBe(false);
    const va = await openVault(a);
    key = await makeVault(va);
    await writeNote(va, SHARED);
    b = await connectApp(join(dir, "b"));
    const vb = await openVault(b);
    await expect(h1(vb, "Your vault needs its recovery key")).toBeVisible({
      timeout: 30_000,
    });
    await recover(vb, key);
    await openNote(vb, SHARED.path, SHARED.title);
    await expect(vb.getByText(SHARED.body)).toBeVisible();
  });

  test("two devices edit one note, and the second save shows both versions", async () => {
    if (!a || !b) throw new Error("the apps are not running");
    const va = await windowAt(a, "app://vault");
    const vb = await windowAt(b, "app://vault");
    await openNote(va, SHARED.path, SHARED.title);
    await va.getByRole("button", { name: "Edit", exact: true }).click();
    await va.getByLabel("Body").fill("Edited on the first computer.");
    await va.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      va.getByRole("button", { name: "Edit", exact: true }),
    ).toBeVisible();

    await vb.getByRole("button", { name: "Edit", exact: true }).click();
    await vb.getByLabel("Body").fill("Edited on the second computer.");
    await vb.getByRole("button", { name: "Save", exact: true }).click();
    await expect(vb.getByRole("alert")).toContainText(
      "This note was changed on another computer. Your text is below. The newer version is under it.",
    );
    await expect(
      vb.getByRole("region", { name: "Newer version" }),
    ).toContainText("Edited on the first computer.");
    await expect(vb.getByLabel("Body")).toHaveValue(
      "Edited on the second computer.",
    );
    await vb.getByRole("button", { name: "Keep mine" }).click();
    await expect(
      vb.getByRole("button", { name: "Edit", exact: true }),
    ).toBeVisible();
    await expect(vb.getByText("Edited on the second computer.")).toBeVisible();
  });

  test("saving a note another device deleted says so and keeps the text", async () => {
    if (!a || !b) throw new Error("the apps are not running");
    const vb = await windowAt(b, "app://vault");
    const temp = { path: "temp.md", title: "Short lived", body: "Soon gone." };
    await writeNote(vb, temp);
    // The first computer reads it at its next unlock.
    await closeVault(a);
    await expect.poll(() => vaultOpen(a as ElectronApplication)).toBe(false);
    const va = await openVault(a);
    await unlockVault(va);
    await openNote(va, temp.path, temp.title);
    await va.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(h1(va, "Vault")).toBeVisible();

    await vb.getByRole("button", { name: "Edit", exact: true }).click();
    await vb.getByLabel("Body").fill("Words worth keeping.");
    await vb.getByRole("button", { name: "Save", exact: true }).click();
    await expect(vb.getByRole("alert")).toHaveText(
      "This note was deleted on another computer, so this was not saved. Your text is still here. Copy it into a new note to keep it.",
    );
    await expect(vb.getByLabel("Body")).toHaveValue("Words worth keeping.");
    await expect(vb.getByLabel("Body")).toHaveAccessibleDescription(
      /This note was deleted on another computer/,
    );
    await vb.getByRole("button", { name: "Cancel" }).click();
  });

  test("a save with the server stopped says it could not be reached and keeps the text", async () => {
    if (!b) throw new Error("the app is not running");
    const vb = await windowAt(b, "app://vault");
    await openNote(vb, SHARED.path, SHARED.title);
    await vb.getByRole("button", { name: "Edit", exact: true }).click();
    await vb.getByLabel("Body").fill("Written while offline.");
    await back.stop();
    try {
      await vb.getByRole("button", { name: "Save", exact: true }).click();
      await expect(vb.getByRole("alert")).toHaveText(
        "The server could not be reached, so this was not saved. Your text is still here. Try again when you are connected.",
      );
      await expect(vb.getByLabel("Body")).toHaveValue("Written while offline.");
    } finally {
      back = await startServer(serverDir, { publicPort: frontPort });
    }
    await vb.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      vb.getByRole("button", { name: "Edit", exact: true }),
    ).toBeVisible();
    await expect(vb.getByText("Written while offline.")).toBeVisible();
  });

  test("a system lock while the server is stopped offers Try again, and the unsaved text comes back once the server answers", async () => {
    if (!b) throw new Error("the app is not running");
    const vb = await windowAt(b, "app://vault");
    await vb.getByRole("button", { name: "Edit", exact: true }).click();
    const unsaved = "Written before the computer slept.";
    await vb.getByLabel("Body").fill(unsaved);
    await new Promise((r) => setTimeout(r, 500));
    await back.stop();
    try {
      await b.evaluate(({ powerMonitor }) => {
        powerMonitor.emit("lock-screen");
      });
      await expect(vb.getByRole("alert")).toHaveText(
        "The server could not be reached. The vault needs it to open. Try again when you are connected.",
        { timeout: 30_000 },
      );
      await vb.getByRole("button", { name: "Try again" }).click();
      await expect(vb.getByRole("alert")).toHaveText(
        "The server could not be reached. The vault needs it to open. Try again when you are connected.",
        { timeout: 30_000 },
      );
    } finally {
      back = await startServer(serverDir, { publicPort: frontPort });
    }
    await vb.getByRole("button", { name: "Try again" }).click();
    await expect(
      vb.getByText(
        `Your unsaved changes to ${SHARED.path} are kept. Unlock to go on.`,
      ),
    ).toBeVisible({ timeout: 30_000 });
    await unlockVault(vb);
    await expect(vb.getByLabel("Body")).toHaveValue(unsaved, {
      timeout: 30_000,
    });
    await vb.getByRole("button", { name: "Cancel" }).click();
    await expect(h1(vb, "Vault")).toBeVisible();
  });

  test("with VAULT=false the window opens the vault, shows the note and has no Edit", async () => {
    if (!b) throw new Error("the app is not running");
    await restartServer({ VAULT: "false" });
    try {
      await closeVault(b);
      await expect.poll(() => vaultOpen(b as ElectronApplication)).toBe(false);
      const vb = await openVault(b);
      await unlockVault(vb);
      await expect(
        vb.getByText(
          "The vault is turned off on this server. You can still read, export and delete the vault notes you have. You cannot add or change one.",
        ),
      ).toBeVisible({ timeout: 30_000 });
      await expect(vb.getByRole("button", { name: "New note" })).toHaveCount(0);
      await openNote(vb, SHARED.path, SHARED.title);
      await expect(vb.getByText("Written while offline.")).toBeVisible();
      await expect(
        vb.getByRole("button", { name: "Edit", exact: true }),
      ).toHaveCount(0);
      await expect(
        vb.getByRole("button", { name: "Delete", exact: true }),
      ).toBeVisible();
    } finally {
      await restartServer();
    }
  });

  test("signing out in the notes window closes the vault window, and says which note's changes were lost", async () => {
    if (!a) throw new Error("the app is not running");
    const va = await windowAt(a, "app://vault");
    await openNote(va, SHARED.path, SHARED.title);
    await va.getByRole("button", { name: "Edit", exact: true }).click();
    await va.getByLabel("Body").fill("Not saved before the sign-out.");
    await answerDialogs(a, 0);
    // The page reports the unsaved text to the main process on its own.
    await new Promise((r) => setTimeout(r, 500));
    const page = await windowAt(a, "app://aios");
    await page.goto("app://aios/personal");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect.poll(() => vaultOpen(a as ElectronApplication)).toBe(false);
    await expect
      .poll(() => dialogs(a as ElectronApplication))
      .toEqual([
        `The vault closed because your session ended, or this app's server or mode changed. Your changes to ${SHARED.path} were not saved.`,
      ]);
  });
});

test.describe("standalone", () => {
  let dir: string;
  let userData: string;
  let app: ElectronApplication | undefined;

  test.beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "aios-e2e-vault-"));
    userData = join(dir, "user-data");
    app = await launch(userData);
    await chooseStandalone(app);
  });

  test.afterAll(async () => {
    // A test that failed with unsaved text would otherwise leave the quit waiting on its question.
    if (app) await answerDialogs(app, 0).catch(() => {});
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let key = "";
  const FIRST: Note = {
    path: "notes/first.md",
    title: "First thoughts",
    body: "The lighthouse keeper counts the ships.",
  };
  const SECOND: Note = {
    path: "notes/second.md",
    title: "Second thoughts",
    body: "A list of rivers to visit.",
  };
  const vaultWindow = () => windowAt(app as ElectronApplication, "app://vault");
  async function reopen() {
    if (!app) throw new Error("the app is not running");
    if (await vaultOpen(app)) {
      await closeVault(app);
      await expect
        .poll(() => vaultOpen(app as ElectronApplication))
        .toBe(false);
    }
    return openVault(app);
  }

  test("two vault passphrases that do not match are refused in the page, and nothing is sent", async () => {
    if (!app) throw new Error("the app is not running");
    const v = await openVault(app);
    await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
    await countCalls(app, "vault:begin");
    await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await v.getByLabel("Type it again").fill(`${PASS}!`);
    await v.getByRole("button", { name: "Continue" }).click();
    await expect(v.getByRole("alert")).toHaveText(
      "The two vault passphrases do not match. Type them again.",
    );
    await expect(v.getByRole("alert")).toBeFocused();
    await expect(h1(v, "Make your vault")).toBeVisible();
    expect(await calls(app, "vault:begin")).toBe(0);
    await expect(
      v.getByLabel("Vault passphrase", { exact: true }),
    ).toHaveAccessibleDescription(new RegExp(ONLY_HERE.replace(/[.]/g, "\\.")));
  });

  test("a person makes a vault, saves the vault recovery key, writes a note and finds it by search", async () => {
    const v = await vaultWindow();
    key = await makeVault(v);
    expect(await calls(app as ElectronApplication, "vault:begin")).toBe(1);
    await writeNote(v, FIRST);
    await writeNote(v, SECOND);
    await v.getByRole("searchbox", { name: "Search" }).fill("lighthouse");
    const results = v.getByRole("list", { name: "Search results" });
    await expect(results.getByRole("link", { name: FIRST.path })).toBeVisible();
    await expect(results.getByRole("link")).toHaveCount(1);
    await results.getByRole("link", { name: FIRST.path }).click();
    await expect(h1(v, FIRST.title)).toBeVisible();
    await v.getByRole("searchbox", { name: "Search" }).fill("");
  });

  test("the window's title stays Vault when the page sets another", async () => {
    if (!app) throw new Error("the app is not running");
    const v = await vaultWindow();
    await v.evaluate(() => {
      document.title = "Sign in to AIOS";
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find(
            (w) =>
              !w.isDestroyed() &&
              !w.webContents.isDestroyed() &&
              w.webContents.getURL().startsWith("app://vault/"),
          )
          ?.getTitle(),
      ),
    ).toBe("Vault");
  });

  test("closing the window locks the vault, and reopening asks for the passphrase", async () => {
    const v = await reopen();
    await expect(h1(v, "Unlock your vault")).toBeVisible({ timeout: 30_000 });
    await unlockVault(v);
    await expect(v.getByRole("link", { name: FIRST.path })).toBeVisible({
      timeout: 30_000,
    });
  });

  test("a vault opened again before its closed window is gone asks for the passphrase", async () => {
    if (!app) throw new Error("the app is not running");
    const old = await vaultWindow();
    await expect(h1(old, "Vault")).toBeVisible();
    const closed = old.waitForEvent("close");
    // The window's contents go before the window does. This opens the vault between the two.
    const openedInBetween = await app.evaluate(
      ({ app: electron, BrowserWindow, Menu }) =>
        new Promise((r) => {
          const win = BrowserWindow.getAllWindows().find((w) =>
            w.webContents.getURL().startsWith("app://vault/"),
          );
          let opened = false;
          win?.once("closed", () => r(opened));
          win?.webContents.once("destroyed", () => {
            electron.once("browser-window-created", () => {
              opened = true;
            });
            Menu.getApplicationMenu()
              ?.items.flatMap((i) => i.submenu?.items ?? [])
              .find((i) => i.label === "Vault…")
              ?.click();
          });
          win?.close();
        }),
    );
    expect(openedInBetween).toBe(true);
    await closed;
    const v = await vaultWindow();
    await unlockVault(v);
    await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });
  });

  test("a wrong passphrase is refused and says so", async () => {
    const v = await reopen();
    await unlockVault(v, NEW_PASS);
    await expect(v.getByRole("alert")).toHaveText(
      "That vault passphrase does not open your vault.",
    );
    await expect(v.getByRole("alert")).toBeFocused();
    await expect(h1(v, "Unlock your vault")).toBeVisible();
    await unlockVault(v);
    await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });
  });

  test("Lock destroys the window", async () => {
    if (!app) throw new Error("the app is not running");
    const v = await vaultWindow();
    await clickToClose(v.getByRole("button", { name: "Lock", exact: true }));
    await expect.poll(() => vaultOpen(app as ElectronApplication)).toBe(false);
    const again = await openVault(app);
    await expect(h1(again, "Unlock your vault")).toBeVisible({
      timeout: 30_000,
    });
    await unlockVault(again);
    await expect(h1(again, "Vault")).toBeVisible({ timeout: 30_000 });
  });

  test("closing the window with unsaved text asks first, and Keep editing keeps the text", async () => {
    if (!app) throw new Error("the app is not running");
    const v = await vaultWindow();
    await openNote(v, FIRST.path, FIRST.title);
    await v.getByRole("button", { name: "Edit", exact: true }).click();
    await v.getByLabel("Body").fill("Kept while the window asks.");
    await new Promise((r) => setTimeout(r, 500));
    await answerDialogs(app, 1);
    await closeVault(app);
    await expect
      .poll(() => dialogs(app as ElectronApplication))
      .toEqual([
        `Close without saving? Your changes to ${FIRST.path} will be lost.`,
      ]);
    expect(await vaultOpen(app)).toBe(true);
    await expect(v.getByLabel("Body")).toHaveValue(
      "Kept while the window asks.",
    );
    await v.getByRole("button", { name: "Cancel" }).click();
    await expect(h1(v, "Vault")).toBeVisible();
  });

  test("Lock with unsaved text asks first, and Keep editing keeps the text", async () => {
    if (!app) throw new Error("the app is not running");
    const v = await vaultWindow();
    await openNote(v, FIRST.path, FIRST.title);
    await v.getByRole("button", { name: "Edit", exact: true }).click();
    await v.getByLabel("Body").fill("Kept while Lock asks.");
    // Only the form's own Save and Cancel leave unsaved text.
    for (const name of [
      "Recently deleted",
      "Show the vault recovery key",
      "Export",
      "Change vault passphrase",
      "New note",
    ])
      await expect(v.getByRole("button", { name, exact: true })).toBeDisabled();
    await expect(
      v.getByRole("list", { name: "Vault notes" }).getByRole("link"),
    ).toHaveCount(0);
    await new Promise((r) => setTimeout(r, 500));
    await answerDialogs(app, 1);
    await v.getByRole("button", { name: "Lock", exact: true }).click();
    await expect
      .poll(() => dialogs(app as ElectronApplication))
      .toEqual([
        `Close without saving? Your changes to ${FIRST.path} will be lost.`,
      ]);
    expect(await vaultOpen(app)).toBe(true);
    await expect(v.getByLabel("Body")).toHaveValue("Kept while Lock asks.");
    await answerDialogs(app, 0);
    await clickToClose(v.getByRole("button", { name: "Lock", exact: true }));
    await expect.poll(() => vaultOpen(app as ElectronApplication)).toBe(false);
    const again = await openVault(app);
    await unlockVault(again);
    await expect(h1(again, "Vault")).toBeVisible({ timeout: 30_000 });
  });

  test("a screen lock locks the vault and keeps the window, and the passphrase brings back the unsaved text", async () => {
    if (!app) throw new Error("the app is not running");
    const v = await vaultWindow();
    await openNote(v, SECOND.path, SECOND.title);
    await openNote(v, FIRST.path, FIRST.title);
    await v.getByRole("button", { name: "Edit", exact: true }).click();
    const unsaved = "Unsaved words about the harbour.";
    await v.getByLabel("Body").fill(unsaved);
    await new Promise((r) => setTimeout(r, 300));
    const events = [
      "lock-screen",
      "suspend",
      ...(process.platform === "darwin" ? ["user-did-resign-active"] : []),
    ];
    for (const event of events) {
      await app.evaluate(({ powerMonitor }, e) => {
        powerMonitor.emit(e);
      }, event);
      await expect(h1(v, "Unlock your vault"), event).toBeVisible();
      await expect(
        v.getByText(
          "The vault locked because this computer was locked, went to sleep or switched to another user.",
        ),
      ).toBeVisible();
      await expect(
        v.getByText(
          `Your unsaved changes to ${FIRST.path} are kept. Unlock to go on.`,
        ),
      ).toBeVisible();
      const shown = (await v.locator("body").textContent()) ?? "";
      expect(shown).not.toContain(SECOND.title);
      expect(shown).not.toContain(unsaved);
      expect(await vaultOpen(app), event).toBe(true);
      await unlockVault(v);
      await expect(v.getByLabel("Body")).toHaveValue(unsaved, {
        timeout: 30_000,
      });
    }
    await v.getByRole("button", { name: "Cancel" }).click();
  });

  test("the vault recovery key is shown again after the passphrase, and is the one the person saved", async () => {
    const v = await vaultWindow();
    await v
      .getByRole("button", { name: "Show the vault recovery key" })
      .click();
    await expect(h1(v, "Show the vault recovery key")).toBeVisible();
    await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await v
      .getByRole("main")
      .getByRole("button", { name: "Show the vault recovery key" })
      .last()
      .click();
    await expect(h1(v, "Save your vault recovery key")).toBeVisible({
      timeout: 30_000,
    });
    await expect(v.locator("code")).toHaveText(key);
  });

  test("a deleted note is in Recently deleted, and Restore brings it back to the list", async () => {
    const v = await vaultWindow();
    await openNote(v, SECOND.path, SECOND.title);
    await v.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(h1(v, "Vault")).toBeVisible();
    const notes = v.getByRole("list", { name: "Vault notes" });
    await expect(notes.getByRole("link", { name: SECOND.path })).toHaveCount(0);
    await v.getByRole("button", { name: "Recently deleted" }).click();
    await expect(h1(v, "Recently deleted")).toBeVisible();
    const row = v
      .getByRole("list", { name: "Recently deleted" })
      .getByRole("listitem")
      .filter({ hasText: SECOND.path });
    await row.getByRole("button", { name: "Restore" }).click();
    await expect(h1(v, SECOND.title)).toBeVisible({ timeout: 30_000 });
    await expect(notes.getByRole("link", { name: SECOND.path })).toBeVisible();
  });

  test("the export asks for the passphrase and writes a zip with the note's Markdown", async () => {
    if (!app) throw new Error("the app is not running");
    const out = join(dir, "vault-export.zip");
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: path,
      })) as unknown as typeof dialog.showSaveDialog;
    }, out);
    const v = await vaultWindow();
    await v.getByRole("button", { name: "Export", exact: true }).click();
    await expect(h1(v, "Export")).toBeVisible();
    await v.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await v
      .getByRole("main")
      .getByRole("button", { name: "Export" })
      .last()
      .click();
    await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true);
    await expect(h1(v, "Vault")).toBeVisible();
    const files = unzipSync(readFileSync(out));
    expect(Object.keys(files).sort()).toEqual([FIRST.path, SECOND.path]);
    expect(Buffer.from(files[FIRST.path] ?? []).toString("utf8")).toContain(
      FIRST.body,
    );
    if (process.platform !== "win32")
      expect(statSync(out).mode & 0o777).toBe(0o600);
  });

  test("quitting with unsaved text asks first: Keep editing keeps the app and the text, and Close quits", async () => {
    if (!app) throw new Error("the app is not running");
    const running = app;
    const v = await vaultWindow();
    await openNote(v, FIRST.path, FIRST.title);
    await v.getByRole("button", { name: "Edit", exact: true }).click();
    await v.getByLabel("Body").fill("Kept while the quit asks.");
    await new Promise((r) => setTimeout(r, 500));
    await answerDialogs(running, 1);
    await running.evaluate(({ app: electron }) => electron.quit());
    await expect
      .poll(() => dialogs(running))
      .toEqual([
        `Close without saving? Your changes to ${FIRST.path} will be lost.`,
      ]);
    expect(await vaultOpen(running)).toBe(true);
    await expect(v.getByLabel("Body")).toHaveValue("Kept while the quit asks.");
    await answerDialogs(running, 0);
    const closed = running.waitForEvent("close");
    // The process may end before the evaluation answers.
    await running
      .evaluate(({ app: electron }) => electron.quit())
      .catch(() => {});
    await closed;
    app = undefined;
  });

  test("after quitting and launching again the note is still there", async () => {
    await app?.close();
    app = await launch(userData);
    await windowAt(app, "app://aios");
    const v = await openVault(app);
    await unlockVault(v);
    await openNote(v, FIRST.path, FIRST.title);
    await expect(v.getByText(FIRST.body)).toBeVisible();
  });

  test("a mistyped vault recovery key says it has a typing mistake, and a well-formed key of another vault says it is not this vault's", async () => {
    const v = await reopen();
    await toRecovery(v);
    await recover(v, mistyped(key));
    const alert = v.getByRole("alert");
    await expect(alert).toHaveText(
      "That vault recovery key has a typing mistake in it. Check each group against the key you saved and type it again. Your backup key is a different key.",
    );
    await expect(alert.getByRole("link")).toHaveCount(0);
    expect(((await alert.textContent()) ?? "").toLowerCase()).not.toContain(
      "delete",
    );
    await recover(v, recoveryKeyOf(randomBytes(32)));
    await expect(alert).toHaveText(
      "That vault recovery key is well formed, but it is not this vault's. If you made a vault more than once, use the newest key you saved. Check it is not your backup key. Do not delete the vault until you have tried every key you kept.",
    );
  });

  test("a backup key typed as the vault recovery key is told it is a different key", async () => {
    const v = await vaultWindow();
    await recover(
      v,
      "ABCD-EFGH-JKMN-PQRS-TUVW-XYZ2-3456-789A-BCDE-FGHJ-KMNP-QRST-UVWX",
    );
    await expect(v.getByRole("alert")).toHaveText(
      "That is not a vault recovery key. It has 52 letters and digits and no U. Check it and type it again. Your backup key is a different key.",
    );
    await expect(v.getByLabel("Type your vault recovery key")).toHaveValue(
      "ABCD-EFGH-JKMN-PQRS-TUVW-XYZ2-3456-789A-BCDE-FGHJ-KMNP-QRST-UVWX",
    );
  });

  test("Back returns from the recovery form to Unlock your vault, and from Delete this vault to the page the vault's state calls for", async () => {
    const v = await vaultWindow();
    await v.getByRole("link", { name: "Back", exact: true }).click();
    await toRecovery(v);
    await v
      .getByRole("link", { name: "I do not have the recovery key" })
      .click();
    await expect(h1(v, "Delete this vault")).toBeVisible();
    await v.getByRole("link", { name: "Back", exact: true }).click();
    await toRecovery(v);
  });

  test("forgetting the passphrase, the vault recovery key and a new passphrase open the vault", async () => {
    const v = await vaultWindow();
    await expect(h1(v, "Open your vault with its recovery key")).toBeVisible();
    await expect(
      v.getByText(
        "Type the vault recovery key you saved when you made your vault, then choose a new vault passphrase for this computer.",
        { exact: true },
      ),
    ).toBeVisible();
    await recover(v, key, NEW_PASS);
    await expect(h1(v, "Vault")).toBeVisible({ timeout: 30_000 });
    await expect(v.getByRole("link", { name: FIRST.path })).toBeVisible();
    const again = await reopen();
    await unlockVault(again, NEW_PASS);
    await expect(h1(again, "Vault")).toBeVisible({ timeout: 30_000 });
  });

  test("a person without the vault recovery key deletes the vault by typing the words, and can make a new one", async () => {
    const v = await reopen();
    await toRecovery(v);
    await v
      .getByRole("link", { name: "I do not have the recovery key" })
      .click();
    await expect(h1(v, "Delete this vault")).toBeVisible();
    const button = v.getByRole("button", { name: "Delete the vault" });
    await expect(button).toBeDisabled();
    await v.getByLabel("Type delete my vault").fill("delete my vault");
    await button.click();
    await expect(h1(v, "Make your vault")).toBeVisible({ timeout: 30_000 });
    await makeVault(v);
    await expect(
      v.getByRole("list", { name: "Vault notes" }).getByRole("link"),
    ).toHaveCount(0);
  });

  test("the vault window has no accessibility violations", async () => {
    const v = await vaultWindow();
    await noViolations(v, "unlocked");
    await writeNote(v, FIRST);
    await noViolations(v, "note");
    await v.getByRole("button", { name: "Edit", exact: true }).click();
    await noViolations(v, "edit");
    await v.getByLabel("Path").fill("no-extension");
    await v.getByRole("button", { name: "Save", exact: true }).click();
    await expect(v.getByRole("alert")).toBeFocused();
    await expect(v.getByLabel("Path")).toHaveAccessibleDescription(
      /That path cannot be used/,
    );
    await noViolations(v, "edit with an error");
    await v.getByRole("button", { name: "Cancel" }).click();
    for (const [item, heading] of [
      ["Recently deleted", "Recently deleted"],
      ["Show the vault recovery key", "Show the vault recovery key"],
      ["Export", "Export"],
      ["Change vault passphrase", "Change vault passphrase"],
    ] as const) {
      await v
        .getByRole("navigation")
        .getByRole("button", { name: item })
        .click();
      await expect(h1(v, heading)).toBeVisible();
      await noViolations(v, item);
    }
    const locked = await reopen();
    await expect(h1(locked, "Unlock your vault")).toBeVisible({
      timeout: 30_000,
    });
    await noViolations(locked, "locked");
    await toRecovery(locked);
    await noViolations(locked, "recovery form");
    await locked
      .getByRole("link", { name: "I do not have the recovery key" })
      .click();
    await noViolations(locked, "delete");
    await locked.getByLabel("Type delete my vault").fill("delete my vault");
    await locked.getByRole("button", { name: "Delete the vault" }).click();
    await expect(h1(locked, "Make your vault")).toBeVisible({
      timeout: 30_000,
    });
    await noViolations(locked, "make");
    await locked.getByLabel("Vault passphrase", { exact: true }).fill(PASS);
    await locked.getByLabel("Type it again").fill(PASS);
    await locked.getByRole("button", { name: "Continue" }).click();
    await expect(h1(locked, "Save your vault recovery key")).toBeVisible({
      timeout: 30_000,
    });
    await noViolations(locked, "save the key");
  });

  test("a packaged build started with a remote-debugging switch quits", async () => {
    const exe =
      process.platform === "win32"
        ? join(APP_DIR, "release", "win-unpacked", "AIOS.exe")
        : join(
            APP_DIR,
            "release",
            `mac-${process.arch}`,
            "AIOS.app",
            "Contents",
            "MacOS",
            "AIOS",
          );
    test.skip(!existsSync(exe), "no package:dir build here");
    for (const flag of [
      "--remote-debugging-port=0",
      "--remote-debugging-pipe",
    ]) {
      const own = mkdtempSync(join(tmpdir(), "aios-e2e-debug-"));
      try {
        const child = spawn(exe, [flag, `--user-data-dir=${own}`], {
          stdio: "ignore",
        });
        const code = await new Promise<number | null>((resolve) => {
          const t = setTimeout(() => {
            child.kill();
            resolve(null);
          }, 30_000);
          child.once("exit", (c) => {
            clearTimeout(t);
            resolve(c);
          });
        });
        expect(code, flag).toBe(1);
        expect(readFileSync(join(own, "logs", "app.log"), "utf8")).toContain(
          "started with a remote-debugging switch: quitting",
        );
      } finally {
        rmSync(own, { recursive: true, force: true });
      }
    }
  });
});

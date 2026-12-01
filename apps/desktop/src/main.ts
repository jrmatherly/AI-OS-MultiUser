import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { extname, join } from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  net,
  protocol,
  safeStorage,
  session,
  utilityProcess,
} from "electron";
import { abortedByNavigation, hardenSession, hardenWindow } from "./harden.js";
import { mayCall, type ShellState } from "./ipc.js";
import { trimLog } from "./log.js";
import { newSecrets, type Secrets, type Vault } from "./secrets.js";
import { loadSettings, saveSettings } from "./settings.js";
import {
  LOCAL_ACCOUNT_EMAIL,
  prepareStart,
  type StartPlan,
  signInLocal,
  standaloneEnv,
} from "./standalone/first-run.js";
import { createSupervisor } from "./standalone/supervisor.js";
import { APP_ORIGIN, type Upstream } from "./transport/forward.js";
import { httpsSender, registerHandler } from "./transport/handler.js";
import { CookieJar } from "./transport/jar.js";
import { socketName } from "./transport/socket.js";

// A release build ignores --check-only, so it cannot be told to run without its data.
function signedForRelease(): boolean {
  if (process.platform === "darwin")
    return spawnSync("codesign", ["-dv", "--verbose=2", process.execPath], {
      encoding: "utf8",
    }).stderr.includes("Authority=Developer ID Application");
  if (process.platform === "win32")
    return (
      spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `(Get-AuthenticodeSignature -LiteralPath '${process.execPath}').Status`,
        ],
        { encoding: "utf8" },
      ).stdout.trim() === "Valid"
    );
  return false;
}

const SHELL_ORIGIN = "app://shell";
const SHELL_FILES: Record<string, string> = {
  "/": "index.html",
  "/shell.js": "shell.js",
  "/shell.css": "shell.css",
};
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

// First, before anything reads the data folder: a second copy only wakes the first.
if (app.requestSingleInstanceLock()) main();
else app.quit();

function main() {
  const userData = app.getPath("userData");
  const dataDir = join(userData, "data");
  // An unsigned macOS build cannot rely on secure storage (a rebuild prompts for
  // the keychain), so the packaged check runs the server on a throwaway folder
  // with secrets made in memory.
  const checkOnly =
    app.commandLine.hasSwitch("check-only") && !signedForRelease();

  const logFile = join(userData, "logs", "app.log");
  mkdirSync(join(userData, "logs"), { recursive: true });
  trimLog(logFile);
  const log = (line: string) =>
    appendFileSync(logFile, `${new Date().toISOString()} ${line.trimEnd()}\n`);

  protocol.registerSchemesAsPrivileged([
    {
      scheme: "app",
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
      },
    },
  ]);

  let settings = loadSettings(userData);
  const mode = () => (checkOnly ? "standalone" : settings.mode);
  const jar = new CookieJar();
  let upstream: Upstream | undefined;
  let socket: { path: string; cleanup(): void } | undefined;
  let secrets: Secrets | undefined;
  // What the app is doing, and what the shell window shows: Settings… changes only the second.
  let status: ShellState = { view: "starting" };
  let displayed: ShellState = status;
  let shellWin: BrowserWindow | undefined;
  let productWin: BrowserWindow | undefined;
  let exitCode = 0;
  let removeCheckData = () => {};

  const supervisor = createSupervisor({
    fork: () => {
      const child = utilityProcess.fork(
        join(import.meta.dirname, "standalone", "server-process.js"),
        [],
        {
          stdio: "pipe",
          serviceName: "aios-server",
          env: { PATH: process.env.PATH ?? "" },
        },
      );
      child.stdout?.on("data", (b: Buffer) => log(b.toString()));
      child.stderr?.on("data", (b: Buffer) => log(b.toString()));
      return child;
    },
    log,
  });

  const stopUsingServer = () => {
    upstream = undefined;
    socket?.cleanup();
    socket = undefined;
  };

  supervisor.onExit((expected) => {
    stopUsingServer();
    if (expected) return;
    if (checkOnly) {
      log("quitting with exit code 1");
      removeCheckData();
      app.exit(1);
      return;
    }
    // Shown before the product window closes, so some window stays open.
    show({ view: "blocked", reason: "server-stopped" });
    productWin?.close();
  });

  function fail(why: string) {
    log(why);
    exitCode = 1;
    app.quit();
  }

  /** Electron rejects loadURL with ERR_ABORTED when the page moves on within the app first. */
  function loadFailed(e: unknown) {
    if (abortedByNavigation(e)) {
      log("a window load was replaced by a navigation");
      return;
    }
    // The URLs are fixed, so the message carries no query or value.
    fail(`the window did not load: ${e instanceof Error ? e.message : e}`);
  }

  // Sessions exist only once the app is ready.
  const shellSession = () => session.fromPartition("shell");
  const product = () => session.fromPartition("aios");

  function shellWindow(): BrowserWindow {
    if (shellWin !== undefined && !shellWin.isDestroyed()) return shellWin;
    const win = new BrowserWindow({
      width: 560,
      height: 440,
      title: "AIOS",
      webPreferences: {
        session: shellSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: join(import.meta.dirname, "preload-shell.cjs"),
      },
    });
    hardenWindow(win, SHELL_ORIGIN);
    win.on("closed", () => {
      if (shellWin === win) shellWin = undefined;
    });
    win.loadURL(`${SHELL_ORIGIN}/`).catch(loadFailed);
    shellWin = win;
    return win;
  }

  /** Shows `state` in the shell window, opening it when needed. */
  function display(state: ShellState) {
    displayed = state;
    log(
      `shell: ${state.view}${state.view === "blocked" ? ` ${state.reason}` : ""}`,
    );
    const win = shellWindow();
    win.webContents.send("shell:state-changed", state);
    win.show();
  }
  const show = (state: ShellState) => {
    status = state;
    if (!checkOnly) display(state);
  };

  async function openProduct() {
    if (productWin !== undefined && !productWin.isDestroyed()) {
      productWin.focus();
      return;
    }
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      webPreferences: {
        session: product(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // window.aiosDesktop says "standalone", so the preload is for that mode only.
        ...(mode() === "standalone" && {
          preload: join(import.meta.dirname, "preload-app.cjs"),
        }),
      },
    });
    hardenWindow(win, APP_ORIGIN);
    win.on("closed", () => {
      if (productWin === win) productWin = undefined;
    });
    productWin = win;
    shellWin?.close();
    try {
      await win.loadURL(`${APP_ORIGIN}/personal`);
      log("window loaded");
    } catch (e) {
      loadFailed(e);
    }
  }

  async function startServer(s: Secrets, dir: string) {
    socket = socketName(process.platform, app.getPath("temp"));
    const token = randomBytes(32).toString("base64url");
    const giveUp = async () => {
      await supervisor.stop();
      stopUsingServer();
      if (checkOnly) fail("quitting with exit code 1");
      else show({ view: "blocked", reason: "database" });
    };
    try {
      await supervisor.start({
        env: standaloneEnv(s, dir),
        socketPath: socket.path,
        launchToken: token,
        account: { email: LOCAL_ACCOUNT_EMAIL, password: s.password },
        webRoot: app.isPackaged
          ? join(app.getAppPath(), "web")
          : join(app.getAppPath(), "..", "web", "dist"),
      });
    } catch (e) {
      log(`standalone did not start: ${e instanceof Error ? e.message : e}`);
      await giveUp();
      return;
    }
    log("standalone ready");
    try {
      upstream = {
        kind: "socket",
        socketPath: socket.path,
        token,
        origin: "http://localhost",
      };
      secrets = s;
      // Never saved: each launch is a new session, so the personal space starts locked.
      jar.clear();
      await signInLocal(upstream, jar, s.password);
    } catch {
      // The stored password does not open this database's account.
      log("local sign-in failed");
      await giveUp();
      return;
    }
    await openProduct();
  }

  /** Decides by `prepareStart`, and starts the server or says why not. */
  async function begin() {
    show({ view: "starting" });
    const vault: Vault = {
      available: () => safeStorage.isEncryptionAvailable(),
      seal: (text) => safeStorage.encryptString(text),
      open: (sealed) => safeStorage.decryptString(sealed),
    };
    let plan: StartPlan;
    try {
      plan = prepareStart(userData, dataDir, vault);
    } catch (e) {
      // A code such as ENOSPC or EACCES, or the error's name: never its message, which may hold a path.
      const err = e as NodeJS.ErrnoException;
      log(
        `the secrets could not be stored: ${err.code ?? err.name ?? "unknown"}`,
      );
      plan = { kind: "blocked", reason: "storage-unavailable" };
    }
    if (plan.kind === "blocked") {
      show({ view: "blocked", reason: plan.reason });
      return;
    }
    if (plan.firstRun) log("standalone first run");
    await startServer(plan.secrets, dataDir);
  }

  const serve = (channel: string, fn: () => unknown) =>
    ipcMain.handle(channel, (e) => {
      if (!mayCall(channel, e.senderFrame?.url ?? "", mode())) {
        log(`refused IPC ${channel}`);
        throw new Error("refused");
      }
      return fn();
    });
  serve("shell:state", () => displayed);
  serve("shell:choose-standalone", () => {
    if (status.view !== "choose") return;
    settings = { ...settings, mode: "standalone" };
    saveSettings(userData, settings);
    void begin();
  });
  serve("shell:retry", () => {
    if (status.view === "blocked" && status.reason === "server-stopped")
      void begin();
  });

  function openSettings() {
    const m = settings.mode;
    display(m === undefined ? status : { view: "settings", mode: m });
  }

  function focusSomething() {
    const win = productWin ?? shellWin;
    if (win === undefined || win.isDestroyed()) {
      if (upstream !== undefined) void openProduct();
      else if (!checkOnly) display(status);
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  app.on("second-instance", () => {
    log("a second copy was started; this one comes forward");
    focusSomething();
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) focusSomething();
  });
  // On macOS the app, and so the server, outlives its windows.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  let stopped = false;
  app.on("before-quit", (e) => {
    if (stopped) return;
    e.preventDefault();
    supervisor.stop().then(() => {
      stopped = true;
      stopUsingServer();
      removeCheckData();
      app.exit(exitCode);
    });
  });
  process.on("SIGTERM", () => app.quit());

  app.whenReady().then(() => {
    hardenSession(shellSession());
    shellSession().protocol.handle("app", (request) => {
      const url = new URL(request.url);
      const file =
        url.host === "shell" && Object.hasOwn(SHELL_FILES, url.pathname)
          ? SHELL_FILES[url.pathname]
          : undefined;
      if (file === undefined) return new Response(null, { status: 404 });
      return new Response(
        readFileSync(join(import.meta.dirname, "shell", file)),
        { headers: { "content-type": TYPES[extname(file)] ?? "" } },
      );
    });
    hardenSession(product());
    registerHandler(
      product(),
      () => upstream,
      jar,
      httpsSender(net, session.fromPartition("upstream"), jar),
      async () => {
        if (upstream !== undefined && secrets !== undefined)
          await signInLocal(upstream, jar, secrets.password);
      },
    );

    const settingsItem: MenuItemConstructorOptions = {
      label: "Settings…",
      accelerator: "CmdOrCtrl+,",
      click: openSettings,
    };
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        process.platform === "darwin"
          ? {
              role: "appMenu",
              submenu: [
                { role: "about" },
                { type: "separator" },
                settingsItem,
                { type: "separator" },
                { role: "hide" },
                { role: "hideOthers" },
                { role: "unhide" },
                { type: "separator" },
                { role: "quit" },
              ],
            }
          : { label: "File", submenu: [settingsItem, { role: "quit" }] },
        { role: "editMenu" },
        { role: "viewMenu" },
        { role: "windowMenu" },
      ]),
    );

    if (checkOnly) {
      // Secrets made in memory never meet a database from an earlier launch.
      const dir = mkdtempSync(join(app.getPath("temp"), "aios-run-"));
      removeCheckData = () => rmSync(dir, { recursive: true, force: true });
      void startServer(newSecrets(), dir);
    } else if (settings.mode === "standalone") void begin();
    else show({ view: "choose" });
  });
}

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { extname, join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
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
import {
  mayCall,
  type RestoreResult,
  restoreRefusal,
  type ShellState,
} from "./ipc.js";
import { trimLog } from "./log.js";
import {
  newSecrets,
  type Secrets,
  type Vault,
  writeSecrets,
} from "./secrets.js";
import { loadSettings, saveSettings } from "./settings.js";
import {
  type BackupContents,
  BackupError,
  backupName,
  keyId,
  launchBackup,
  openBackup,
  readKey,
  sealBackup,
  showKey,
} from "./standalone/backup.js";
import {
  LOCAL_ACCOUNT_EMAIL,
  placeRestore,
  prepareStart,
  recoverRestore,
  restoreLeftovers,
  restorePending,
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
const BACKUP_FILTER = { name: "AIOS backup", extensions: ["aiosbackup"] };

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
  let backupFailed = false;
  let restoring = false;
  let starting = false;
  const vault: Vault = {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (text) => safeStorage.encryptString(text),
    open: (sealed) => safeStorage.decryptString(sealed),
  };
  // A test stops a restore halfway here. app.isPackaged comes first, so a packaged build never reads the variable.
  const stopAfterMove =
    !app.isPackaged && process.env.AIOS_TEST_STOP_AFTER_MOVE === "1";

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
      // The narrowest width the web UI's browser tests check.
      minWidth: 390,
      minHeight: 480,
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
    await backUpAtLaunch();
  }

  /** Decides by `prepareStart`, and starts the server or says why not. */
  async function begin() {
    starting = true;
    try {
      await planAndStart();
    } finally {
      starting = false;
    }
  }

  async function planAndStart() {
    show({ view: "starting" });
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

  /** Settles a restore a crash interrupted, then starts or asks. */
  function launch() {
    let recovered: ReturnType<typeof recoverRestore>;
    try {
      recovered = recoverRestore(userData);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      log(
        `an unfinished restore could not be settled: ${err.code ?? err.name}`,
      );
      show({ view: "blocked", reason: "restore-unfinished" });
      return;
    }
    if (recovered !== "none") log(`an unfinished restore: ${recovered}`);
    if (recovered === "roll-back")
      show({ view: "blocked", reason: "restore-rolled-back" });
    else if (settings.mode === "standalone") void begin();
    else show({ view: "choose" });
  }

  const settingsView = (): ShellState => ({
    view: "settings",
    mode: settings.mode ?? "standalone",
    lastBackupAt: settings.lastBackupAt ?? null,
    backupFailed,
    backupDir: settings.backupDir ?? null,
    appDir: userData,
  });
  const keyOf = (s: Secrets) => Buffer.from(s.backupKey, "base64");

  /** The key, for as long as the person has not confirmed they saved it. */
  const takeBackupKey = () =>
    !checkOnly && secrets !== undefined && !secrets.backupKeySeen
      ? showKey(keyOf(secrets))
      : null;

  function backupKeySeen() {
    if (checkOnly || secrets === undefined || secrets.backupKeySeen) return;
    secrets = { ...secrets, backupKeySeen: true };
    writeSecrets(userData, vault, secrets);
    if (displayed.view === "backup-key") display(settingsView());
  }

  /** Dumps the running database and writes it, sealed, to `path`. */
  async function writeBackup(path: string, s: Secrets) {
    const archive = await supervisor.dump();
    const at = new Date();
    const { pepper, authSecret, password } = s;
    const file = sealBackup(
      {
        secrets: { pepper, authSecret, password },
        archive,
        appVersion: app.getVersion(),
        createdAt: at.toISOString(),
      },
      keyOf(s),
    );
    // A crash mid-write leaves a name no backup has, so a half file is never taken for one.
    const partial = `${path}.partial`;
    try {
      writeFileSync(partial, file, { mode: 0o600, flush: true });
      renameSync(partial, path);
    } catch (e) {
      rmSync(partial, { force: true });
      throw e;
    }
    settings = { ...settings, lastBackupAt: at.toISOString() };
    saveSettings(userData, settings);
  }

  async function backUpAtLaunch() {
    const dir = settings.backupDir;
    const s = secrets;
    if (checkOnly || dir === undefined || s === undefined) return;
    try {
      const plan = launchBackup(
        settings,
        s.backupKeySeen,
        readdirSync(dir),
        keyId(keyOf(s)),
        new Date(),
      );
      if (!plan.write) {
        log(`automatic backup: ${plan.reason}`);
        return;
      }
      await writeBackup(join(dir, plan.name), s);
      for (const name of plan.prune) rmSync(join(dir, name));
      backupFailed = false;
      log("automatic backup written");
    } catch (e) {
      backupFailed = true;
      const err = e as NodeJS.ErrnoException;
      log(`automatic backup failed: ${err.code ?? err.name}`);
    }
  }

  async function backupNow(): Promise<{ path: string } | { cancelled: true }> {
    const s = secrets;
    if (checkOnly || s === undefined)
      throw new Error("the server is not running");
    if (!s.backupKeySeen) {
      // biome-ignore lint/suspicious/noThenProperty: the state's field is named in the plan, and nothing awaits it.
      display({ view: "backup-key", key: showKey(keyOf(s)), then: "backup" });
      return { cancelled: true };
    }
    const folder = settings.backupDir ?? app.getPath("documents");
    const picked = await dialog.showSaveDialog({
      defaultPath: join(folder, backupName(new Date(), keyId(keyOf(s)))),
      filters: [BACKUP_FILTER],
    });
    if (picked.canceled || !picked.filePath) return { cancelled: true };
    await writeBackup(picked.filePath, s);
    display(settingsView());
    return { path: picked.filePath };
  }

  async function chooseBackupFolder(): Promise<string | null> {
    const s = secrets;
    if (checkOnly || s === undefined) return null;
    if (!s.backupKeySeen) {
      // biome-ignore lint/suspicious/noThenProperty: the state's field is named in the plan, and nothing awaits it.
      display({ view: "backup-key", key: showKey(keyOf(s)), then: "folder" });
      return null;
    }
    const picked = await dialog.showOpenDialog({
      defaultPath: settings.backupDir ?? app.getPath("documents"),
      properties: ["openDirectory", "createDirectory"],
    });
    const dir = picked.canceled ? undefined : picked.filePaths[0];
    if (dir === undefined) return null;
    settings = { ...settings, backupDir: dir };
    saveSettings(userData, settings);
    display(settingsView());
    return dir;
  }

  /** Opens the backup first, so a wrong file or key changes nothing. Then the steps in `placeRestore`. */
  async function restore(typed: unknown): Promise<RestoreResult> {
    if (checkOnly) return { error: "CANCELLED" };
    const refusal = () =>
      restoreRefusal({
        starting,
        restoring,
        pending: restorePending(userData),
        leftovers: restoreLeftovers(userData),
      });
    const refused = refusal();
    if (refused !== null) return refused;
    const picked = await dialog.showOpenDialog({
      defaultPath: settings.backupDir ?? app.getPath("documents"),
      properties: ["openFile"],
      filters: [BACKUP_FILTER],
    });
    const path = picked.canceled ? undefined : picked.filePaths[0];
    if (path === undefined) return { error: "CANCELLED" };
    // A key that does not parse is still tried: no key opens a file that is not a backup.
    const key = readKey(String(typed)) ?? randomBytes(32);
    let contents: BackupContents;
    try {
      contents = openBackup(readFileSync(path), key, app.getVersion());
    } catch (e) {
      if (e instanceof BackupError) return { error: e.code };
      const err = e as NodeJS.ErrnoException;
      log(`a backup could not be read: ${err.code ?? err.name}`);
      return { error: "NOT_A_BACKUP" };
    }
    // Again: a start or a restore may have begun while the dialog was open.
    const late = refusal();
    if (late !== null) return late;
    restoring = true;
    let refusedLate = false;
    try {
      show({ view: "starting" });
      productWin?.close();
      await supervisor.stop();
      stopUsingServer();
      secrets = undefined;
      const placed = await placeRestore(
        userData,
        {
          secrets: {
            ...contents.secrets,
            backupKey: key.toString("base64"),
            backupKeySeen: true,
          },
          vault,
          database: (into) => supervisor.restore(into, contents.archive),
        },
        stopAfterMove
          ? async () => {
              log("stopping after the move, for a test");
              app.exit(1);
              await new Promise(() => {});
            }
          : undefined,
      );
      if (placed !== "done") {
        // Found after the checks above; placeRestore changed nothing.
        log(`the restore was refused: ${placed}`);
        show({
          view: "blocked",
          reason:
            placed === "DATA_EXISTS"
              ? "restore-leftovers"
              : "restore-unfinished",
        });
        refusedLate = true;
        throw new Error(placed);
      }
    } catch (e) {
      if (refusedLate) throw e;
      const err = e as NodeJS.ErrnoException;
      log(`the restore did not finish: ${err.code ?? err.name}`);
      // placeRestore has put everything back unless its own roll-back failed: then the marker is still there.
      let settled = true;
      try {
        recoverRestore(userData);
      } catch {
        settled = false;
      }
      show({
        view: "blocked",
        reason: settled ? "restore-rolled-back" : "restore-unfinished",
      });
      throw new Error("the restore did not finish");
    } finally {
      restoring = false;
    }
    log("restored from a backup");
    if (settings.mode !== "standalone") {
      settings = { ...settings, mode: "standalone" };
      saveSettings(userData, settings);
    }
    void begin();
    return { ok: true };
  }

  const serve = (channel: string, fn: (...args: unknown[]) => unknown) =>
    ipcMain.handle(channel, (e, ...args: unknown[]) => {
      if (!mayCall(channel, e.senderFrame?.url ?? "", mode())) {
        log(`refused IPC ${channel}`);
        throw new Error("refused");
      }
      return fn(...args);
    });
  serve("shell:state", () => displayed);
  serve("shell:choose-standalone", () => {
    if (status.view !== "choose") return;
    settings = { ...settings, mode: "standalone" };
    saveSettings(userData, settings);
    void begin();
  });
  serve("shell:retry", () => {
    if (status.view !== "blocked") return;
    if (status.reason === "server-stopped") void begin();
    // A restore's own pages settle any marker first, as a launch does.
    else if (status.reason.startsWith("restore-")) launch();
  });
  serve("shell:take-backup-key", takeBackupKey);
  serve("shell:backup-key-seen", backupKeySeen);
  serve("shell:backup-now", backupNow);
  serve("shell:choose-backup-folder", chooseBackupFolder);
  serve("shell:restore", restore);
  serve("app:take-backup-key", takeBackupKey);
  serve("app:backup-key-seen", backupKeySeen);

  function openSettings() {
    display(settings.mode === undefined ? status : settingsView());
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
    } else launch();
  });
}

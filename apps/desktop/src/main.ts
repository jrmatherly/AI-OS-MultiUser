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
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from "electron";
import {
  ADDRESS_ERRORS,
  parseAddress,
  probe,
  probeMessage,
} from "./connect/address.js";
import {
  type Connect,
  createConnect,
  createFileStorage,
  LOCK_UNCONFIRMED,
  linkFromArgs,
  linkShape,
  openWhenReady,
  registerLinkScheme,
  SESSION_ENDED,
  saveSession,
  sealed,
  signedOutState,
  WAIT_MS,
} from "./connect/client.js";
import {
  abortedByNavigation,
  hardenSession,
  hardenWindow,
  mayOpenExternally,
  menuTemplate,
} from "./harden.js";
import {
  mayCall,
  type RestoreResult,
  restoreRefusal,
  type ShellState,
  type UpdateState,
} from "./ipc.js";
import { trimLog } from "./log.js";
import {
  type Keychain,
  newSecrets,
  type Secrets,
  testKeychain,
  writeSecrets,
} from "./secrets.js";
import { loadSettings, saveSettings } from "./settings.js";
import { checkFault, honoursCheckOnly, releaseSignature } from "./signature.js";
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
  nothingHere,
  placeRestore,
  prepareStart,
  processEnv,
  recoverRestore,
  restoreLeftovers,
  restorePending,
  type StartPlan,
  signInLocal,
  standaloneEnv,
} from "./standalone/first-run.js";
import { createSupervisor } from "./standalone/supervisor.js";
import { APP_ORIGIN, type Upstream } from "./transport/forward.js";
import {
  httpsSender,
  type RequestUpstream,
  registerHandler,
  type SendHttps,
} from "./transport/handler.js";
import { CookieJar } from "./transport/jar.js";
import { socketName } from "./transport/socket.js";
import {
  notesBlocks,
  opensByItself,
  startUpdates,
  testUpdater,
  titleWith,
  UPDATE_MENU_LABEL,
  type Updater,
  type Updates,
  updatePlan,
} from "./update.js";

/** Why the last signature check could not answer, for the log. */
let signatureFault = "";
const signature = () =>
  releaseSignature(process.platform, process.execPath, (...args) => {
    const r = spawnSync(...args);
    signatureFault = checkFault(r);
    return r;
  });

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

// A test run on a developer's computer: no window is shown and the app stays out of the Dock, so it never takes
// the screen or the keyboard from the person at it. app.isPackaged comes first, so a packaged build never reads the variable.
const testBackground =
  !app.isPackaged && process.env.AIOS_TEST_BACKGROUND === "1";
if (testBackground) app.dock?.hide();

// First, before anything reads the data folder: a second copy only wakes the first.
if (app.requestSingleInstanceLock()) main();
else app.quit();

function main() {
  const userData = app.getPath("userData");
  const dataDir = join(userData, "data");
  // An unsigned macOS build cannot rely on secure storage (a rebuild prompts for
  // the keychain), so the packaged check runs the server on a throwaway folder
  // with secrets made in memory.
  // An unpackaged build is never a release, whoever signed its Electron (on Windows, Electron's own publisher).
  const asked = app.commandLine.hasSwitch("check-only");
  const signed = asked && app.isPackaged ? signature() : "unsigned";
  const checkOnly = asked && honoursCheckOnly(signed);
  if (!checkOnly) registerLinkScheme(app);
  // --check-only is a check too: its window loads without being shown.
  const background = testBackground || checkOnly;
  if (checkOnly) app.dock?.hide();

  const logFile = join(userData, "logs", "app.log");
  mkdirSync(join(userData, "logs"), { recursive: true });
  trimLog(logFile);
  const log = (line: string) =>
    appendFileSync(logFile, `${new Date().toISOString()} ${line.trimEnd()}\n`);
  if (asked && !checkOnly)
    log(
      `--check-only refused: the signature is ${signed}${signed === "unknown" ? ` (the check: ${signatureFault})` : ""}`,
    );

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
  const keychain: Keychain = testKeychain(app.isPackaged, process.env) ?? {
    available: () => safeStorage.isEncryptionAvailable(),
    seal: (text) => safeStorage.encryptString(text),
    open: (sealed) => safeStorage.decryptString(sealed),
  };
  let updates: Updates | undefined;
  // The update window waits here until the notes window is open, so it never replaces first run or a sign-in.
  let updateWanted = false;
  let updateDecided: string | undefined;
  // The version an install was refused for before this launch. Said once, in the update window.
  const updateFailed = settings.updateFailed;
  // On from the first update found until the app quits: an installed update restarts it.
  let indicating = false;
  // Connect mode: the chosen server, its sign-in, and the browser's deadline.
  let server: string | undefined;
  let connect: Connect | undefined;
  let giveUp: NodeJS.Timeout | undefined;
  let checkingAddress = false;
  let sendHttps: SendHttps = () => Promise.reject(new Error("not ready"));
  // biome-ignore lint/correctness/noUnusedVariables: the vault window's session sends through it, from the next task on.
  let requestUpstream: RequestUpstream = () =>
    Promise.reject(new Error("not ready"));
  const sessionStore = () =>
    sealed(createFileStorage(join(userData, "connect.json")), keychain);
  // New at each launch, so a copy an AI app keeps stops working at quit. Shown only in the settings view.
  const connectorToken = randomBytes(32).toString("base64url");
  let connectorOpen = false;
  let connectorError: "PORT_IN_USE" | "NOT_OPENED" | undefined;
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
          env: processEnv(process.platform, process.env),
        },
      );
      child.stdout?.on("data", (b: Buffer) => log(b.toString()));
      child.stderr?.on("data", (b: Buffer) => log(b.toString()));
      return child;
    },
    log,
  });

  const stopUsingServer = () => {
    connectorOpen = false;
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
    dropProduct();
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

  function setMenu() {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        menuTemplate(
          process.platform,
          app.isPackaged,
          {
            label: "Settings…",
            accelerator: "CmdOrCtrl+,",
            click: openSettings,
          },
          indicating
            ? { label: UPDATE_MENU_LABEL, click: openUpdate }
            : undefined,
        ),
      ),
    );
  }

  /** The update indicator on one window: its title, and on Windows the taskbar's overlay. */
  function indicate(win: BrowserWindow) {
    win.setTitle(titleWith(win.getTitle(), true));
    if (process.platform === "win32")
      win.setOverlayIcon(
        nativeImage.createFromPath(
          join(import.meta.dirname, "shell", "update-dot.png"),
        ),
        "Update available",
      );
  }

  /** Every window comes through here, so one opened later carries the indicator too. */
  function watchTitle(win: BrowserWindow) {
    win.on("page-title-updated", (e, title) => {
      if (!indicating) return;
      e.preventDefault();
      win.setTitle(titleWith(title, true));
    });
    if (indicating) indicate(win);
  }

  /** The menu item, the Dock badge and the titles. Nothing turns it off. */
  function showIndicator() {
    if (indicating) return;
    indicating = true;
    setMenu();
    app.dock?.setBadge("1");
    for (const win of BrowserWindow.getAllWindows()) indicate(win);
  }

  function shellWindow(): BrowserWindow {
    if (shellWin !== undefined && !shellWin.isDestroyed()) return shellWin;
    const win = new BrowserWindow({
      width: 560,
      height: 440,
      show: !background,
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
    watchTitle(win);
    win.on("closed", () => {
      if (shellWin !== win) return;
      shellWin = undefined;
      // Nothing is displayed any more: a later change must not redraw, and so reopen, what the person closed.
      displayed = status;
    });
    win.loadURL(`${SHELL_ORIGIN}/`).catch(loadFailed);
    shellWin = win;
    return win;
  }

  /** Forgotten before it closes, so nothing in between can be sent to a window that is going away. */
  function closeShell() {
    const win = shellWin;
    shellWin = undefined;
    displayed = status;
    win?.close();
  }

  /** Shows `state` in the shell window, opening it when needed. */
  function display(state: ShellState) {
    displayed = state;
    log(
      `shell: ${state.view}${state.view === "blocked" ? ` ${state.reason}` : ""}`,
    );
    const win = shellWindow();
    win.webContents.send("shell:state-changed", state);
    if (!background) win.show();
  }
  const show = (state: ShellState) => {
    status = state;
    if (!checkOnly) display(state);
  };

  /** Every opener comes here: in connect mode the window opens only when the session is ready. */
  const openProduct = (): Promise<boolean> =>
    openWhenReady(mode(), upstream?.kind, connect?.access(), showProduct);

  /** The session or the server is gone: destroy, so a page's beforeunload cannot keep the window open. */
  function dropProduct() {
    if (productWin !== undefined && !productWin.isDestroyed())
      productWin.destroy();
  }

  /** Opens or closes the connector port to match the settings. Standalone's own server only, never --check-only. */
  async function applyConnector() {
    if (checkOnly || upstream?.kind !== "socket") return;
    const { enabled, port } = settings.connector;
    const state = await supervisor.connector(
      enabled ? { port, token: connectorToken } : null,
    );
    connectorOpen = state.open;
    connectorError =
      enabled && !state.open ? (state.error ?? "NOT_OPENED") : undefined;
    log(
      `connector port: ${state.open ? `open on 127.0.0.1:${port}` : (state.error ?? "closed")}`,
    );
    if (enabled && !state.open) {
      settings = { ...settings, connector: { enabled: false, port } };
      saveSettings(userData, settings);
    }
  }

  async function showProduct() {
    if (productWin !== undefined && !productWin.isDestroyed()) {
      if (!background) productWin.focus();
      return;
    }
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      show: !background,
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
    watchTitle(win);
    win.on("closed", () => {
      if (productWin === win) productWin = undefined;
    });
    if (mode() === "connect") {
      // The web UI goes to /sign-in after a 401 or a sign-out; signing in happens in the browser.
      const toSignIn = (_e: unknown, url: string) => {
        if (URL.parse(url)?.pathname === "/sign-in") signedOut();
      };
      win.webContents.on("did-navigate", toSignIn);
      win.webContents.on("did-navigate-in-page", toSignIn);
    }
    productWin = win;
    if (displayed.view !== "update") closeShell();
    try {
      await win.loadURL(`${APP_ORIGIN}/personal`);
      log("window loaded");
    } catch (e) {
      loadFailed(e);
    }
    // Not when a sign-in or a failed load took this window away while it loaded.
    if (updateWanted && productWin === win && !win.isDestroyed()) openUpdate();
  }

  async function startServer(s: Secrets, dir: string) {
    socket = socketName(process.platform, app.getPath("temp"));
    const token = randomBytes(32).toString("base64url");
    const stopAndBlock = async () => {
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
      await stopAndBlock();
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
      await stopAndBlock();
      return;
    }
    if (!checkOnly && !settings.notesMade) {
      settings = { ...settings, notesMade: true };
      saveSettings(userData, settings);
    }
    await openProduct();
    if (settings.connector.enabled) await applyConnector();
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
      plan = prepareStart(userData, dataDir, keychain);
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
    else if (settings.mode === "standalone") {
      // A person whose notes are gone is offered a restore before a first run makes new keys.
      if (settings.notesMade && nothingHere(userData))
        show({ view: "no-notes" });
      else void begin();
    } else if (settings.mode === "connect") {
      const parsed = parseAddress(settings.serverUrl ?? "");
      if ("error" in parsed) show({ view: "connect-address" });
      else void useServer(parsed.origin);
    } else show({ view: "choose" });
  }

  /** The one call of shell.openExternal: the chosen server's pages and the release page only. */
  async function openExternal(url: string) {
    if (!mayOpenExternally(url, server === undefined ? {} : { server }))
      throw new Error("refused");
    await shell.openExternal(url);
  }

  function showSignedOut(error?: string, notice?: string) {
    if (server === undefined || connect === undefined) return;
    const state = signedOutState(server, connect);
    show({
      ...state,
      ...(error !== undefined && { error }),
      ...(notice !== undefined && { notice }),
    });
  }

  /** Connects to `origin`, with the session saved for it if there is one. */
  async function useServer(origin: string) {
    server = origin;
    upstream = { kind: "https", origin };
    connect = createConnect({
      origin,
      storage: sessionStore(),
      openExternal,
      jar,
      now: Date.now,
      send: sendHttps,
    });
    try {
      connect.resume();
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      log(`the saved session could not be read: ${err.code ?? err.name}`);
    }
    if (connect.access() === "signed-out") {
      showSignedOut();
      return;
    }
    await lockThenOpen(connect, origin);
  }

  /** A saved session may still hold the personal space's key on the server, so it is locked first. */
  async function lockThenOpen(c: Connect, origin: string) {
    let status: number | null = null;
    try {
      const r = await sendHttps(`${origin}/api/personal/lock`, {
        method: "POST",
        headers: { origin, cookie: jar.header() ?? "" },
        body: null,
      });
      await r.body?.cancel();
      status = r.status;
    } catch (e) {
      log(`the personal space lock was not sent: ${(e as Error).name}`);
    }
    const now = c.lockAnswered(status);
    log(`the personal space lock at launch: ${status ?? "no answer"}, ${now}`);
    // Another server was chosen while the lock was on its way.
    if (c !== connect) return;
    if (now === "ready") await openProduct();
    else if (now === "signed-out") signedOut(SESSION_ENDED);
    else showSignedOut(LOCK_UNCONFIRMED);
  }

  /** `reason` only when the server ended a session the app held: the person's own sign-out needs none. */
  function signedOut(reason?: string) {
    connect?.forget();
    showSignedOut(undefined, reason);
    dropProduct();
  }

  async function onLink(url: string) {
    // In every mode, before anything can drop it: the one record of what the system handed over.
    log(`a link arrived: ${linkShape(url)}`);
    if (connect === undefined) return;
    const result = await connect.handleCallback(url);
    log(`sign-in link: ${result}`);
    if (result === "signed-in") {
      clearTimeout(giveUp);
      await openProduct();
    } else if (result === "failed")
      showSignedOut("The sign-in did not finish. Try again.");
  }

  const settingsView = (): ShellState => {
    const update = updates?.state();
    return {
      view: "settings",
      mode: settings.mode ?? "standalone",
      lastBackupAt: settings.lastBackupAt ?? null,
      backupFailed,
      backupDir: settings.backupDir ?? null,
      appDir: userData,
      server: settings.serverUrl ?? null,
      ...(update !== undefined && { update }),
    };
  };
  const updateView = (update: UpdateState): ShellState => ({
    view: "update",
    update,
    blocks: notesBlocks(update.notes),
    installFailed: update.version === updateFailed,
  });

  /** The update window, with the state as it is now: one that waited may meet an update that became ready meanwhile. */
  function openUpdate() {
    const update = updates?.state();
    if (update === undefined) return;
    updateWanted = false;
    display(updateView(update));
    log(`update window: opened ${update.version}`);
    if (
      settings.updateShown === update.version &&
      settings.updateFailed === undefined
    )
      return;
    const { updateFailed: _, ...rest } = settings;
    settings = { ...rest, updateShown: update.version };
    try {
      saveSettings(userData, settings);
    } catch (e) {
      // The window may open again at the next launch, and nothing else.
      const err = e as NodeJS.ErrnoException;
      log(`the shown update could not be saved: ${err.code ?? err.name}`);
    }
  }

  function onUpdate(update: UpdateState, foundAtLaunch: boolean) {
    showIndicator();
    if (shellWin !== undefined && !shellWin.isDestroyed()) {
      if (displayed.view === "settings") display(settingsView());
      else if (displayed.view === "update") display(updateView(update));
    }
    if (updateDecided === update.version) return;
    updateDecided = update.version;
    if (
      !opensByItself(
        foundAtLaunch,
        update.version,
        settings.updateShown,
        updateFailed,
      )
    ) {
      log(
        `update window: not opened for ${update.version}: ${foundAtLaunch ? "already shown" : "found by a later check"}`,
      );
      return;
    }
    if (productWin !== undefined && !productWin.isDestroyed()) openUpdate();
    else updateWanted = true;
  }

  const keyOf = (s: Secrets) => Buffer.from(s.backupKey, "base64");

  /** The key, for as long as the person has not confirmed they saved it. */
  const takeBackupKey = () =>
    !checkOnly && secrets !== undefined && !secrets.backupKeySeen
      ? showKey(keyOf(secrets))
      : null;

  function backupKeySeen() {
    if (checkOnly || secrets === undefined || secrets.backupKeySeen) return;
    secrets = { ...secrets, backupKeySeen: true };
    writeSecrets(userData, keychain, secrets);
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
    const typedKey = readKey(String(typed));
    const key = typedKey ?? randomBytes(32);
    let contents: BackupContents;
    try {
      contents = openBackup(readFileSync(path), key, app.getVersion());
    } catch (e) {
      if (e instanceof BackupError)
        return {
          error:
            e.code === "WRONG_KEY" && typedKey === null ? "NOT_A_KEY" : e.code,
        };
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
      dropProduct();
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
          keychain,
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
    // As "Forget this server" does, so a late sign-in link cannot replace the local session; serverUrl stays saved.
    clearTimeout(giveUp);
    try {
      connect?.forget();
    } catch (e) {
      // The exchange is already cut off; only the saved session's removal failed, and the start must go on.
      log(`the saved session could not be removed: ${(e as Error).name}`);
    }
    connect = undefined;
    server = undefined;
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
    if (status.view !== "choose" && status.view !== "no-notes") return;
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
  serve("shell:choose-connect", async (typed) => {
    if (status.view !== "choose" && status.view !== "connect-address") return;
    if (checkingAddress) return;
    checkingAddress = true;
    try {
      await chooseConnect(String(typed));
    } finally {
      checkingAddress = false;
    }
  });
  async function chooseConnect(typed: string) {
    const parsed = parseAddress(String(typed));
    if ("error" in parsed) {
      show({ view: "connect-address", error: ADDRESS_ERRORS[parsed.error] });
      return;
    }
    // Its own partition: the upstream's takes redirect cookies into the jar.
    const answer = await probe(parsed.origin, (url, init) =>
      session.fromPartition("probe").fetch(String(url), {
        ...init,
        credentials: "omit",
      }),
    );
    // Another choice (this computer only, a restore) was made while the address was checked.
    if (status.view !== "choose" && status.view !== "connect-address") {
      log("an address check ended after another choice; it changes nothing");
      return;
    }
    if (answer !== "ok") {
      show({
        view: "connect-address",
        error: probeMessage(answer, parsed.origin),
      });
      return;
    }
    settings = { ...settings, mode: "connect", serverUrl: parsed.origin };
    saveSettings(userData, settings);
    await useServer(parsed.origin);
  }
  serve("shell:sign-in", async () => {
    if (status.view !== "signed-out" || connect === undefined) return;
    // A saved session whose lock was not confirmed: ask the server again.
    if (connect.access() === "unconfirmed" && server !== undefined) {
      await lockThenOpen(connect, server);
      return;
    }
    await connect.signIn();
    showSignedOut();
    clearTimeout(giveUp);
    giveUp = setTimeout(() => {
      if (status.view === "signed-out") showSignedOut();
    }, WAIT_MS);
  });
  serve("shell:forget-server", () => {
    if (settings.mode !== "connect") return;
    connect?.forget();
    connect = undefined;
    server = undefined;
    upstream = undefined;
    const { serverUrl: _, ...rest } = settings;
    settings = rest;
    saveSettings(userData, settings);
    show({ view: "connect-address" });
    dropProduct();
  });
  // Each mode keeps its own state: the data folder and the saved server both stay.
  serve("shell:switch-mode", () => {
    if (settings.mode === undefined || starting || restoring) return;
    settings = {
      ...settings,
      mode: settings.mode === "standalone" ? "connect" : "standalone",
    };
    saveSettings(userData, settings);
    app.relaunch();
    app.quit();
  });
  serve("shell:connector", () => {
    const { enabled, port } = settings.connector;
    return {
      enabled,
      port,
      open: connectorOpen,
      ...(connectorOpen && {
        command: `claude mcp add --transport http aios http://127.0.0.1:${port}/mcp --header "Authorization: Bearer ${connectorToken}"`,
      }),
      ...(connectorError !== undefined && { error: connectorError }),
    };
  });
  serve("shell:set-connector", async (enabled, port) => {
    if (settings.mode !== "standalone" || typeof enabled !== "boolean") return;
    const p = port === undefined ? settings.connector.port : port;
    if (!Number.isInteger(p) || (p as number) < 1 || (p as number) > 65535)
      throw new Error("refused");
    settings = {
      ...settings,
      connector: { enabled, port: p as number },
    };
    saveSettings(userData, settings);
    connectorError = undefined;
    await applyConnector();
  });
  serve("shell:install-update", async () => {
    if (starting || restoring) return { error: "BUSY" };
    log("update install asked");
    await updates?.install(async () => {
      await shutDown();
      // A page that holds its unload must not keep the restart from happening.
      dropProduct();
    });
  });
  serve("shell:open-release-page", async () => {
    const u = updates?.state();
    if (u?.kind === "available") await openExternal(u.url);
  });
  serve("shell:back", () => {
    if (displayed.view !== "settings" && displayed.view !== "update") return;
    if (productWin !== undefined && !productWin.isDestroyed()) {
      closeShell();
      if (!background) productWin.focus();
    } else if (upstream !== undefined)
      // The notes window was closed while the server runs: bring it back, as the Dock icon does. It opens before
      // the shell closes, so some window is always open.
      void openProduct().then((opened) => {
        if (opened) closeShell();
        else display(status);
      });
    else display(status);
  });
  serve("app:take-backup-key", takeBackupKey);
  serve("app:backup-key-seen", backupKeySeen);

  function openSettings() {
    display(settings.mode === undefined ? status : settingsView());
  }

  function focusSomething() {
    const win = productWin ?? shellWin;
    if (win === undefined || win.isDestroyed()) {
      if (upstream !== undefined)
        void openProduct().then((opened) => {
          if (!opened && !checkOnly) display(status);
        });
      else if (!checkOnly) display(status);
      return;
    }
    if (background) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  app.on("second-instance", (_e, argv) => {
    log("a second copy was started; this one comes forward");
    focusSomething();
    // Windows hands the sign-in link to a second copy; macOS sends open-url.
    const link = linkFromArgs(argv);
    if (link !== undefined) void onLink(link);
  });
  app.on("open-url", (e, url) => {
    e.preventDefault();
    void onLink(url);
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) focusSomething();
  });
  // On macOS the app, and so the server, outlives its windows.
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  let stopped = false;
  /** Saves connect mode's session and stops the server: before a quit, and before an update restarts the app. */
  async function shutDown() {
    // The jar takes the server's refreshed cookies as the app runs. After a
    // restore it holds the local session instead, which must not be saved.
    if (
      server !== undefined &&
      upstream?.kind === "https" &&
      connect !== undefined &&
      connect.access() !== "signed-out"
    )
      try {
        saveSession(sessionStore(), server, jar);
      } catch (e) {
        log(`the session could not be saved: ${(e as Error).name}`);
      }
    await supervisor.stop();
    stopped = true;
    stopUsingServer();
    removeCheckData();
  }
  app.on("before-quit", (e) => {
    if (stopped) return;
    e.preventDefault();
    void shutDown().then(() => app.exit(exitCode));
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
    sendHttps = httpsSender(
      net,
      session.fromPartition("upstream"),
      jar,
      () => upstream?.origin,
    );
    requestUpstream = registerHandler(
      product(),
      () => upstream,
      jar,
      sendHttps,
      async () => {
        if (upstream !== undefined && secrets !== undefined)
          await signInLocal(upstream, jar, secrets.password);
      },
      () => {
        if (mode() !== "connect") return;
        const access = connect?.access();
        // Already signed out, by the person or by an earlier 401: a late answer must not clear the reason shown.
        if (access === "signed-out") return;
        signedOut(access === "ready" ? SESSION_ENDED : undefined);
      },
    );

    setMenu();

    // Never in --check-only: that run must not reach GitHub or change the app.
    const fake = testUpdater(app.isPackaged, process.env);
    updates = startUpdates(
      checkOnly
        ? "off"
        : (fake?.plan ??
            updatePlan(
              process.platform,
              app.isPackaged,
              // Windows ignores the signature, so it never pays for a PowerShell start here.
              process.platform === "darwin" && app.isPackaged
                ? signature()
                : "unknown",
            )),
      fake?.make ??
        ((): Updater =>
          (
            createRequire(import.meta.url)(
              "electron-updater",
            ) as typeof import("electron-updater")
          ).autoUpdater),
      {
        log,
        onChange: onUpdate,
        // The server is stopped: start again on this version rather than sit with nothing running.
        installFailed: () => {
          // The next launch opens the update window to say so: otherwise the person only sees the app come back.
          const version = updates?.state()?.version;
          if (version !== undefined)
            try {
              settings = { ...settings, updateFailed: version };
              saveSettings(userData, settings);
            } catch (e) {
              const err = e as NodeJS.ErrnoException;
              log(
                `the failed install could not be noted: ${err.code ?? err.name}`,
              );
            }
          app.relaunch();
          app.exit(0);
        },
      },
    );

    if (checkOnly) {
      // Secrets made in memory never meet a database from an earlier launch.
      const dir = mkdtempSync(join(app.getPath("temp"), "aios-run-"));
      removeCheckData = () => rmSync(dir, { recursive: true, force: true });
      void startServer(newSecrets(), dir);
    } else launch();
  });
}

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { InvalidPathError } from "@aios/core/device";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from "electron";
import { createAssistant } from "./assistant/assistant.js";
import { closeLeftover, openMemoryDisk } from "./assistant/memory-disk.js";
import { checkKey, freePort, testOverrides } from "./assistant/model.js";
import {
  checkProgram,
  ensureProgram,
  haveProgram,
  pathOf,
  removeProgram,
} from "./assistant/program.js";
import { codeOf, StepError } from "./assistant/step.js";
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
  admits,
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
import { loadSettings, type Settings, saveSettings } from "./settings.js";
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
  setAssistantLimit,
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
import {
  MistypedRecoveryKeyError,
  RecoveryKeyError,
  WrongPassphraseError,
  WrongRecoveryKeyError,
} from "./vault/key.js";
import { RemoteError, remoteOf } from "./vault/remote.js";
import {
  createVaultSession,
  KeyNotThisVaultError,
  PassphraseRuleError,
} from "./vault/session.js";
import {
  PathTakenInVaultError,
  StaleInVaultError,
  VaultLockedError,
  VaultTooLargeError,
} from "./vault/store.js";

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
  ".svg": "image/svg+xml",
};

const VAULT_ORIGIN = "app://vault";
// A header, since a meta tag cannot carry frame-ancestors.
const VAULT_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

/** What the vault window shows for an error: a code, never a message that holds what was typed. */
const VAULT_CODES: [new (...a: never[]) => Error, string][] = [
  [WrongPassphraseError, "WRONG_PASSPHRASE"],
  [RecoveryKeyError, "RECOVERY_KEY_MALFORMED"],
  [MistypedRecoveryKeyError, "RECOVERY_KEY_MISTYPED"],
  [WrongRecoveryKeyError, "WRONG_RECOVERY_KEY"],
  [KeyNotThisVaultError, "KEY_NOT_THIS_VAULT"],
  [VaultLockedError, "LOCKED"],
  [PathTakenInVaultError, "PATH_TAKEN"],
  [VaultTooLargeError, "TOO_LARGE"],
  [InvalidPathError, "INVALID_PATH"],
];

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
  const logFile = join(userData, "logs", "app.log");
  mkdirSync(join(userData, "logs"), { recursive: true });
  trimLog(logFile);
  const log = (line: string) =>
    appendFileSync(logFile, `${new Date().toISOString()} ${line.trimEnd()}\n`);
  // Another program of this user could read the vault window through the debugger.
  if (
    app.isPackaged &&
    (app.commandLine.hasSwitch("remote-debugging-port") ||
      app.commandLine.hasSwitch("remote-debugging-pipe"))
  ) {
    log("started with a remote-debugging switch: quitting");
    app.exit(1);
    return;
  }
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
  let requestUpstream: RequestUpstream = () =>
    Promise.reject(new Error("not ready"));
  const vault = createVaultSession({
    remote: remoteOf((...a) => requestUpstream(...a)),
    keychain,
    userData,
    origin: () =>
      mode() === "connect"
        ? server
        : upstream?.kind === "socket"
          ? "standalone"
          : undefined,
  });
  let vaultWin: BrowserWindow | undefined;
  // The path of the note whose form holds unsaved text, as the vault window reports it.
  let dirtyPath: string | undefined;
  // A quit waits for the vault window's "Close without saving?" and goes on once the window has closed.
  let quitAfterVault = false;
  // Set while a quit is to start the app again, in another mode when it names one. Dropped when the person stays.
  let restartAs: Pick<Settings, "mode"> | undefined;
  let vaultProxy: Promise<void> | undefined;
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

  const overrides = testOverrides(app.isPackaged, process.env);
  const assistantDir = join(userData, "assistant");
  const memory = join(assistantDir, "memory");
  const assistant = createAssistant({
    supported:
      !checkOnly && process.platform === "darwin" && process.arch === "arm64",
    settings: () => settings,
    save: (changed) => {
      const { assistant: _, ...rest } = settings;
      // Forgotten even when the file cannot be written: it would leave the assistant on with no limit.
      if (changed === undefined) settings = rest;
      const next = { ...rest, ...(changed && { assistant: changed }) };
      saveSettings(userData, next);
      settings = next;
    },
    key: () => secrets?.modelKey,
    opened: () => secrets !== undefined,
    storeKey: (modelKey) => {
      if (secrets === undefined) throw new Error("the server is not running");
      const { modelKey: _, ...rest } = secrets;
      const next = { ...rest, ...(modelKey !== undefined && { modelKey }) };
      writeSecrets(userData, keychain, next);
      secrets = next;
    },
    checkKey: (key) =>
      checkKey(key, fetch, overrides.keyCheck, (code) =>
        log(`assistant: the key was not checked: ${code}`),
      ),
    port: async () => overrides.port ?? freePort(),
    serverEnv: overrides.server,
    program: {
      have: () => haveProgram(assistantDir),
      check: () => checkProgram(assistantDir),
      ensure: (onProgress, signal) =>
        // net.fetch follows the Mac's proxy settings, and Node's does not.
        ensureProgram(assistantDir, onProgress, signal, (url, init) =>
          net.fetch(overrides.download ?? url, init),
        ),
      remove: () => removeProgram(assistantDir),
    },
    disk: {
      at: memory,
      open: () => openMemoryDisk(memory),
      clear: () => closeLeftover(memory, pathOf(assistantDir)),
    },
    log,
    changed: () => {
      if (shellWin !== undefined && !shellWin.isDestroyed())
        shellWin.webContents.send("shell:assistant-changed", assistant.state());
    },
  });

  const stopUsingServer = () => {
    connectorOpen = false;
    upstream = undefined;
    socket?.cleanup();
    socket = undefined;
  };

  supervisor.onExit((expected) => {
    stopUsingServer();
    vault.lock("session-changed");
    // One that ends while it is tried with the assistant is started again without it.
    if (expected || assistant.trying()) return;
    assistant.serverEnded();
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
  // No persist: prefix, so nothing of the vault window rests on disk.
  const vaultSession = () => session.fromPartition("vault");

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
          { label: "Vault…", click: () => void openVault() },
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
      // As the notes window's.
      minWidth: 390,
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

  // A closing window's contents go before the window does, and it must not be taken for an open vault.
  const liveVault = () =>
    vaultWin !== undefined &&
    !vaultWin.isDestroyed() &&
    !vaultWin.webContents.isDestroyed()
      ? vaultWin
      : undefined;

  /** One vault window at a time, and only while a session is ready. */
  async function openVault() {
    const open = liveVault();
    if (open !== undefined) {
      if (!background) open.focus();
      return;
    }
    if (
      upstream === undefined ||
      (mode() === "connect" && connect?.access() !== "ready")
    )
      return;
    await vaultProxy;
    if (liveVault() !== undefined) return;
    const win = new BrowserWindow({
      width: 900,
      height: 700,
      show: !background,
      title: "Vault",
      webPreferences: {
        session: vaultSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        devTools: !app.isPackaged,
        preload: join(import.meta.dirname, "preload-vault.cjs"),
      },
    });
    win.setContentProtection(true);
    hardenWindow(win, VAULT_ORIGIN);
    // The title is the app's, so a page cannot draw a lookalike of another window.
    win.on("page-title-updated", (e) => e.preventDefault());
    if (indicating) indicate(win);
    win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    let leaving = false;
    win.on("close", (e) => {
      const path = dirtyPath;
      if (leaving || path === undefined) return;
      e.preventDefault();
      void dialog
        .showMessageBox(win, {
          type: "question",
          message: "Close without saving?",
          detail: `Your changes to ${path} will be lost.`,
          buttons: ["Close", "Keep editing"],
          defaultId: 1,
          cancelId: 1,
        })
        .then(({ response }) => {
          // Gone meanwhile, with the vault's lock. A quit that waited for it goes on.
          if (win.isDestroyed()) return;
          if (response !== 0) {
            quitAfterVault = false;
            restartAs = undefined;
            return;
          }
          leaving = true;
          win.close();
        });
    });
    // Not on "closed", which comes after this on a close: a vault opened again in between has replaced vaultWin by
    // then, so the lock would be skipped and the new window would open unlocked.
    win.webContents.once("destroyed", () => {
      if (vaultWin !== win) return;
      vaultWin = undefined;
      dirtyPath = undefined;
      vault.lock("asked");
    });
    win.on("closed", () => {
      if (quitAfterVault) app.quit();
    });
    vaultWin = win;
    win.loadURL(`${VAULT_ORIGIN}/`).catch(loadFailed);
  }

  /** Every lock but the system's destroys the window. A session that changed under unsaved text says so. */
  vault.locked((reason) => {
    const win = liveVault();
    if (reason === "system") {
      win?.webContents.send("vault:locked", "system");
      return;
    }
    const lost = dirtyPath;
    dirtyPath = undefined;
    vaultWin = undefined;
    if (win === undefined) return;
    win.destroy();
    if (reason === "session-changed" && lost !== undefined)
      void dialog.showMessageBox({
        type: "warning",
        message:
          "The vault closed because your session ended, or this app's server or mode changed.",
        detail: `Your changes to ${lost} were not saved.`,
      });
  });

  /** Starts the server with `extra` beside its own settings, and signs the person in. */
  async function startOnce(
    s: Secrets,
    dir: string,
    extra: Record<string, string>,
  ) {
    // What a start that failed left.
    stopUsingServer();
    socket = socketName(process.platform, app.getPath("temp"));
    const token = randomBytes(32).toString("base64url");
    try {
      await supervisor.start({
        env: { ...standaloneEnv(s, dir), ...extra },
        socketPath: socket.path,
        launchToken: token,
        account: { email: LOCAL_ACCOUNT_EMAIL, password: s.password },
        webRoot: app.isPackaged
          ? join(app.getAppPath(), "web")
          : join(app.getAppPath(), "..", "web", "dist"),
      });
    } catch (e) {
      log(`standalone did not start: ${e instanceof Error ? e.message : e}`);
      throw e;
    }
    log("standalone ready");
    try {
      upstream = {
        kind: "socket",
        socketPath: socket.path,
        token,
        origin: "http://localhost",
      };
      // A key that was stored while this start was under way is newer than `s`.
      const modelKey = secrets?.modelKey ?? s.modelKey;
      secrets = { ...s, ...(modelKey !== undefined && { modelKey }) };
      // Never saved: each launch is a new session, so the personal space starts locked.
      jar.clear();
      await signInLocal(upstream, jar, s.password);
    } catch (e) {
      // The stored password does not open this database's account.
      log("local sign-in failed");
      throw e;
    }
  }

  async function startServer(s: Secrets, dir: string) {
    try {
      const started = await assistant.launch({
        key: s.modelKey,
        start: (extra) => startOnce(s, dir, extra),
        stop: () => supervisor.stop(),
        setLimit: async (dollars) => {
          if (upstream === undefined) throw new Error("the server has gone");
          await setAssistantLimit(upstream, jar, dollars);
        },
      });
      // The app quits.
      if (!started) return;
    } catch {
      await supervisor.stop();
      stopUsingServer();
      if (checkOnly) fail("quitting with exit code 1");
      else show({ view: "blocked", reason: "database" });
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
    if (plan.firstRun) {
      log("standalone first run");
      assistant.forget();
    }
    await startServer(plan.secrets, dataDir);
  }

  /** Settles a restore a crash interrupted, then starts or asks. */
  function launch() {
    void assistant.clearEarlier();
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
    if (recovered === "finish") assistant.forget();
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
    vault.lock("session-changed");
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
    vault.lock("session-changed");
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
      vault.lock("session-changed");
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
      vault.lock("session-changed");
      dropProduct();
      await assistant.stop(() => supervisor.stop());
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
    assistant.forget();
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
      if (!admits(channel, e, mode(), liveVault()?.webContents)) {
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
    vault.lock("session-changed");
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
    restart({
      mode: settings.mode === "standalone" ? "connect" : "standalone",
    });
  });
  serve("shell:restart", () => {
    if (!restoring) restart({});
  });
  /** Quits, which asks about unsaved vault text, and then starts the app again. */
  function restart(as: Pick<Settings, "mode">) {
    restartAs = as;
    app.quit();
  }
  serve("shell:assistant", () => assistant.state());
  /** The page says that the log says why. */
  const serveAssistant = (
    channel: string,
    fn: (...args: unknown[]) => unknown,
  ) =>
    serve(channel, async (...args) => {
      try {
        return await fn(...args);
      } catch (e) {
        log(`${channel} did not work: ${codeOf(e)}`);
        throw e;
      }
    });
  serveAssistant("shell:set-assistant", (wish) => {
    if (restoring) throw new StepError("refused");
    return assistant.set(wish);
  });
  serveAssistant("shell:stop-download", () => assistant.stopDownload());
  serveAssistant("shell:forget-model-key", () => assistant.forgetKey());
  serveAssistant("shell:remove-assistant-program", () =>
    assistant.removeProgram(),
  );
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

  /** A code the page shows its own text for. The log gets an unknown error's name, never its message. */
  function vaultFailure(e: unknown) {
    if (e instanceof RemoteError) return { code: e.code, message: e.code };
    if (e instanceof StaleInVaultError)
      return { code: "STALE", message: "STALE", current: e.current };
    // Its message is the rule checkPassphrase gave, which holds nothing typed.
    if (e instanceof PassphraseRuleError)
      return { code: "PASSPHRASE_RULE", message: e.message };
    const known = VAULT_CODES.find(([type]) => e instanceof type)?.[1];
    if (known !== undefined) return { code: known, message: known };
    log(`vault: ${(e as Error | null)?.name ?? "unknown"}`);
    return { code: "ERROR", message: "ERROR" };
  }
  /** Answers `{ ok }` or `{ error }`: a handler that threw would have Electron print its message. */
  const serveVault = (name: string, fn: (...args: unknown[]) => unknown) =>
    serve(`vault:${name}`, async (...args) => {
      try {
        return { ok: await fn(...args) };
      } catch (e) {
        const error = vaultFailure(e);
        if (error.code === "SIGNED_OUT" || error.code === "NOT_A_MEMBER")
          vault.lock("session-changed");
        return { error };
      }
    });
  const text = (v: unknown) => {
    if (typeof v !== "string") throw new TypeError("not a string");
    return v;
  };
  serveVault("state", async () => {
    const state = await vault.state();
    // The window is gone by the time a session has ended.
    if (state.kind === "signed-out") vault.lock("session-changed");
    return { ...state, standalone: mode() === "standalone" };
  });
  serveVault("begin", (p) => vault.begin(text(p)));
  serveVault("confirm", (k) => vault.confirm(text(k)));
  serveVault("unlock", (p) => vault.unlock(text(p)));
  serveVault("recover", (k, p) => vault.recover(text(k), text(p)));
  serveVault("recovery-key", (p) => vault.recoveryKey(text(p)));
  serveVault("change-passphrase", (c, n) =>
    vault.changePassphrase(text(c), text(n)),
  );
  serveVault("lock", () => {
    const win = liveVault();
    // Unsaved text: the window asks first, and closing it locks.
    if (dirtyPath !== undefined && win !== undefined) win.close();
    else vault.lock("asked");
  });
  serveVault("list", () => vault.store().list());
  serveVault("read", (id) => vault.store().read(text(id)) ?? null);
  serveVault("search", (q) => vault.store().search(text(q)));
  serveVault("save", (n) => {
    const note = n as Record<string, unknown>;
    if (!Array.isArray(note.tags)) throw new TypeError("tags");
    const base = note.baseRevision;
    if (base !== undefined && !Number.isSafeInteger(base))
      throw new TypeError("baseRevision");
    return vault.store().save({
      ...(note.id !== undefined && { id: text(note.id) }),
      ...(base !== undefined && { baseRevision: base as number }),
      path: text(note.path),
      title: text(note.title),
      tags: note.tags.map(text),
      body: text(note.body),
    });
  });
  serveVault("remove", (id) => vault.store().remove(text(id)));
  serveVault("refresh", () => vault.store().refresh());
  serveVault("deleted", () => vault.store().deleted());
  serveVault("restore", (id) => vault.store().restore(text(id)));
  serveVault("export", async (p) => {
    const zip = await vault.exportZip(text(p));
    try {
      const options = {
        defaultPath: join(
          app.getPath("documents"),
          `vault-${new Date().toISOString().slice(0, 10)}.zip`,
        ),
        filters: [{ name: "Zip", extensions: ["zip"] }],
      };
      const win = liveVault();
      const picked = await (win === undefined
        ? dialog.showSaveDialog(options)
        : dialog.showSaveDialog(win, options));
      if (picked.canceled || !picked.filePath) return { saved: false };
      writeFileSync(picked.filePath, zip, { mode: 0o600 });
      // mode applies to a new file only; a file the person chose to replace keeps its own.
      chmodSync(picked.filePath, 0o600);
      return { saved: true };
    } finally {
      zip.fill(0);
    }
  });
  serveVault("retire-key", () => vault.retireKey());
  serveVault("delete-vault", () => vault.deleteVault());
  serveVault("dirty", (path) => {
    // A new note may have no path yet, and the dialogs name what is lost.
    dirtyPath = path === null ? undefined : text(path) || "a new note";
  });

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
  /** Saves connect mode's session, stops the server and clears the assistant's disk: before a quit, and before an update restarts the app. */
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
    await assistant.stop(() => supervisor.stop());
    stopped = true;
    stopUsingServer();
    removeCheckData();
  }
  app.on("before-quit", (e) => {
    const win = liveVault();
    // An update's install has stopped the server already, so it is not held.
    if (!stopped && dirtyPath !== undefined && win !== undefined) {
      e.preventDefault();
      if (!quitAfterVault) {
        quitAfterVault = true;
        win.close();
      }
      return;
    }
    vault.lock("asked");
    if (stopped) return;
    e.preventDefault();
    void shutDown()
      .catch((e: Error) => log(`the shutdown did not finish: ${e.name}`))
      .then(relaunch)
      .finally(() => app.exit(exitCode));
  });
  /** Starts the app again after this quit, when that was asked. */
  function relaunch() {
    if (restartAs === undefined) return;
    const next = { ...settings, ...restartAs };
    // Once, however often the quit was asked.
    restartAs = undefined;
    try {
      saveSettings(userData, next);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      log(`the mode could not be saved: ${err.code ?? err.name}`);
    }
    app.relaunch();
  }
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
    const vs = vaultSession();
    hardenSession(vs);
    // The vault window reaches nothing but its own files: the preload is its only way out.
    vs.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith(`${VAULT_ORIGIN}/`) }),
    );
    // webRequest sees no WebRTC, DNS prefetch or preconnect: a proxy nothing listens on takes those.
    vaultProxy = vs.setProxy({ proxyRules: "http://127.0.0.1:9" });
    vs.on("will-download", (e) => e.preventDefault());
    const vaultDir = app.isPackaged
      ? join(app.getAppPath(), "vault")
      : join(app.getAppPath(), "..", "web", "dist-vault");
    vs.protocol.handle("app", (request) => {
      const url = new URL(request.url);
      let file: string | undefined;
      try {
        if (url.host === "vault")
          file = resolve(
            vaultDir,
            `.${url.pathname === "/" ? "/vault.html" : decodeURIComponent(url.pathname)}`,
          );
      } catch {}
      if (file === undefined || !file.startsWith(vaultDir + sep))
        return new Response(null, { status: 404 });
      let body: Buffer;
      try {
        body = readFileSync(file);
      } catch {
        return new Response(null, { status: 404 });
      }
      return new Response(new Uint8Array(body), {
        headers: {
          "content-type": TYPES[extname(file)] ?? "application/octet-stream",
          "content-security-policy": VAULT_POLICY,
        },
      });
    });
    const lockForSystem = () => vault.lock("system");
    powerMonitor.on("lock-screen", lockForSystem);
    powerMonitor.on("suspend", lockForSystem);
    if (process.platform === "darwin")
      powerMonitor.on("user-did-resign-active", lockForSystem);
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

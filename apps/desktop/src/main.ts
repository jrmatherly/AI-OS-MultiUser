import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  net,
  protocol,
  session,
  utilityProcess,
} from "electron";
import { hardenSession, hardenWindow } from "./harden.js";
import type { FromServer, ToServer } from "./standalone/server-process.js";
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

// An unsigned macOS build cannot rely on secure storage (a rebuild prompts for
// the keychain), so the packaged check runs the server on a throwaway folder
// with secrets made in memory.
const checkOnly =
  app.commandLine.hasSwitch("check-only") && !signedForRelease();

const logDir = join(app.getPath("userData"), "logs");
mkdirSync(logDir, { recursive: true });
const log = (line: string) =>
  appendFileSync(
    join(logDir, "app.log"),
    `${new Date().toISOString()} ${line.trimEnd()}\n`,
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

const secret = (encoding: "base64" | "base64url") =>
  randomBytes(32).toString(encoding);

type Account = { email: string; password: string };

/** The browser tests' fixed account, which a packaged build never reads. */
function e2eAccount(): Account | undefined | "malformed" {
  const raw = process.env.AIOS_E2E_ACCOUNT;
  if (app.isPackaged || !raw) return undefined;
  try {
    const a = JSON.parse(raw) as Partial<Account>;
    if (typeof a.email === "string" && typeof a.password === "string")
      return { email: a.email, password: a.password };
  } catch {}
  return "malformed";
}

app.whenReady().then(() => {
  const account = e2eAccount();
  if (account === "malformed") {
    log('AIOS_E2E_ACCOUNT is not {"email","password"} JSON; quitting');
    app.exit(1);
    return;
  }
  if (!checkOnly && account === undefined) {
    log("standalone needs a first run, which this build does not have yet");
    app.quit();
    return;
  }
  // Secrets made in memory never meet a database from an earlier launch.
  const dataDir = mkdtempSync(join(app.getPath("temp"), "aios-run-"));
  const { path: socketPath, cleanup } = socketName(
    process.platform,
    app.getPath("temp"),
  );
  const token = secret("base64url");
  const jar = new CookieJar();
  let upstream: Upstream | undefined;

  const product = session.fromPartition("aios");
  hardenSession(product);
  registerHandler(
    product,
    () => upstream,
    jar,
    httpsSender(net, session.fromPartition("upstream"), jar),
  );

  const child = utilityProcess.fork(
    join(import.meta.dirname, "standalone", "server-process.js"),
    [],
    {
      stdio: "pipe",
      serviceName: "aios-server",
      env: { PATH: process.env.PATH ?? "" },
    },
  );
  const send = (message: ToServer) => child.postMessage(message);
  child.stdout?.on("data", (b: Buffer) => log(b.toString()));
  child.stderr?.on("data", (b: Buffer) => log(b.toString()));

  let stopping = false;
  let exited = false;
  child.once("exit", (code) => {
    exited = true;
    log(`server exited ${code}`);
    cleanup();
    rmSync(dataDir, { recursive: true, force: true });
    if (stopping) app.quit();
    else {
      log("quitting with exit code 1");
      app.exit(1);
    }
  });
  app.on("will-quit", (e) => {
    if (exited) return;
    e.preventDefault();
    if (stopping) return;
    stopping = true;
    send({ type: "stop" });
    setTimeout(() => child.kill(), 10_000).unref();
  });

  child.on("message", async (message: FromServer) => {
    if (message.type === "log") log(message.line);
    else if (message.type === "failed") {
      log(`standalone failed: ${message.name}`);
      child.kill();
    } else {
      log("standalone ready");
      upstream = {
        kind: "socket",
        socketPath,
        token,
        origin: "http://localhost",
      };
      const win = new BrowserWindow({
        webPreferences: {
          session: product,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      hardenWindow(win, APP_ORIGIN);
      try {
        await win.loadURL(`${APP_ORIGIN}/`);
        log("window loaded");
      } catch (e) {
        // The URL is fixed, so the message carries no query or value.
        log(`the window did not load: ${e instanceof Error ? e.message : e}`);
        child.kill();
      }
    }
  });

  send({
    type: "start",
    options: {
      env: {
        PUBLIC_URL: "http://localhost",
        PGLITE_DIR: join(dataDir, "db"),
        BETTER_AUTH_SECRETS: `1:${secret("base64url")}`,
        PERSONAL_KEY_PEPPER: secret("base64"),
      },
      socketPath,
      launchToken: token,
      account: account ?? {
        email: "you@example.com",
        password: secret("base64url"),
      },
      webRoot: app.isPackaged
        ? join(app.getAppPath(), "web")
        : join(app.getAppPath(), "..", "web", "dist"),
    },
  });
});

app.on("window-all-closed", () => app.quit());
process.on("SIGTERM", () => app.quit());

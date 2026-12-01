import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  app,
  BrowserWindow,
  protocol,
  session,
  utilityProcess,
} from "electron";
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
// the keychain), so the packaged check runs the server on a throwaway folder.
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

const DROPPED = ["cookie", "origin", "host", "x-launch-token", "x-real-ip"];

function forward(socket: string, token: string, req: Request) {
  const url = new URL(req.url);
  if (url.host !== "aios") return new Response("bad host", { status: 400 });
  const headers: Record<string, string> = {};
  for (const [k, v] of req.headers)
    if (!DROPPED.includes(k) && !k.startsWith("x-forwarded-")) headers[k] = v;
  Object.assign(headers, {
    host: "localhost",
    origin: "http://localhost",
    "x-launch-token": token,
  });
  return new Promise<Response>((resolve, reject) => {
    const up = request(
      {
        socketPath: socket,
        path: url.pathname + url.search,
        method: req.method,
        headers,
      },
      (res) => {
        const out = new Headers();
        for (const [k, v] of Object.entries(res.headers))
          if (
            v !== undefined &&
            ![
              "set-cookie",
              "connection",
              "keep-alive",
              "transfer-encoding",
            ].includes(k)
          )
            out.set(k, ([] as string[]).concat(v).join(", "));
        const empty =
          res.statusCode === 204 ||
          res.statusCode === 304 ||
          req.method === "HEAD";
        resolve(
          new Response(empty ? null : (Readable.toWeb(res) as ReadableStream), {
            status: res.statusCode,
            headers: out,
          }),
        );
      },
    );
    up.on("error", reject);
    if (req.body)
      Readable.fromWeb(
        req.body as import("node:stream/web").ReadableStream,
      ).pipe(up);
    else up.end();
  });
}

app.whenReady().then(async () => {
  const { path: socket, cleanup } = socketName(
    process.platform,
    app.getPath("temp"),
  );
  const token = randomBytes(32).toString("base64url");
  const child = utilityProcess.fork(
    join(import.meta.dirname, "standalone", "server-process.js"),
    [],
    { stdio: "pipe", serviceName: "aios-server" },
  );
  child.stdout?.on("data", (b: Buffer) => log(b.toString()));
  child.stderr?.on("data", (b: Buffer) => log(b.toString()));
  child.once("exit", (code) => log(`server exited ${code}`));
  const dataDir = checkOnly
    ? mkdtempSync(join(app.getPath("temp"), "aios-check-"))
    : app.getPath("userData");
  app.once("will-quit", () => {
    child.kill();
    cleanup();
    if (checkOnly) rmSync(dataDir, { recursive: true, force: true });
  });
  child.postMessage({ socket, token, dataDir });
  await new Promise((resolve) => child.once("message", resolve));
  log("standalone ready");

  const product = session.fromPartition("persist:aios");
  product.protocol.handle("app", (req) => forward(socket, token, req));
  const win = new BrowserWindow({
    webPreferences: {
      session: product,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await win.loadURL("app://aios/");
  log("window loaded");
});

app.on("window-all-closed", () => app.quit());
process.on("SIGTERM", () => app.quit());

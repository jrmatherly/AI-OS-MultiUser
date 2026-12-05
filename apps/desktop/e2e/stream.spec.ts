import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type ElectronApplication, expect, test } from "@playwright/test";
import { launch } from "./app.js";

const DIST = join(import.meta.dirname, "..", "dist");

let app: ElectronApplication;
let dir: string;
let tcp: Server;
let socket: Server;
let tcpOrigin: string;
let socketPath: string;
// Resolves when the upstream's answer to /endless closes.
let endlessClosed: Promise<void>;

/** The upstream, in the test process: /stream ends after 4 s, /endless never ends. */
function upstream() {
  return createServer((req, res: ServerResponse) => {
    if (req.url === "/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: a\ndata: 1\n\n");
      void (async () => {
        await sleep(2000);
        res.write(": keep-alive\n\n");
        await sleep(2000);
        res.end("event: b\ndata: 2\n\n");
      })();
    } else if (req.url === "/endless") {
      endlessClosed = new Promise((r) => res.on("close", () => r()));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: a\ndata: 1\n\n");
    } else
      res
        .writeHead(200, { "content-type": "text/html" })
        .end("<title>page</title>");
  });
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "aios-stream-"));
  // Windows has no Unix socket in a folder; the app's socket transport uses a named pipe there.
  socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${basename(dir)}`
      : join(dir, "s.sock");
  tcp = upstream();
  socket = upstream();
  await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => socket.listen(socketPath, r));
  tcpOrigin = `http://127.0.0.1:${(tcp.address() as AddressInfo).port}`;
  app = await launch(join(dir, "user-data"));
});

test.afterAll(async () => {
  await app?.close();
  for (const s of [tcp, socket]) {
    s?.closeAllConnections();
    s?.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

type Target =
  | { kind: "https"; origin: string }
  | { kind: "socket"; socketPath: string };

type Windows = { windows?: Record<string, Electron.BrowserWindow> };

/** A hardened window on a fresh partition whose handler sends to `target`, left open under `name`. */
const openWindow = (name: string, target: Target) =>
  app.evaluate(
    async ({ BrowserWindow, net, session }, { dist, name, target }) => {
      const require = process
        .getBuiltinModule("node:module")
        .createRequire(`${dist}/`);
      const { httpsSender, registerHandler } = require(
        `${dist}/transport/handler.js`,
      );
      const { CookieJar } = require(`${dist}/transport/jar.js`);
      const ses = session.fromPartition(name);
      const jar = new CookieJar();
      const up =
        target.kind === "https"
          ? target
          : {
              kind: "socket",
              socketPath: target.socketPath,
              token: "t",
              origin: "http://localhost",
            };
      const origin = target.kind === "https" ? target.origin : undefined;
      registerHandler(
        ses,
        () => up,
        jar,
        httpsSender(
          net,
          session.fromPartition(`${name}-upstream`),
          jar,
          () => origin,
        ),
      );
      const win = new BrowserWindow({
        show: false,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true },
      });
      const g = globalThis as Windows;
      g.windows = { ...g.windows, [name]: win };
      await win.loadURL("app://aios/page");
    },
    { dist: DIST, name, target },
  );

const runInWindow = <T>(name: string, script: string) =>
  app.evaluate(
    (_, { name, script }) =>
      (globalThis as Windows).windows?.[name]?.webContents.executeJavaScript(
        script,
      ),
    { name, script },
  ) as Promise<T>;

const closeWindow = (name: string) =>
  app.evaluate((_, name) => {
    (globalThis as Windows).windows?.[name]?.destroy();
  }, name);

const READ_ALL = `(async () => {
  const reader = (await fetch("/stream")).body.getReader();
  const times = [];
  let text = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { times, text };
    times.push(performance.now());
    text += decoder.decode(value, { stream: true });
  }
})()`;

const READ_ONE_THEN_ABORT = `(async () => {
  const stop = new AbortController();
  const reader = (await fetch("/endless", { signal: stop.signal })).body.getReader();
  await reader.read();
  stop.abort();
})()`;

const transports: [string, () => Target][] = [
  ["https", () => ({ kind: "https", origin: tcpOrigin })],
  ["socket", () => ({ kind: "socket", socketPath })],
];

for (const [label, target] of transports) {
  test(`${label}: an event stream reaches the page as it is written`, async () => {
    const name = `${label}-stream`;
    await openWindow(name, target());
    try {
      const { times, text } = await runInWindow<{
        times: number[];
        text: string;
      }>(name, READ_ALL);
      expect(text).toBe(
        "event: a\ndata: 1\n\n: keep-alive\n\nevent: b\ndata: 2\n\n",
      );
      expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(
        3000,
      );
    } finally {
      await closeWindow(name);
    }
  });

  test(`${label}: a page that stops reading closes the upstream`, async () => {
    const name = `${label}-abort`;
    await openWindow(name, target());
    try {
      await runInWindow(name, READ_ONE_THEN_ABORT);
      const closed = await Promise.race([
        endlessClosed.then(() => "closed"),
        sleep(10_000).then(() => "open"),
      ]);
      expect(closed).toBe("closed");
    } finally {
      await closeWindow(name);
    }
  });
}

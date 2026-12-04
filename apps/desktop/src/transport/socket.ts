import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { posix } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

// A Unix socket path holds at most 103 bytes on macOS.
const MAX_SOCKET_PATH = 103;
const SUFFIX = "/aios-XXXXXX/s.sock";

/**
 * Where the server listens: `s.sock` in a fresh 0700 folder, whose mode is the
 * access control (macOS ignores the socket's own mode), or a pipe with a
 * random name on Windows.
 */
export function socketName(
  platform: NodeJS.Platform,
  tmp: string,
): { path: string; cleanup(): void } {
  if (platform === "win32") {
    return {
      path: `\\\\.\\pipe\\aios-${randomBytes(16).toString("hex")}`,
      cleanup() {},
    };
  }
  const base =
    Buffer.byteLength(tmp + SUFFIX) <= MAX_SOCKET_PATH ? tmp : "/tmp";
  const dir = mkdtempSync(posix.join(base, "aios-"));
  return {
    path: posix.join(dir, "s.sock"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** One HTTP request over the socket, both bodies streamed. */
export function fetchOverSocket(
  socketPath: string,
  init: {
    path: string;
    method: string;
    headers: Record<string, string>;
    body?: ReadableStream | null;
  },
): Promise<{
  status: number;
  headers: Record<string, string | string[]>;
  body: ReadableStream;
}> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: init.path,
        method: init.method,
        // Node frames a DELETE body only when asked: unframed, the server reads it as a second request.
        headers:
          init.body && init.headers["content-length"] === undefined
            ? { ...init.headers, "transfer-encoding": "chunked" }
            : init.headers,
      },
      (res) => {
        const headers: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(res.headers))
          if (v !== undefined) headers[k] = v;
        resolve({
          status: res.statusCode ?? 502,
          headers,
          body: Readable.toWeb(res) as ReadableStream,
        });
      },
    );
    req.on("error", reject);
    if (init.body) {
      Readable.fromWeb(init.body as NodeReadableStream)
        .on("error", (e) => req.destroy(e))
        .pipe(req);
    } else req.end();
  });
}

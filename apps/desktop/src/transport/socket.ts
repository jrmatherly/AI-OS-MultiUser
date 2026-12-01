import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { posix } from "node:path";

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

import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { afterEach, expect, it } from "vitest";
import { socketName } from "./socket.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tmpOfLength(length: number): string {
  const base = `/tmp/aios-test-${process.pid}-`;
  const dir = base.padEnd(length, "x");
  mkdirSync(dir, { recursive: true });
  made.push(dir);
  return dir;
}

it("a macOS socket path is inside a 0700 folder and at most 103 bytes", () => {
  const tmp = tmpOfLength(40);
  const { path, cleanup } = socketName("darwin", tmp);
  expect(path.startsWith(`${tmp}/`)).toBe(true);
  expect(path.endsWith("/s.sock")).toBe(true);
  expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103);
  // Windows has no POSIX mode bits.
  if (process.platform !== "win32")
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
  cleanup();
});

it("a tmp folder too long for a socket falls back to /tmp", () => {
  const { path, cleanup } = socketName("darwin", "/".padEnd(100, "y"));
  expect(path.startsWith("/tmp/")).toBe(true);
  expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103);
  cleanup();
});

it("a Windows pipe name is \\\\.\\pipe\\aios- and 32 hex characters", () => {
  const a = socketName("win32", "C:\\Temp");
  const b = socketName("win32", "C:\\Temp");
  expect(a.path).toMatch(/^\\\\\.\\pipe\\aios-[0-9a-f]{32}$/);
  expect(a.path).not.toBe(b.path);
});

it("cleanup removes the folder", () => {
  const { path, cleanup } = socketName("darwin", tmpOfLength(40));
  cleanup();
  expect(existsSync(dirname(path))).toBe(false);
});

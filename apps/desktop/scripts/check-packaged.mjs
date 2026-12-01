// Starts a packaged build in standalone on a fresh data folder, waits until the
// window has loaded from the server, and fails when the line never comes or any of its processes listens on TCP.
// Usage: node scripts/check-packaged.mjs [path to AIOS.app or AIOS.exe]
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const win = process.platform === "win32";

export function descendants(root) {
  const rows = win
    ? JSON.parse(
        execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json",
          ],
          { encoding: "utf8" },
        ),
      ).map((p) => [p.ProcessId, p.ParentProcessId])
    : execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map((l) => l.trim().split(/\s+/).map(Number));
  const pids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows)
      if (pids.has(ppid) && !pids.has(pid)) {
        pids.add(pid);
        grew = true;
      }
  }
  return [...pids];
}

export function listening(pids) {
  if (win)
    return execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-NetTCPConnection -State Listen -OwningProcess ${pids.join(",")} -ErrorAction SilentlyContinue | Format-Table -AutoSize | Out-String`,
      ],
      { encoding: "utf8" },
    ).trim();
  try {
    return execFileSync(
      "lsof",
      ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", pids.join(",")],
      { encoding: "utf8", stdio: "pipe" },
    ).trim();
  } catch (e) {
    // lsof exits 1 and prints nothing when nothing matches; anything on stderr is a failed check.
    if (e.status === 1 && !e.stdout && !e.stderr) return "";
    throw e;
  }
}

// Imported by the browser tests for the two functions above. Not import.meta.main,
// which Node before 24.2 lacks: there the check would pass without running.
const entry = process.argv[1];
if (
  entry !== undefined &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  const target = resolve(
    process.argv[2] ??
      (win
        ? "release/win-unpacked/AIOS.exe"
        : `release/mac-${process.arch}/AIOS.app`),
  );
  const exe = target.endsWith(".app")
    ? join(target, "Contents/MacOS", basename(target, ".app"))
    : target;
  const userData = mkdtempSync(join(tmpdir(), "aios-check-packaged-"));
  const logFile = join(userData, "logs", "app.log");

  const app = spawn(
    exe,
    [`--user-data-dir=${userData}`, "--mode=standalone", "--check-only"],
    { stdio: "ignore" },
  );
  const exited = new Promise((r) => app.once("exit", r));

  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    await sleep(500);
    ready =
      existsSync(logFile) &&
      readFileSync(logFile, "utf8").includes("window loaded");
  }

  let sockets = "";
  let failure = "";
  try {
    if (!ready) failure = "no 'window loaded' line within 60 s";
    else {
      const pids = descendants(app.pid);
      sockets = listening(pids);
      console.log(`processes: ${pids.join(", ")}`);
      if (sockets) failure = `listening on TCP:\n${sockets}`;
    }
  } finally {
    app.kill("SIGTERM");
    await Promise.race([exited, sleep(10_000)]);
    if (app.exitCode === null && app.signalCode === null) app.kill("SIGKILL");
    rmSync(userData, { recursive: true, force: true });
  }

  if (failure) {
    console.error(`check:packaged failed: ${failure}`);
    process.exit(1);
  }
  console.log("check:packaged passed: window loaded, no TCP listener");
}

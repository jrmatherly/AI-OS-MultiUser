// Starts a packaged build in standalone on a fresh data folder, waits until the
// window has loaded from the server, and fails when the line never comes or any of its processes listens on TCP.
// Usage: node scripts/check-packaged.mjs [--first-run] [path to AIOS.app or AIOS.exe]
// --first-run starts the app as a person's first standalone run, with the real secure storage and no --check-only:
// the only way to start a release-signed build, which refuses --check-only.
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const win = process.platform === "win32";

const powershell = (command) =>
  execFileSync("powershell", ["-NoProfile", "-Command", command], {
    encoding: "utf8",
    // Without PSModulePath: under PowerShell 7 the inherited one breaks Windows PowerShell's own modules.
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) => k.toLowerCase() !== "psmodulepath",
      ),
    ),
  });

/** Windows PowerShell's ConvertTo-Json prints one object without an array, and nothing at all when the listing failed. */
export function jsonRows(text) {
  if (text.trim() === "") throw new Error("the listing printed nothing");
  return [JSON.parse(text)].flat();
}

/** Every TCP listener on the computer owned by `pids`, as lsof prints them: a header, then a line per listener whose second field is the process id. */
export function windowsListeners(json, pids) {
  const lines = jsonRows(json)
    .filter((r) => pids.includes(r.OwningProcess))
    .map(
      (r) =>
        `AIOS ${r.OwningProcess} TCP ${r.LocalAddress}:${r.LocalPort} (LISTEN)`,
    );
  return lines.length === 0
    ? ""
    : ["COMMAND PID NODE NAME", ...lines].join("\n");
}

/**
 * `root` and every process below it, from rows of [pid, parent pid, creation time].
 * Windows never updates the parent id of a process whose parent has exited, and gives that id to a new process. So a
 * process older than its supposed parent is another one's child: without the time, the system's own services
 * count as the app's (CI, 2026-12-05). A row with no time keeps its link.
 */
export function processTree(root, rows) {
  const created = new Map(rows.map(([pid, , at]) => [pid, at ?? Number.NaN]));
  const pids = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows)
      if (
        pids.has(ppid) &&
        !pids.has(pid) &&
        !(created.get(pid) < created.get(ppid))
      ) {
        pids.add(pid);
        grew = true;
      }
  }
  return [...pids];
}

export function descendants(root) {
  const rows = win
    ? jsonRows(
        powershell(
          "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='Created';e={$_.CreationDate.Ticks}} | ConvertTo-Json",
        ),
      ).map((p) => [p.ProcessId, p.ParentProcessId, p.Created])
    : execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
        .trim()
        .split("\n")
        .map((l) => l.trim().split(/\s+/).map(Number));
  // Without one, every reused id would count again and nothing would say so.
  if (win && !rows.some(([, , at]) => typeof at === "number"))
    throw new Error("no process has a creation time");
  return processTree(root, rows);
}

export function listening(pids) {
  // Every listener on the computer, filtered here: asked for by process, a listing with no match is an error PowerShell cannot tell from a failed one.
  if (win)
    return windowsListeners(
      powershell(
        "Get-NetTCPConnection -State Listen -ErrorAction Stop | Select-Object LocalAddress,LocalPort,OwningProcess | ConvertTo-Json",
      ),
      pids,
    );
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
  const args = process.argv.slice(2);
  const firstRun = args.includes("--first-run");
  const target = resolve(
    args.find((a) => !a.startsWith("--")) ??
      (win
        ? "release/win-unpacked/AIOS.exe"
        : `release/mac-${process.arch}/AIOS.app`),
  );
  const exe = target.endsWith(".app")
    ? join(target, "Contents/MacOS", basename(target, ".app"))
    : target;
  const userData = mkdtempSync(join(tmpdir(), "aios-check-packaged-"));
  const logFile = join(userData, "logs", "app.log");

  // The mode already chosen, so the app starts the server and does not stop at "How do you want to use AIOS?".
  if (firstRun)
    writeFileSync(
      join(userData, "settings.json"),
      JSON.stringify({ mode: "standalone" }),
    );
  const app = spawn(
    exe,
    [`--user-data-dir=${userData}`, ...(firstRun ? [] : ["--check-only"])],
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
  let appLog = "";
  try {
    if (existsSync(logFile)) appLog = readFileSync(logFile, "utf8");
    if (!ready) failure = "no 'window loaded' line within 60 s";
    else {
      const pids = descendants(app.pid);
      sockets = listening(pids);
      console.log(`processes: ${pids.join(", ")}`);
      // The window needs processes of its own: the main one alone means the walk lost them, and their listeners.
      if (pids.length < 2) failure = "found no child process of the app";
      else if (sockets) failure = `listening on TCP:\n${sockets}`;
    }
  } finally {
    app.kill("SIGTERM");
    await Promise.race([exited, sleep(10_000)]);
    if (app.exitCode === null && app.signalCode === null) app.kill("SIGKILL");
    // On Windows kill ends only the main process, so a child may still hold a file for a moment.
    rmSync(userData, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500,
    });
  }

  if (failure) {
    console.error(`check:packaged failed: ${failure}`);
    console.error(`exit code ${app.exitCode}, signal ${app.signalCode}`);
    console.error(`app.log:\n${appLog || "(none)"}`);
  }
  // What the app's own check reads, so a run's log says which answer an unsigned build gives.
  if (win)
    console.log(
      `signature: ${powershell(`(Get-AuthenticodeSignature -LiteralPath '${exe}').Status`).trim()}`,
    );
  if (failure) process.exit(1);
  console.log("check:packaged passed: window loaded, no TCP listener");
}

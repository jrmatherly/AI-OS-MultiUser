/** Whether this executable carries a release signature, or "unknown" when the check itself could not run. */
export type Signature = "signed" | "unsigned" | "unknown";

/** `spawnSync`'s shape: output is missing when the tool could not be started. */
export type Run = (
  command: string,
  args: string[],
  options: { encoding: "utf8"; timeout: number; env?: NodeJS.ProcessEnv },
) => {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
  error?: Error;
};

/** A check that hangs past this counts as one that could not run: spawnSync then sets `error`. */
const TIMEOUT_MS = 5000;
/** Windows asks only for --check-only, never at a person's launch, and a cold PowerShell start can pass 5 s (inferred from release run 46789188831). */
const WINDOWS_TIMEOUT_MS = 20_000;

export function releaseSignature(
  platform: NodeJS.Platform,
  execPath: string,
  run: Run,
  env: NodeJS.ProcessEnv = process.env,
): Signature {
  if (platform === "darwin") {
    // By full path, so a codesign earlier in PATH cannot answer for it.
    const r = run("/usr/bin/codesign", ["-dv", "--verbose=2", execPath], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
    });
    const err = r.error === undefined ? (r.stderr ?? "") : "";
    if (r.status === 0 && /^Authority=Developer ID Application:/m.test(err))
      return "signed";
    // codesign's own line ends with the phrase; the path before it may hold any text.
    if (r.status !== 0 && /: code object is not signed at all\s*$/.test(err))
      return "unsigned";
    // Ad hoc: codesign succeeds and names no authority.
    if (r.status === 0 && err.includes("Signature=adhoc")) return "unsigned";
    return "unknown";
  }
  if (platform === "win32") {
    const root = env.SystemRoot ?? "C:\\Windows";
    const r = run(
      `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      [
        "-NoProfile",
        "-Command",
        // From the environment, so no character of the install path is read as PowerShell.
        "(Get-AuthenticodeSignature -LiteralPath $env:AIOS_EXE_PATH).Status",
      ],
      {
        encoding: "utf8",
        timeout: WINDOWS_TIMEOUT_MS,
        // Without PSModulePath: one inherited from PowerShell 7 stops Windows PowerShell loading the module that holds this command (CI, 2026-12-01).
        env: {
          ...Object.fromEntries(
            Object.entries(env).filter(
              ([k]) => k.toLowerCase() !== "psmodulepath",
            ),
          ),
          AIOS_EXE_PATH: execPath,
        },
      },
    );
    const status = r.error === undefined ? (r.stdout ?? "").trim() : "";
    if (status === "Valid") return "signed";
    if (status === "NotSigned") return "unsigned";
    return "unknown";
  }
  return "unsigned";
}

/** For the log, why a check answered "unknown": the error's code, or the exit status with the start of what the tool said. */
export function checkFault(r: ReturnType<Run>): string {
  if (r.error !== undefined)
    return (r.error as NodeJS.ErrnoException).code ?? r.error.name;
  const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(0, 200);
  return `exit ${r.status}${said === "" ? ", no output" : `, "${said}"`}`;
}

/** A release build refuses --check-only, so it cannot be told to run without its data. Unknown counts as signed. */
export const honoursCheckOnly = (s: Signature) => s === "unsigned";

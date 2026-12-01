/** Whether this executable carries a release signature, or "unknown" when the check itself could not run. */
export type Signature = "signed" | "unsigned" | "unknown";

/** `spawnSync`'s shape: output is missing when the tool could not be started. */
export type Run = (
  command: string,
  args: string[],
  options: { encoding: "utf8"; env?: NodeJS.ProcessEnv },
) => {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
  error?: Error;
};

export function releaseSignature(
  platform: NodeJS.Platform,
  execPath: string,
  run: Run,
): Signature {
  if (platform === "darwin") {
    const r = run("codesign", ["-dv", "--verbose=2", execPath], {
      encoding: "utf8",
    });
    const err = r.error === undefined ? (r.stderr ?? "") : "";
    if (err.includes("Authority=Developer ID Application")) return "signed";
    if (err.includes("code object is not signed at all")) return "unsigned";
    // Ad hoc: codesign succeeds and names no authority.
    if (r.status === 0 && err.includes("Signature=adhoc")) return "unsigned";
    return "unknown";
  }
  if (platform === "win32") {
    const r = run(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        // From the environment, so no character of the install path is read as PowerShell.
        "(Get-AuthenticodeSignature -LiteralPath $env:AIOS_EXE_PATH).Status",
      ],
      { encoding: "utf8", env: { ...process.env, AIOS_EXE_PATH: execPath } },
    );
    const status = r.error === undefined ? (r.stdout ?? "").trim() : "";
    if (status === "Valid") return "signed";
    if (status === "NotSigned") return "unsigned";
    return "unknown";
  }
  return "unsigned";
}

/** A release build refuses --check-only, so it cannot be told to run without its data. Unknown counts as signed. */
export const honoursCheckOnly = (s: Signature) => s === "unsigned";

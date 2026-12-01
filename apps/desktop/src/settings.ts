import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** `settings.json` in the app's data folder. It holds no secret. */
export type Settings = {
  mode?: "standalone" | "connect";
  serverUrl?: string;
  connector: { enabled: boolean; port: number };
  backupDir?: string;
  lastBackupAt?: string;
  /** Standalone has started here once, so a folder with neither notes nor keys has lost them. */
  notesMade?: true;
  /** The version whose update window was last shown. */
  updateShown?: string;
  /** The version whose install did not work, until the next launch has said so. */
  updateFailed?: string;
};

const defaults = (): Settings => ({
  connector: { enabled: false, port: 47800 },
});

/** Each field of the wrong shape falls back to its default, so a hand-edited file cannot stop the app. */
function parse(v: unknown): Settings {
  const s = (typeof v === "object" && v !== null ? v : {}) as Record<
    string,
    unknown
  >;
  const c = s.connector as Record<string, unknown> | null | undefined;
  const text = (k: string) =>
    typeof s[k] === "string" ? { [k]: s[k] as string } : {};
  return {
    ...(s.mode === "standalone" || s.mode === "connect"
      ? { mode: s.mode }
      : {}),
    ...text("serverUrl"),
    connector:
      typeof c === "object" &&
      c !== null &&
      typeof c.enabled === "boolean" &&
      Number.isInteger(c.port) &&
      (c.port as number) > 0 &&
      (c.port as number) < 65536
        ? { enabled: c.enabled, port: c.port as number }
        : defaults().connector,
    ...text("backupDir"),
    ...text("lastBackupAt"),
    ...(s.notesMade === true ? { notesMade: true as const } : {}),
    ...text("updateShown"),
    ...text("updateFailed"),
  };
}

/** Folders whose settings.json exists and could not be read: the next save must not replace it unseen. */
const unread = new Set<string>();

export function loadSettings(dir: string): Settings {
  const file = join(dir, "settings.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    // Missing, or held by another program (a scanner's EBUSY on Windows): left alone for the next launch.
    if ((e as NodeJS.ErrnoException | null)?.code !== "ENOENT") unread.add(dir);
    return defaults();
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {}
  if (typeof v === "object" && v !== null) return parse(v);
  // Not a JSON object: kept for a person to look at, and the app starts from the defaults.
  try {
    renameSync(file, `${file}.bad`);
  } catch {}
  return defaults();
}

export function saveSettings(dir: string, s: Settings): void {
  const file = join(dir, "settings.json");
  if (unread.delete(dir))
    try {
      renameSync(file, `${file}.unread`);
    } catch {}
  writeFileSync(`${file}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

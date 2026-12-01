import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** `settings.json` in the app's data folder. It holds no secret. */
export type Settings = {
  mode?: "standalone" | "connect";
  serverUrl?: string;
  connector: { enabled: boolean; port: number };
  backupDir?: string;
  lastBackupAt?: string;
};

const defaults = (): Settings => ({
  connector: { enabled: false, port: 47800 },
});

export function loadSettings(dir: string): Settings {
  const file = join(dir, "settings.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return defaults();
    throw e;
  }
  try {
    return { ...defaults(), ...(JSON.parse(text) as Partial<Settings>) };
  } catch {
    // Kept for a person to look at; the app starts from the defaults.
    renameSync(file, `${file}.bad`);
    return defaults();
  }
}

export function saveSettings(dir: string, s: Settings): void {
  const file = join(dir, "settings.json");
  writeFileSync(`${file}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

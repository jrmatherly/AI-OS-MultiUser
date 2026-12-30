import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The models the assistant offers, the one chosen at first before the others. */
export const ASSISTANT_MODELS = [
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
  "claude-opus-5-6",
] as const;
export type AssistantModel = (typeof ASSISTANT_MODELS)[number];

export const isModel = (v: unknown): v is AssistantModel =>
  (ASSISTANT_MODELS as readonly unknown[]).includes(v);
/** Dollars a month, or null for no limit. */
export const isLimit = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && v >= 0 && v <= 1_000_000);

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
  /** Shows the assistant's part of the settings page. No page writes it. */
  assistantPreview?: true;
  /** Missing until the person first turns the assistant on, and again after a restore. */
  assistant?: {
    enabled: boolean;
    model: AssistantModel;
    /** In dollars, null for none. Set in the database at the next start, then removed. After that the limit is in Usage alone. */
    newLimit?: number | null;
  };
};

const defaults = (): Settings => ({
  connector: { enabled: false, port: 47800 },
});

/** All of it or nothing: a wrong limit must not leave the assistant on without one. */
function assistantOf(v: unknown): Pick<Settings, "assistant"> {
  const a = v as Record<string, unknown> | null | undefined;
  if (
    typeof a !== "object" ||
    a === null ||
    typeof a.enabled !== "boolean" ||
    !isModel(a.model) ||
    (a.newLimit !== undefined && !isLimit(a.newLimit))
  )
    return {};
  const { enabled, model, newLimit } = a;
  return {
    assistant: { enabled, model, ...(newLimit !== undefined && { newLimit }) },
  };
}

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
    ...(s.assistantPreview === true ? { assistantPreview: true as const } : {}),
    ...assistantOf(s.assistant),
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

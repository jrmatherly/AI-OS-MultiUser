import type { Settings } from "./settings.js";

/** Every IPC channel, and which pages may use it. The preloads write these names out. */
export const CHANNELS: Record<string, "shell" | "product"> = {
  "shell:state": "shell",
  "shell:state-changed": "shell",
  "shell:choose-standalone": "shell",
  "shell:retry": "shell",
  "shell:take-backup-key": "shell",
  "shell:backup-key-seen": "shell",
  "shell:backup-now": "shell",
  "shell:choose-backup-folder": "shell",
  "shell:restore": "shell",
  "shell:choose-connect": "shell",
  "shell:sign-in": "shell",
  "shell:forget-server": "shell",
  "shell:switch-mode": "shell",
  "shell:connector": "shell",
  "shell:set-connector": "shell",
  "shell:install-update": "shell",
  "shell:open-release-page": "shell",
  "shell:back": "shell",
  "app:take-backup-key": "product",
  "app:backup-key-seen": "product",
};

/** A newer version: downloaded and waiting for the person (macOS), or only announced (Windows). */
export type UpdateState =
  | { kind: "ready"; version: string }
  | { kind: "available"; version: string; url: string };

export type ShellState =
  | { view: "choose" }
  | { view: "starting" }
  | {
      view: "blocked";
      reason:
        | "storage-unavailable"
        | "secrets-missing"
        | "database"
        | "server-stopped"
        | "restore-rolled-back"
        | "restore-unfinished"
        | "restore-leftovers";
    }
  | {
      view: "settings";
      mode: "standalone" | "connect";
      lastBackupAt: string | null;
      backupFailed: boolean;
      backupDir: string | null;
      /** Where a restore keeps the folder it replaced. */
      appDir: string;
      /** The organization's server, kept in either mode. */
      server: string | null;
      update?: UpdateState;
    }
  | { view: "backup-key"; key: string; then: "backup" | "folder" }
  | { view: "connect-address"; error?: string }
  | { view: "signed-out"; server: string; waiting: boolean; error?: string };

/** What a restore answers the shell. */
export type RestoreResult =
  | { ok: true }
  | {
      error:
        | "NOT_A_BACKUP"
        | "WRONG_KEY"
        | "NEWER_VERSION"
        | "CANCELLED"
        | "DATA_EXISTS"
        | "BUSY"
        | "UNFINISHED";
    };

/** Shell channels serve the shell pages only; product channels serve app://aios only, and only in standalone. */
export function mayCall(
  channel: string,
  senderUrl: string,
  mode: Settings["mode"],
  channels = CHANNELS,
): boolean {
  const kind = Object.hasOwn(channels, channel) ? channels[channel] : undefined;
  if (kind === "shell") return senderUrl.startsWith("app://shell/");
  if (kind === "product")
    return senderUrl.startsWith("app://aios/") && mode === "standalone";
  return false;
}

/** Why a restore may not begin now, or null when it may. */
export function restoreRefusal(now: {
  starting: boolean;
  restoring: boolean;
  pending: boolean;
  leftovers: boolean;
}): RestoreResult | null {
  // A start in progress could still show its own page in the middle of the restore.
  if (now.starting || now.restoring) return { error: "BUSY" };
  // A second restore would replace the journal the earlier one still needs.
  if (now.pending) return { error: "UNFINISHED" };
  if (now.leftovers) return { error: "DATA_EXISTS" };
  return null;
}

import type { AssistantModel, Settings } from "./settings.js";

/** Every IPC channel, and which pages may use it. The preloads write these names out. */
export const CHANNELS: Record<string, "shell" | "product" | "vault"> = {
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
  "shell:assistant": "shell",
  "shell:assistant-changed": "shell",
  "shell:set-assistant": "shell",
  "shell:stop-download": "shell",
  "shell:forget-model-key": "shell",
  "shell:remove-assistant-program": "shell",
  "shell:restart": "shell",
  "app:take-backup-key": "product",
  "app:backup-key-seen": "product",
  "vault:state": "vault",
  "vault:begin": "vault",
  "vault:confirm": "vault",
  "vault:unlock": "vault",
  "vault:recover": "vault",
  "vault:recovery-key": "vault",
  "vault:change-passphrase": "vault",
  "vault:lock": "vault",
  "vault:list": "vault",
  "vault:read": "vault",
  "vault:search": "vault",
  "vault:save": "vault",
  "vault:remove": "vault",
  "vault:refresh": "vault",
  "vault:deleted": "vault",
  "vault:restore": "vault",
  "vault:export": "vault",
  "vault:retire-key": "vault",
  "vault:delete-vault": "vault",
  "vault:dirty": "vault",
  "vault:locked": "vault",
};

/** A newer version: on its way or downloaded and waiting for the person (a signed Mac build), or only announced. `notes` is untrusted text. */
export type UpdateState =
  | { kind: "downloading"; version: string; notes: string }
  | { kind: "ready"; version: string; notes: string }
  | { kind: "available"; version: string; url: string; notes: string };

/** One line of release notes. The page sets every part through textContent. */
export type NoteBlock = {
  kind: "heading" | "item" | "text";
  parts: { text: string; bold: boolean }[];
};

export type ShellState =
  | { view: "choose" }
  /** Standalone ran here before, and neither notes nor keys are left: nothing is made until the person says which. */
  | { view: "no-notes" }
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
  | {
      view: "update";
      update: UpdateState;
      blocks: NoteBlock[];
      /** The last try to install this version did not work. */
      installFailed: boolean;
    }
  | { view: "backup-key"; key: string; then: "backup" | "folder" }
  | { view: "connect-address"; error?: string }
  | {
      view: "signed-out";
      server: string;
      waiting: boolean;
      /** A sign-in that did not work: the button then reads "Try again". */
      error?: string;
      /** Why the app is signed out when nothing was tried, such as a session the server ended. */
      notice?: string;
    };

/** Why the last change a person asked for did not work. */
export type AssistantFailure =
  | "download"
  | "space"
  | "check"
  | "not-stored"
  | "not-removed";

/** What the settings page draws of the assistant. One value, so no two of these can be true at once. */
export type AssistantState =
  /** No preview line in the settings, not standalone, not an Apple Silicon Mac, or a start is under way. */
  | { kind: "hidden" }
  | {
      kind: "off";
      model: AssistantModel;
      hasKey: boolean;
      hasProgram: boolean;
      /** The first turn-on asks for a limit. After that it is in Usage alone. */
      needsLimit: boolean;
      failed?: AssistantFailure;
    }
  /** In bytes. `on` when the server that runs was started with the assistant. */
  | { kind: "downloading"; done: number; total: number; on?: true }
  | { kind: "restart"; to: "on" | "off" }
  | {
      kind: "on";
      model: AssistantModel;
      port: number;
      failed?: AssistantFailure;
    }
  /** On, and it did not start. */
  | { kind: "failed"; model: AssistantModel; failed?: AssistantFailure };

/** What the settings page asks for. `limit` is in dollars a month, null for none, and is needed the first time alone. */
export type AssistantWish =
  | {
      enabled: true;
      model: AssistantModel;
      key?: string;
      limit?: number | null;
    }
  | { enabled: false };

/** "ok" once the key is kept and the program is there or on its way: the state says how it goes on. */
export type AssistantAnswer =
  | "ok"
  | "refused"
  | "unreachable"
  | "not-stored"
  /** A first turn-on without a limit: only null means none. */
  | "no-limit-given";

/** What a restore answers the shell. */
export type RestoreResult =
  | { ok: true }
  | {
      error:
        | "NOT_A_BACKUP"
        | "WRONG_KEY"
        | "NOT_A_KEY"
        | "NEWER_VERSION"
        | "CANCELLED"
        | "DATA_EXISTS"
        | "BUSY"
        | "UNFINISHED";
    };

/** Shell channels serve the shell pages only; product channels serve app://aios only, and only in standalone; vault channels serve app://vault only. */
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
  if (kind === "vault") return senderUrl.startsWith("app://vault/");
  return false;
}

type Frame = { url: string };
type Contents = { mainFrame: Frame };

/** `mayCall`, and for a vault channel the sender must also be the vault window's own main frame. */
export function admits(
  channel: string,
  e: { sender: Contents; senderFrame: Frame | null },
  mode: Settings["mode"],
  vault: Contents | undefined,
): boolean {
  if (!mayCall(channel, e.senderFrame?.url ?? "", mode)) return false;
  return (
    CHANNELS[channel] !== "vault" ||
    (vault !== undefined &&
      e.sender === vault &&
      e.senderFrame === vault.mainFrame)
  );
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

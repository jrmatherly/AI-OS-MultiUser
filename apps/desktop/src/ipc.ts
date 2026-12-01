import type { Settings } from "./settings.js";

/** Every IPC channel, and which pages may use it. The preloads write these names out. */
export const CHANNELS: Record<string, "shell" | "product"> = {
  "shell:state": "shell",
  "shell:state-changed": "shell",
  "shell:choose-standalone": "shell",
  "shell:retry": "shell",
};

export type ShellState =
  | { view: "choose" }
  | { view: "starting" }
  | {
      view: "blocked";
      reason:
        | "storage-unavailable"
        | "secrets-missing"
        | "database"
        | "server-stopped";
    }
  | { view: "settings"; mode: "standalone" | "connect" };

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

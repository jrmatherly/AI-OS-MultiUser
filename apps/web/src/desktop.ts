/** What the desktop app's preload gives the page. Absent in a browser. */
export type AiosDesktop = {
  mode: "standalone";
  /** The backup key as a person writes it down, until `backupKeySeen`; then null. */
  takeBackupKey(): Promise<string | null>;
  backupKeySeen(): Promise<void>;
};

declare global {
  interface Window {
    aiosDesktop?: AiosDesktop;
  }
}

/** One person on one computer: no other members, and no signing out. */
export const isStandalone = () => window.aiosDesktop?.mode === "standalone";

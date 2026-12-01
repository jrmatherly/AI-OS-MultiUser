// The shell pages' bridge. A sandboxed preload can require only electron.
import electron = require("electron");

const { contextBridge, ipcRenderer } = electron;

contextBridge.exposeInMainWorld("aiosShell", {
  state: () => ipcRenderer.invoke("shell:state"),
  chooseStandalone: () => ipcRenderer.invoke("shell:choose-standalone"),
  retry: () => ipcRenderer.invoke("shell:retry"),
  takeBackupKey: () => ipcRenderer.invoke("shell:take-backup-key"),
  backupKeySeen: () => ipcRenderer.invoke("shell:backup-key-seen"),
  backupNow: () => ipcRenderer.invoke("shell:backup-now"),
  chooseBackupFolder: () => ipcRenderer.invoke("shell:choose-backup-folder"),
  restore: (typedKey: string) =>
    ipcRenderer.invoke("shell:restore", String(typedKey)),
  onState: (fn: (state: unknown) => void) => {
    ipcRenderer.on("shell:state-changed", (_e, state) => fn(state));
  },
});

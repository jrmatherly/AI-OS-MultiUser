// The product window's bridge, attached in standalone only. A sandboxed preload can require only electron.
import electron = require("electron");

const { contextBridge, ipcRenderer } = electron;

contextBridge.exposeInMainWorld("aiosDesktop", {
  mode: "standalone",
  takeBackupKey: () => ipcRenderer.invoke("app:take-backup-key"),
  backupKeySeen: () => ipcRenderer.invoke("app:backup-key-seen"),
});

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
  chooseConnect: (address: string) =>
    ipcRenderer.invoke("shell:choose-connect", String(address)),
  signIn: () => ipcRenderer.invoke("shell:sign-in"),
  forgetServer: () => ipcRenderer.invoke("shell:forget-server"),
  switchMode: () => ipcRenderer.invoke("shell:switch-mode"),
  connector: () => ipcRenderer.invoke("shell:connector"),
  setConnector: (enabled: boolean, port?: number) =>
    ipcRenderer.invoke(
      "shell:set-connector",
      Boolean(enabled),
      port === undefined ? undefined : Number(port),
    ),
  installUpdate: () => ipcRenderer.invoke("shell:install-update"),
  openReleasePage: () => ipcRenderer.invoke("shell:open-release-page"),
  back: () => ipcRenderer.invoke("shell:back"),
  assistant: () => ipcRenderer.invoke("shell:assistant"),
  setAssistant: (wish: unknown) =>
    ipcRenderer.invoke("shell:set-assistant", wish),
  stopDownload: () => ipcRenderer.invoke("shell:stop-download"),
  forgetModelKey: () => ipcRenderer.invoke("shell:forget-model-key"),
  removeAssistantProgram: () =>
    ipcRenderer.invoke("shell:remove-assistant-program"),
  restart: () => ipcRenderer.invoke("shell:restart"),
  onAssistant: (fn: (state: unknown) => void) => {
    ipcRenderer.on("shell:assistant-changed", (_e, state) => fn(state));
  },
  onState: (fn: (state: unknown) => void) => {
    ipcRenderer.on("shell:state-changed", (_e, state) => fn(state));
  },
});

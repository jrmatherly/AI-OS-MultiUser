// The shell pages' bridge. A sandboxed preload can require only electron.
import electron = require("electron");

const { contextBridge, ipcRenderer } = electron;

contextBridge.exposeInMainWorld("aiosShell", {
  state: () => ipcRenderer.invoke("shell:state"),
  chooseStandalone: () => ipcRenderer.invoke("shell:choose-standalone"),
  retry: () => ipcRenderer.invoke("shell:retry"),
  onState: (fn: (state: unknown) => void) => {
    ipcRenderer.on("shell:state-changed", (_e, state) => fn(state));
  },
});

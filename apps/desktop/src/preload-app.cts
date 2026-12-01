// The product window's bridge, attached in standalone only. A sandboxed preload can require only electron.
import electron = require("electron");

electron.contextBridge.exposeInMainWorld("aiosDesktop", { mode: "standalone" });

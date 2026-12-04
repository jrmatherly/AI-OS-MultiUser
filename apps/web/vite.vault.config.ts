import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The vault window's pages, which ship inside the desktop app and are served from app://vault.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist-vault",
    assetsInlineLimit: 0,
    // Its polyfill holds a fetch, and the page may reach nothing over the network.
    modulePreload: { polyfill: false },
    rollupOptions: { input: "vault.html" },
  },
});

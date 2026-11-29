import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // A data: URL would break img-src 'self' and font-src under default-src 'self'.
  build: { assetsInlineLimit: 0 },
});

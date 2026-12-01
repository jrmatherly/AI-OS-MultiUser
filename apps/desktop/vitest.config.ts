import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../vitest.base.js";

// e2e/ is Playwright's.
export default mergeConfig(
  base,
  defineConfig({
    test: { include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"] },
  }),
);

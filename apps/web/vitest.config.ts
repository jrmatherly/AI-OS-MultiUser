import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../vitest.base.js";

export default mergeConfig(
  base,
  defineConfig({
    // jsdom is the DOM DOMPurify documents support for; e2e/ is Playwright's.
    test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
  }),
);

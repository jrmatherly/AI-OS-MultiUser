import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../vitest.base.js";

export default mergeConfig(
  base,
  defineConfig({
    // jsdom is the DOM DOMPurify documents support for. Playwright runs e2e/*.spec.ts; e2e/*.test.ts test its helpers.
    test: {
      environment: "jsdom",
      include: ["src/**/*.test.ts", "src/**/*.test.tsx", "e2e/**/*.test.ts"],
    },
  }),
);

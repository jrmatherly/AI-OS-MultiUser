import { defineConfig } from "vitest/config";

export default defineConfig({
  // jsdom is the DOM DOMPurify documents support for; e2e/ is Playwright's.
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
});

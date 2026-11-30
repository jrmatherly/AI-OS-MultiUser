import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // jsdom is the DOM DOMPurify documents support for; e2e/ is Playwright's.
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
    // PGlite set-up is CPU-bound and passed 10 s on CI's two cores, as in core and server.
    hookTimeout: 60_000,
  },
});

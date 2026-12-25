import { defineConfig } from "@playwright/test";

// One worker: each spec drives one app instance through its tests in order.
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  timeout: 120_000,
  // launchTraced puts a trace in a test's folder before the test has passed or failed.
  preserveOutput: "failures-only",
  use: { trace: "retain-on-failure" },
});

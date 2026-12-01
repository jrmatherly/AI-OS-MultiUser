import { defineConfig } from "@playwright/test";

// One worker: each spec drives one app instance through its tests in order.
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  timeout: 120_000,
  use: { trace: "retain-on-failure" },
});

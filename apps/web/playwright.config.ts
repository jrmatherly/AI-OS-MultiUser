import { defineConfig, devices } from "@playwright/test";
import { PORTS } from "./e2e/global-setup";

// One worker: the tests share the seeded servers and change their data.
export default defineConfig({
  testDir: "e2e",
  // e2e/*.test.ts are Vitest tests of the set-up's helpers.
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { ...devices["Desktop Chrome"], trace: "retain-on-failure" },
  projects: [
    {
      name: "main",
      grepInvert: /@bootstrap|@escrow|@assistant/,
      use: { baseURL: `http://localhost:${PORTS.main}` },
    },
    {
      name: "assistant",
      grep: /@assistant/,
      use: { baseURL: `http://localhost:${PORTS.assistant}` },
    },
    {
      name: "bootstrap",
      grep: /@bootstrap/,
      use: { baseURL: `http://localhost:${PORTS.bootstrap}` },
    },
    {
      name: "escrow",
      grep: /@escrow/,
      use: { baseURL: `http://localhost:${PORTS.escrow}` },
    },
  ],
});

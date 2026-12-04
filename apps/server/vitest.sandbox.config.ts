import { defineConfig, mergeConfig } from "vitest/config";
import base from "../../vitest.base.js";

// `pnpm test:sandbox`: the tests that need a real OpenShell gateway, kept out of `pnpm test`.
export default mergeConfig(
  base,
  defineConfig({ test: { include: ["src/**/*.sandbox.ts"] } }),
);

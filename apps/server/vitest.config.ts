import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"],
    // PGlite set-up is CPU-bound. With every file starting at once it took
    // about 6 s at load 7, against 0.7 s alone, and passed 10 s on a busier machine.
    hookTimeout: 60_000,
  },
});

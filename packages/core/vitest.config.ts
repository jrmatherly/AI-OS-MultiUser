import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "dist/**"],
    // PGlite set-up is CPU-bound. With every file starting at once it took
    // about 3 s at load 6, and passed 10 s at load 18.
    hookTimeout: 60_000,
  },
});

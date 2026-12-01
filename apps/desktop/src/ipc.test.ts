import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CHANNELS, mayCall } from "./ipc.js";

const SHELL = "app://shell/";
const PRODUCT = "app://aios/personal";

test("a shell channel from app://shell/ is allowed", () => {
  for (const mode of [undefined, "standalone", "connect"] as const)
    expect(mayCall("shell:state", SHELL, mode)).toBe(true);
});

test("from app://aios/ it is refused", () => {
  expect(mayCall("shell:choose-standalone", PRODUCT, "standalone")).toBe(false);
  expect(mayCall("shell:state", "app://shell.evil/", undefined)).toBe(false);
  expect(mayCall("shell:state", "https://example.com/", undefined)).toBe(false);
});

test("a product channel is refused in connect mode", () => {
  // Task 6 adds the first product channel; until then a table with one stands in.
  const table = { ...CHANNELS, "app:backup": "product" as const };
  expect(mayCall("app:backup", PRODUCT, "standalone", table)).toBe(true);
  expect(mayCall("app:backup", PRODUCT, "connect", table)).toBe(false);
  expect(mayCall("app:backup", PRODUCT, undefined, table)).toBe(false);
  expect(mayCall("app:backup", SHELL, "standalone", table)).toBe(false);
});

test("an unknown channel is refused", () => {
  expect(mayCall("shell:unknown", SHELL, "standalone")).toBe(false);
  expect(mayCall("toString", SHELL, "standalone")).toBe(false);
});

test("the preloads use exactly the table's channels, each from its own preload", () => {
  const used = (file: string) =>
    new Set(
      [
        ...readFileSync(join(import.meta.dirname, file), "utf8").matchAll(
          /"((?:shell|app):[a-z-]+)"/g,
        ),
      ].map((m) => m[1]),
    );
  const byKind = (kind: string) =>
    new Set(
      Object.entries(CHANNELS)
        .filter(([, k]) => k === kind)
        .map(([c]) => c),
    );
  expect(used("preload-shell.cts")).toEqual(byKind("shell"));
  expect(used("preload-app.cts")).toEqual(byKind("product"));
});

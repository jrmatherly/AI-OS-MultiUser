import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const src = dirname(fileURLToPath(import.meta.url));

function reach(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const text = readFileSync(file, "utf8");
    for (const [, spec] of text.matchAll(
      /(?:from|import)\s*\(?\s*["']([^"']+)["']/g,
    )) {
      if (spec?.startsWith(".")) {
        visit(join(dirname(file), spec.replace(/\.js$/, ".ts")));
      } else if (spec) packages.add(spec);
    }
  };
  visit(join(src, entry));
  return { files, packages };
}

test("the device entry reaches no database code", () => {
  const { files, packages } = reach("device.ts");
  expect(files.size).toBeGreaterThan(1);
  for (const f of files) expect(relative(src, f)).not.toMatch(/^db\//);
  for (const p of ["kysely", "pg", "@electric-sql/pglite"]) {
    expect(
      [...packages].filter((s) => s === p || s.startsWith(`${p}/`)),
    ).toEqual([]);
  }
});

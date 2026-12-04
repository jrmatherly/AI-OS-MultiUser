import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { TEST_ENV } from "./testing/env.js";

// Rules that span packages, so no one package's files show them.
const root = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const packages = ["apps", "packages"].flatMap((dir) =>
  readdirSync(join(root, dir), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => `${dir}/${e.name}`),
);

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const path = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(path);
    return /\.[mc]?[tj]sx?$/.test(e.name) ? [path] : [];
  });
}

it("every package's vitest config builds on vitest.base.ts", () => {
  const configs = packages
    .map((p) => `${p}/vitest.config.ts`)
    .filter((path) => {
      try {
        read(path);
        return true;
      } catch {
        return false;
      }
    });
  expect(configs.length).toBeGreaterThanOrEqual(3);
  for (const path of configs) {
    expect({
      [path]: /from "\.\.\/\.\.\/vitest\.base\.js"/.test(read(path)),
    }).toEqual({
      [path]: true,
    });
  }
});

it("turbo passes CI and every variable that gates a test suite", () => {
  const { env } = JSON.parse(read("turbo.json")).tasks.test as {
    env: string[];
  };
  expect(env).toEqual(expect.arrayContaining(["CI", ...TEST_ENV]));
});

it("test variables are read through testEnv, which refuses to skip in CI", () => {
  const direct = packages
    .flatMap((p) => sources(`${p}/src`))
    .filter((path) => path !== "packages/core/src/testing/env.ts")
    .filter((path) =>
      // A member or index read, optional chaining included, or a destructuring.
      /process\.env\??\.?\[?["'`]?TEST_|\{[^}]*\bTEST_[A-Z_]+[^}]*\}\s*=\s*process\.env/.test(
        read(path),
      ),
    );
  expect(direct).toEqual([]);
});

it("a test's temp folder is inside the one the run removes", () => {
  // vitest.tmp.ts: without it the desktop tests left about 1 GB a day in the system's temp folder.
  expect(basename(tmpdir())).toMatch(/^at-/);
});

it("the server reads approval links with the marked version the web page renders with", () => {
  const marked = (path: string) =>
    (JSON.parse(read(path)) as { dependencies: Record<string, string> })
      .dependencies.marked;
  expect(marked("apps/server/package.json")).toBe(
    marked("apps/web/package.json"),
  );
});

it("the assistant's tests write a character that does not print as an escape", () => {
  const hidden =
    /\p{Cf}|[\u00AD\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]|\u034F|[\uFE00-\uFE0F]|[\u{E0100}-\u{E01EF}]/gu;
  const dir = "apps/server/src/assistant";
  const found = readdirSync(join(root, dir))
    .filter((name) => name.endsWith(".test.ts"))
    .flatMap((name) =>
      [...read(`${dir}/${name}`).matchAll(hidden)].map(
        ([ch]) =>
          `${name}: U+${(ch.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`,
      ),
    );
  expect(found).toEqual([]);
});

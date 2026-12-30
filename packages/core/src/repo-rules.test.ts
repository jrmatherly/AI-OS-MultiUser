import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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

it("the sandbox image and the Mac app install the Agent SDK's own Claude Code", () => {
  const sdk = JSON.parse(
    read(
      "apps/server/node_modules/@anthropic-ai/claude-agent-sdk/package.json",
    ),
  ) as { claudeCodeVersion: string };
  const [, installed] =
    /@anthropic-ai\/claude-code@(\S+)/.exec(
      read("deploy/assistant/Dockerfile"),
    ) ?? [];
  expect(installed).toBe(sdk.claudeCodeVersion);
  // The Mac app's own download. Its hashes move with it, as program.ts says.
  const [, pinned] =
    /^const VERSION = "(.+)";$/m.exec(
      read("apps/desktop/src/assistant/program.ts"),
    ) ?? [];
  expect(pinned).toBe(sdk.claudeCodeVersion);
});

it("the assistant's tests write a character that does not print as an escape", () => {
  const hidden =
    /(?![\n\t ])[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu;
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

it("the Mac's sandbox is tested on the macOS runner, since the check job's Linux skips it", () => {
  const step =
    / {6}- if: (.*)\n {8}run: pnpm --filter @aios\/server exec vitest run src\/assistant\/mac\.test\.ts\n/.exec(
      read(".github/workflows/desktop.yml"),
    );
  expect(step?.[1]).toContain("runner.os == 'macOS'");
  read("apps/server/src/assistant/mac.test.ts");
});

it("the server's entry point imports nothing from testing", () => {
  // The container image deletes dist/testing, so main.js must not reach it.
  const reached = new Set<string>();
  const todo = ["apps/server/src/main.ts"];
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    for (const [, spec = ""] of read(file).matchAll(
      /(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g,
    )) {
      todo.push(join(dirname(file), spec.replace(/\.js$/, ".ts")));
    }
  }
  expect(reached.size).toBeGreaterThan(10);
  expect(
    [...reached].filter((f) => f.startsWith("apps/server/src/testing/")),
  ).toEqual([]);
});

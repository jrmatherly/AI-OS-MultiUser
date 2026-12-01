import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const PLUGIN = join(import.meta.dirname, "../plugin.mjs");

const scratch = mkdtempSync(join(tmpdir(), "aios-plugin-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function generate(
  args: string[],
  out = join(mkdtempSync(join(scratch, "out-")), "plugin"),
  env: NodeJS.ProcessEnv = {},
) {
  const r = spawnSync(process.execPath, [PLUGIN, ...args, "--out", out], {
    encoding: "utf8",
    env: { ...process.env, INIT_CWD: undefined, ...env },
  });
  const json = (path: string) =>
    JSON.parse(readFileSync(join(out, path), "utf8"));
  return { status: r.status, stderr: r.stderr, out, json };
}

it("generates the four parts", () => {
  const r = generate(["--url", "https://notes.example.com"]);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(r.json(".mcp.json")).toEqual({
    mcpServers: {
      aios: { type: "http", url: "https://notes.example.com/mcp" },
    },
  });
  expect(existsSync(join(r.out, "skills/audit/SKILL.md"))).toBe(true);
  const description =
    "The AIOS skills, and the notes server at https://notes.example.com/mcp.";
  // Exactly these: a version here would pin installed copies and keep them from updating.
  expect(r.json(".claude-plugin/plugin.json")).toEqual({
    name: "aios",
    description,
    author: { name: "aios" },
  });
  expect(r.json(".claude-plugin/marketplace.json")).toMatchObject({
    name: "aios-marketplace",
    description,
    plugins: [{ name: "aios", source: "./" }],
  });
});

it("refuses a plain http address that is not localhost", () => {
  const r = generate(["--url", "http://notes.example.com"]);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain("--url");
  expect(existsSync(r.out)).toBe(false);
});

it("a trailing slash on --url does not double", () => {
  const r = generate(["--url", "https://notes.example.com/"]);
  expect(r.status).toBe(0);
  expect(r.json(".mcp.json").mcpServers.aios.url).toBe(
    "https://notes.example.com/mcp",
  );
});

/** Every file under a folder, by relative path, with its bytes. */
function contents(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const full = join(dir, path);
    if (lstatSync(full).isFile()) {
      files[path] = readFileSync(full).toString("base64");
    }
  }
  return files;
}

it("refuses a non-empty folder it did not make, and leaves it unchanged", () => {
  const out = mkdtempSync(join(scratch, "foreign-"));
  writeFileSync(join(out, ".mcp.json"), '{"mcpServers":{}}');
  mkdirSync(join(out, "skills/audit"), { recursive: true });
  writeFileSync(join(out, "skills/audit/SKILL.md"), "mine");
  writeFileSync(join(out, "notes.md"), "keep");
  const before = contents(out);
  const r = generate(["--url", "https://notes.example.com"], out);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("--out");
  expect(contents(out)).toEqual(before);
});

it("a rerun over its own output takes the new address", () => {
  const first = generate(["--url", "https://notes.example.com"]);
  expect(first.status).toBe(0);
  const r = generate(["--url", "https://other.example.com"], first.out);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(r.json(".mcp.json").mcpServers.aios.url).toBe(
    "https://other.example.com/mcp",
  );
});

it("refuses a previous output made for another name", () => {
  const first = generate([
    "--url",
    "https://notes.example.com",
    "--name",
    "other",
  ]);
  expect(first.status).toBe(0);
  const before = contents(first.out);
  const r = generate(["--url", "https://notes.example.com"], first.out);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("--out");
  expect(contents(first.out)).toEqual(before);
});

it("a relative --out is taken from the folder pnpm ran in", () => {
  const cwd = mkdtempSync(join(scratch, "cwd-"));
  const r = generate(["--url", "https://notes.example.com"], "rel-out", {
    INIT_CWD: cwd,
  });
  expect(r.status).toBe(0);
  expect(existsSync(join(cwd, "rel-out/.mcp.json"))).toBe(true);
});

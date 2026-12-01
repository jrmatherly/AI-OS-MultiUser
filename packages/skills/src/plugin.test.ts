import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const PLUGIN = join(import.meta.dirname, "../plugin.mjs");

const scratch = mkdtempSync(join(tmpdir(), "aios-plugin-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function generate(...args: string[]) {
  const out = join(mkdtempSync(join(scratch, "out-")), "plugin");
  const r = spawnSync(process.execPath, [PLUGIN, ...args, "--out", out], {
    encoding: "utf8",
  });
  const json = (path: string) =>
    JSON.parse(readFileSync(join(out, path), "utf8"));
  return { status: r.status, stderr: r.stderr, out, json };
}

it("generates the four parts", () => {
  const r = generate("--url", "https://notes.example.com");
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(r.json(".mcp.json")).toEqual({
    mcpServers: {
      aios: { type: "http", url: "https://notes.example.com/mcp" },
    },
  });
  expect(existsSync(join(r.out, "skills/audit/SKILL.md"))).toBe(true);
  expect(r.json(".claude-plugin/plugin.json").name).toBe("aios");
  expect(r.json(".claude-plugin/marketplace.json")).toMatchObject({
    name: "aios-marketplace",
    plugins: [{ name: "aios", source: "./" }],
  });
});

it("refuses a plain http address that is not localhost", () => {
  const r = generate("--url", "http://notes.example.com");
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain("--url");
  expect(existsSync(r.out)).toBe(false);
});

it("a trailing slash on --url does not double", () => {
  const r = generate("--url", "https://notes.example.com/");
  expect(r.status).toBe(0);
  expect(r.json(".mcp.json").mcpServers.aios.url).toBe(
    "https://notes.example.com/mcp",
  );
});

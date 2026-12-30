// Gathers what electron-builder packs: the app's production dependencies as
// real folders in a hoisted node_modules, the built web UI in stage/web, and the vault window's pages in stage/vault.
import { execFileSync } from "node:child_process";
import { cpSync, globSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

const desktop = join(import.meta.dirname, "..");
const stage = join(desktop, "stage");

rmSync(stage, { recursive: true, force: true });
execFileSync(
  "pnpm",
  [
    "--filter",
    "@aios/desktop",
    "deploy",
    "--prod",
    "--config.node-linker=hoisted",
    stage,
  ],
  { cwd: desktop, stdio: "inherit", shell: process.platform === "win32" },
);
// The Agent SDK's own Claude Code, a 400 MB package for each platform: its licence grants no right to pass it on, and the
// server never starts it.
for (const dir of globSync("node_modules/@anthropic-ai/claude-agent-sdk-*", {
  cwd: stage,
}))
  rmSync(join(stage, dir), { recursive: true });
// Not a glob: that skips folders whose name starts with a dot, such as .pnpm.
const left = readdirSync(stage, { recursive: true }).filter((path) =>
  ["claude", "claude.exe"].includes(basename(path)),
);
if (left.length > 0)
  throw new Error(`Claude Code is in the package: ${left.join(", ")}`);
cpSync(join(desktop, "../web/dist"), join(stage, "web"), { recursive: true });
cpSync(join(desktop, "../web/dist-vault"), join(stage, "vault"), {
  recursive: true,
});

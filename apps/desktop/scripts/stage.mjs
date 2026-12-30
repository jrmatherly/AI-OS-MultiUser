// Gathers what electron-builder packs: the app's production dependencies as
// real folders in a hoisted node_modules, the built web UI in stage/web, and the vault window's pages in stage/vault.
import { execFileSync } from "node:child_process";
import { cpSync, globSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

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
// The Agent SDK's own Claude Code, a 400 MB package for each platform: the server never starts it, and Anthropic has not
// said that we may pass it on.
for (const dir of globSync("node_modules/@anthropic-ai/claude-agent-sdk-*", {
  cwd: stage,
}))
  rmSync(join(stage, dir), { recursive: true });
// By size, so that one renamed or compressed is found too. Not a glob, which skips a folder such as .pnpm.
const big = readdirSync(stage, { recursive: true }).filter(
  (path) => statSync(join(stage, path)).size > 50 * 1024 * 1024,
);
if (big.length > 0)
  throw new Error(`A file over 50 MB, as Claude Code is: ${big.join(", ")}`);
cpSync(join(desktop, "../web/dist"), join(stage, "web"), { recursive: true });
cpSync(join(desktop, "../web/dist-vault"), join(stage, "vault"), {
  recursive: true,
});

// Gathers what electron-builder packs: the app's production dependencies as
// real folders in a hoisted node_modules, the built web UI in stage/web, and the vault window's pages in stage/vault.
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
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
cpSync(join(desktop, "../web/dist"), join(stage, "web"), { recursive: true });
cpSync(join(desktop, "../web/dist-vault"), join(stage, "vault"), {
  recursive: true,
});

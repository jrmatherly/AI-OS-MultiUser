// Copies the kit's skills into dist/skills, after checking them all, and the
// assistant's shipped texts into the folder beside it.
// Usage: node build.mjs [source] [output]. Runs after tsc, which writes dist/index.js.
import { cpSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SKILL_LIMITS } from "@modelcontextprotocol/server/ext/skills";
import { SKILL_NAMES } from "./dist/index.js";

const [
  source = join(import.meta.dirname, "../../.claude/skills"),
  output = join(import.meta.dirname, "dist/skills"),
] = process.argv.slice(2);

function fail(message) {
  console.error(`skills: ${message}`);
  process.exit(1);
}

// Files at the top, such as .DS_Store, are not skills.
for (const entry of readdirSync(source, { withFileTypes: true })) {
  if (entry.isSymbolicLink()) fail(`${entry.name} is a symbolic link`);
  if (entry.isDirectory() && !SKILL_NAMES.includes(entry.name)) {
    fail(`${entry.name} is not in SKILL_NAMES`);
  }
}

/** Counts a folder's files and bytes, refusing anything that is not a plain file or folder. */
function measure(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = measure(path);
      files += inner.files;
      bytes += inner.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += lstatSync(path).size;
    } else {
      fail(`${path} is a symbolic link or not a regular file`);
    }
  }
  return { files, bytes };
}

for (const name of SKILL_NAMES) {
  const dir = join(source, name);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    fail(`${name} is missing or not a folder`);
  }
  if (!lstatSync(join(dir, "SKILL.md"), { throwIfNoEntry: false })?.isFile()) {
    fail(`${name} has no SKILL.md`);
  }
  const { files, bytes } = measure(dir);
  if (files > SKILL_LIMITS.files) {
    fail(`${name} has ${files} files, over ${SKILL_LIMITS.files}`);
  }
  if (bytes > SKILL_LIMITS.bytes) {
    fail(`${name} holds ${bytes} bytes, over ${SKILL_LIMITS.bytes}`);
  }
}

rmSync(output, { recursive: true, force: true });
for (const name of SKILL_NAMES) {
  cpSync(join(source, name), join(output, name), { recursive: true });
}

// Beside the output, so a test's build writes its own copy and not dist's.
const assistant = join(output, "../assistant");
rmSync(assistant, { recursive: true, force: true });
cpSync(join(import.meta.dirname, "assistant"), assistant, { recursive: true });

// Writes a Claude Code plugin, also a one-plugin marketplace: the built skills plus this server's MCP address.
// Usage: node plugin.mjs --url <https url> --out <dir> [--name aios]. Needs the build's dist/skills.
// A relative --out is taken from the folder pnpm was run in.
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SKILL_NAMES, SKILLS_ROOT } from "./dist/index.js";

function fail(message) {
  console.error(`plugin: ${message}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      url: { type: "string" },
      out: { type: "string" },
      name: { type: "string", default: "aios" },
    },
  }));
} catch (e) {
  fail(e.message);
}
const { url, name } = values;
if (!url || !values.out)
  fail("usage: --url <https url> --out <dir> [--name aios]");
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
  fail(`--name ${name} is not kebab-case`);
}

let address;
try {
  address = new URL(url);
} catch {
  fail(`--url ${url} is not an address`);
}
const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
if (
  !(address.protocol === "https:" || (address.protocol === "http:" && local))
) {
  fail(`--url must be https://, or http:// on localhost, not ${url}`);
}
// The plugin carries no secret, and the server's address is a base, not a query.
if (address.username || address.password || address.search || address.hash) {
  fail("--url must not carry a user, password, query or fragment");
}
const mcp = `${address.href.replace(/\/+$/, "")}/mcp`;

// pnpm runs the script in packages/skills; INIT_CWD is the folder the person ran pnpm from.
const out = resolve(process.env.INIT_CWD ?? process.cwd(), values.out);
const outStat = lstatSync(out, { throwIfNoEntry: false });
if (outStat && !outStat.isDirectory()) fail(`--out ${out} is not a folder`);
// Write only into a new or empty folder, or over this generator's own output for the same name.
if (outStat && readdirSync(out).length > 0) {
  let previous;
  try {
    previous = JSON.parse(
      readFileSync(join(out, ".claude-plugin/marketplace.json"), "utf8"),
    ).name;
  } catch {}
  if (previous !== `${name}-marketplace`) {
    fail(`--out ${out} is not empty and is not a previous ${name} plugin`);
  }
}

const description = `The AIOS skills, and the notes server at ${mcp}.`;
const write = (path, value) =>
  writeFileSync(join(out, path), `${JSON.stringify(value, null, 2)}\n`);

mkdirSync(join(out, ".claude-plugin"), { recursive: true });
write(".claude-plugin/marketplace.json", {
  name: `${name}-marketplace`,
  description,
  owner: { name },
  plugins: [{ name, source: "./", description }],
});
// No version: a pinned one would keep installed copies from updating until someone raised it.
write(".claude-plugin/plugin.json", { name, description, author: { name } });
write(".mcp.json", { mcpServers: { [name]: { type: "http", url: mcp } } });
for (const skill of SKILL_NAMES) {
  rmSync(join(out, "skills", skill), { recursive: true, force: true });
  cpSync(join(SKILLS_ROOT, skill), join(out, "skills", skill), {
    recursive: true,
  });
}

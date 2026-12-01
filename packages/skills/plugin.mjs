// Writes a Claude Code plugin, also a one-plugin marketplace: the built skills plus this server's MCP address.
// Usage: node plugin.mjs --url <https url> --out <dir> [--name aios]. Needs the build's dist/skills.
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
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
const { url, out, name } = values;
if (!url || !out) fail("usage: --url <https url> --out <dir> [--name aios]");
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

const { version } = JSON.parse(
  readFileSync(join(import.meta.dirname, "package.json"), "utf8"),
);
const description = `The AIOS skills, and the notes server at ${mcp}.`;
const write = (path, value) =>
  writeFileSync(join(out, path), `${JSON.stringify(value, null, 2)}\n`);

mkdirSync(join(out, ".claude-plugin"), { recursive: true });
write(".claude-plugin/marketplace.json", {
  name: `${name}-marketplace`,
  owner: { name },
  plugins: [{ name, source: "./", description }],
});
write(".claude-plugin/plugin.json", { name, version, description });
write(".mcp.json", { mcpServers: { [name]: { type: "http", url: mcp } } });
for (const skill of SKILL_NAMES) {
  rmSync(join(out, "skills", skill), { recursive: true, force: true });
  cpSync(join(SKILLS_ROOT, skill), join(out, "skills", skill), {
    recursive: true,
  });
}

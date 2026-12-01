// Cuts one version's notes out of CHANGELOG.md, for the update feed and the release page.
//   node scripts/release-notes.mjs [version]   writes build/release-notes.md and prints its path
// Without a version it takes package.json's. It stops with exit code 1 when the changelog has no entry for it.
// electron-builder reads build/release-notes.md by that name and puts it into latest*.yml.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The text under "## <version>" up to the next "## " heading, trimmed. null when the heading is missing or its section is empty. */
export function notesFor(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.indexOf(`## ${version}`);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  const notes = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  return notes === "" ? null : notes;
}

if (import.meta.main) {
  const dir = join(import.meta.dirname, "..");
  const version =
    process.argv[2] ??
    JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  const notes = notesFor(
    readFileSync(join(dir, "CHANGELOG.md"), "utf8"),
    version,
  );
  if (notes === null) {
    console.error(`no changelog entry for ${version}`);
    process.exit(1);
  }
  mkdirSync(join(dir, "build"), { recursive: true });
  const file = join(dir, "build", "release-notes.md");
  writeFileSync(file, `${notes}\n`);
  console.log(file);
}

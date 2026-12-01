// Writes release/SHA256SUMS.txt, in sha256sum's format, for every file CI uploads.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..", "release");
const names = readdirSync(dir)
  .filter((n) => /\.(dmg|zip|exe|blockmap)$|^latest.*\.yml$/.test(n))
  .sort();
if (names.length === 0) throw new Error("no installer in release/");
const lines = names.map(
  (n) =>
    `${createHash("sha256")
      .update(readFileSync(join(dir, n)))
      .digest("hex")}  ${n}`,
);
writeFileSync(join(dir, "SHA256SUMS.txt"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));

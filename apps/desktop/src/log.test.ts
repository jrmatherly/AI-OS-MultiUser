import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { trimLog } from "./log.js";

const MiB = 1024 * 1024;
const file = () => join(mkdtempSync(join(tmpdir(), "aios-log-")), "app.log");

test("a log over 5 MiB keeps its last 5 MiB", () => {
  const path = file();
  const tail = Buffer.alloc(5 * MiB, "b");
  tail.write("the last line\n", 5 * MiB - 14);
  writeFileSync(path, Buffer.concat([Buffer.alloc(MiB + 7, "a"), tail]));
  trimLog(path);
  expect(readFileSync(path).equals(tail)).toBe(true);
});

test("a shorter log is untouched", () => {
  const path = file();
  const all = Buffer.alloc(5 * MiB, "c");
  writeFileSync(path, all);
  trimLog(path);
  expect(readFileSync(path).equals(all)).toBe(true);
  // No log yet is not an error.
  expect(() => trimLog(`${path}.none`)).not.toThrow();
});

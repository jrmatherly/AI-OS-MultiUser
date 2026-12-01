import { readFileSync, writeFileSync } from "node:fs";

const KEEP = 5 * 1024 * 1024;

/** Cuts `logs/app.log` to its last 5 MiB, at launch. */
export function trimLog(file: string): void {
  let all: Buffer;
  try {
    all = readFileSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  if (all.length > KEEP) writeFileSync(file, all.subarray(all.length - KEEP));
}

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Keychain, writeSealedFile } from "../secrets.js";
import type { Wrapped } from "./key.js";

/** The file for one person at one origin: <userData>/vault/<first 32 hex of SHA-256(origin + "\n" + userId)>.bin */
export function keyFilePath(
  userData: string,
  origin: string,
  userId: string,
): string {
  const name = createHash("sha256")
    .update(`${origin}\n${userId}`)
    .digest("hex")
    .slice(0, 32);
  return join(userData, "vault", `${name}.bin`);
}

function isWrapped(v: unknown): v is Wrapped {
  const w = v as Record<string, unknown> | null;
  const kdf = w?.kdf as Record<string, unknown> | null | undefined;
  return (
    typeof w === "object" &&
    w !== null &&
    w.v === 1 &&
    typeof kdf === "object" &&
    kdf !== null &&
    ["memoryKiB", "iterations", "parallelism"].every(
      (k) => typeof kdf[k] === "number",
    ) &&
    ["salt", "nonce", "wrapped"].every((k) => typeof w[k] === "string")
  );
}

/** null when there is none. */
export function readKeyFile(path: string, keychain: Keychain): Wrapped | null {
  let sealed: Buffer;
  try {
    sealed = readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const w: unknown = JSON.parse(keychain.open(sealed));
  if (!isWrapped(w))
    throw new Error("The vault key file is not one this app wrote");
  return w;
}

/** Writes a new file. An existing one is first renamed to <path>.old-<ISO time>, never overwritten or deleted. */
export function writeKeyFile(
  path: string,
  keychain: Keychain,
  w: Wrapped,
): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path)) retireKeyFile(path);
  writeSealedFile(path, keychain.seal(JSON.stringify(w)));
}

/** Renames the file to <path>.old-<ISO time>. */
export function retireKeyFile(path: string): void {
  // Windows refuses ":" in a file name.
  const base = `${path}.old-${new Date().toISOString().replaceAll(":", "-")}`;
  let to = base;
  // Two retirements in one millisecond would otherwise overwrite the first.
  for (let n = 1; existsSync(to); n++) to = `${base}-${n}`;
  renameSync(path, to);
}

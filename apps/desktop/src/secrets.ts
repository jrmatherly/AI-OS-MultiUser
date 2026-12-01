import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The operating system's secure storage: `safeStorage` in the app, a fake in tests. */
export type Vault = {
  available(): boolean;
  seal(text: string): Buffer;
  open(sealed: Buffer): string;
};

/** What opens the local database. Losing it loses the notes, so it is never made again for existing data. */
export type Secrets = {
  pepper: string;
  authSecret: string;
  password: string;
  backupKey: string;
  backupKeySeen: boolean;
};

const FILE = "secrets.bin";

export function newSecrets(): Secrets {
  const bytes = (encoding: BufferEncoding) =>
    randomBytes(32).toString(encoding);
  return {
    pepper: bytes("base64"),
    authSecret: bytes("base64url"),
    password: bytes("base64url"),
    backupKey: bytes("base64"),
    backupKeySeen: false,
  };
}

function isSecrets(v: unknown): v is Secrets {
  const s = v as Record<string, unknown> | null;
  return (
    typeof s === "object" &&
    s !== null &&
    ["pepper", "authSecret", "password", "backupKey"].every(
      (k) => typeof s[k] === "string" && s[k] !== "",
    ) &&
    typeof s.backupKeySeen === "boolean"
  );
}

export function readSecrets(
  dir: string,
  vault: Vault,
): Secrets | "missing" | "unreadable" {
  let sealed: Buffer;
  try {
    sealed = readFileSync(join(dir, FILE));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    return "unreadable";
  }
  try {
    const s: unknown = JSON.parse(vault.open(sealed));
    return isSecrets(s) ? s : "unreadable";
  } catch {
    return "unreadable";
  }
}

/** A temporary file, flushed, then a rename: a crash leaves the old file or the new one. */
export function writeSecrets(dir: string, vault: Vault, s: Secrets): void {
  const file = join(dir, FILE);
  const tmp = `${file}.tmp`;
  // A leftover from a crash keeps its mode; a fresh file gets 0600.
  rmSync(tmp, { force: true });
  writeFileSync(tmp, vault.seal(JSON.stringify(s)), {
    mode: 0o600,
    flush: true,
  });
  renameSync(tmp, file);
}

/** For a CI runner whose keychain refuses secure storage. A packaged build never reads the variable. */
export function testVault(
  packaged: boolean,
  env: NodeJS.ProcessEnv,
): Vault | undefined {
  if (packaged || env.AIOS_TEST_VAULT !== "plain") return undefined;
  return {
    available: () => true,
    seal: (text) => Buffer.from(text),
    open: (sealed) => sealed.toString(),
  };
}

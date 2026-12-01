// shortcut: the whole backup is held in memory, so a database near 1 GiB may not fit; stream it when a person reports one.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import type { Secrets } from "../secrets.js";
import { DAY_MS } from "../update.js";

export type BackupContents = {
  secrets: Omit<Secrets, "backupKey" | "backupKeySeen">;
  archive: Uint8Array;
  appVersion: string;
  createdAt: string;
};

export class BackupError extends Error {
  constructor(readonly code: "NOT_A_BACKUP" | "WRONG_KEY" | "NEWER_VERSION") {
    super(code);
    this.name = "BackupError";
  }
}

const MAGIC = Buffer.from("AIOSBK1\n");
const NONCE = 12;
const TAG = 16;
// A prerelease or build suffix is allowed and ignored when comparing.
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

/** major, minor and patch, or null when the version does not start with them. */
const release = (v: string) =>
  VERSION_RE.exec(v)?.slice(1, 4).map(Number) ?? null;

/** Everything before the nonce is associated data, so a changed header line fails to open. */
export function sealBackup(
  contents: BackupContents,
  backupKey: Buffer,
): Buffer {
  const { appVersion, createdAt } = contents;
  // A file openBackup would refuse is never written.
  if (release(appVersion) === null)
    throw new Error("the app version does not start with major.minor.patch");
  const header = Buffer.concat([
    MAGIC,
    Buffer.from(`${JSON.stringify({ appVersion, createdAt })}\n`),
  ]);
  const { pepper, authSecret, password } = contents.secrets;
  const secrets = Buffer.from(JSON.stringify({ pepper, authSecret, password }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(secrets.length);
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv("aes-256-gcm", backupKey, nonce);
  cipher.setAAD(header);
  const body = Buffer.concat([
    cipher.update(length),
    cipher.update(secrets),
    cipher.update(contents.archive),
    cipher.final(),
  ]);
  return Buffer.concat([header, nonce, body, cipher.getAuthTag()]);
}

/** A running version that does not parse counts as 0.0.0, so it opens nothing newer. */
const newer = (a: number[], running: string) => {
  const b = release(running) ?? [0, 0, 0];
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && (a[i] ?? 0) > (b[i] ?? 0);
};

const text = (v: unknown, k: string) =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as Record<string, unknown>)[k] === "string";

export function openBackup(
  file: Buffer,
  backupKey: Buffer,
  runningVersion: string,
): BackupContents {
  const notABackup = new BackupError("NOT_A_BACKUP");
  const end = file.indexOf(0x0a, MAGIC.length);
  if (!file.subarray(0, MAGIC.length).equals(MAGIC) || end < 0)
    throw notABackup;
  let meta: unknown;
  try {
    meta = JSON.parse(file.subarray(MAGIC.length, end).toString("utf8"));
  } catch {
    throw notABackup;
  }
  if (!text(meta, "appVersion") || !text(meta, "createdAt")) throw notABackup;
  const { appVersion, createdAt } = meta as {
    appVersion: string;
    createdAt: string;
  };
  const made = release(appVersion);
  if (made === null) throw notABackup;
  if (newer(made, runningVersion)) throw new BackupError("NEWER_VERSION");

  const body = file.subarray(end + 1);
  if (body.length < NONCE + 4 + TAG) throw notABackup;
  let plain: Buffer;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      backupKey,
      body.subarray(0, NONCE),
    );
    decipher.setAAD(file.subarray(0, end + 1));
    decipher.setAuthTag(body.subarray(body.length - TAG));
    plain = Buffer.concat([
      decipher.update(body.subarray(NONCE, body.length - TAG)),
      decipher.final(),
    ]);
  } catch {
    throw new BackupError("WRONG_KEY");
  }
  const n = plain.readUInt32BE(0);
  let secrets: unknown;
  try {
    secrets = JSON.parse(plain.subarray(4, 4 + n).toString("utf8"));
  } catch {
    throw notABackup;
  }
  if (!["pepper", "authSecret", "password"].every((k) => text(secrets, k)))
    throw notABackup;
  const { pepper, authSecret, password } = secrets as BackupContents["secrets"];
  return {
    secrets: { pepper, authSecret, password },
    archive: new Uint8Array(plain.subarray(4 + n)),
    appVersion,
    createdAt,
  };
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const KEY_CHARS = 52;

/** 52 base32 characters in groups of 4, for a person to write down. */
export function showKey(key: Buffer): string {
  let out = "";
  let value = 0;
  let bits = 0;
  for (const byte of key) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return (out.match(/.{1,4}/g) ?? []).join(" ");
}

/** The key a person typed, in any case and with any spacing, or null. */
export function readKey(typed: string): Buffer | null {
  const chars = typed.replace(/[\s-]/g, "").toUpperCase();
  if (chars.length !== KEY_CHARS || /[^A-Z2-7]/.test(chars)) return null;
  const bytes: number[] = [];
  let value = 0;
  let bits = 0;
  for (const c of chars) {
    value = (value << 5) | BASE32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes.slice(0, 32));
}

/** Names the key in a file name without giving away any of it. */
export function keyId(backupKey: Buffer): string {
  return createHash("sha256")
    .update("aios-backup-key-id")
    .update(backupKey)
    .digest("hex")
    .slice(0, 8);
}

/** YYYYMMDD-HHMMSS in UTC, so names sort by time. */
export function stamp(at: Date): string {
  return at
    .toISOString()
    .replace(/\.\d+Z$/, "")
    .replaceAll(/[-:]/g, "")
    .replace("T", "-");
}

export function backupName(at: Date, id: string): string {
  return `aios-backup-${id}-${stamp(at)}.aiosbackup`;
}

/** The backups under this key beyond the newest `keep`. A file under another key is never listed. */
export function toPrune(names: string[], id: string, keep: number): string[] {
  const ours = new RegExp(`^aios-backup-${id}-\\d{8}-\\d{6}\\.aiosbackup$`);
  const mine = names.filter((n) => ours.test(n)).sort();
  return mine.slice(0, Math.max(0, mine.length - keep));
}

const KEPT = 7;

/** At launch: whether to write a backup into the folder, and which older ones of this key to remove after. */
export function launchBackup(
  settings: { backupDir?: string; lastBackupAt?: string },
  keySeen: boolean,
  names: string[],
  id: string,
  now: Date,
):
  | {
      write: false;
      reason:
        | "no folder"
        | "not due"
        | "waiting until the backup key has been seen";
    }
  | { write: true; name: string; prune: string[] } {
  if (settings.backupDir === undefined)
    return { write: false, reason: "no folder" };
  // A date that does not parse is NaN, and NaN < DAY_MS is false: due.
  if (now.getTime() - Date.parse(settings.lastBackupAt ?? "") < DAY_MS)
    return { write: false, reason: "not due" };
  if (!keySeen)
    return {
      write: false,
      reason: "waiting until the backup key has been seen",
    };
  const name = backupName(now, id);
  return { write: true, name, prune: toPrune([...names, name], id, KEPT) };
}

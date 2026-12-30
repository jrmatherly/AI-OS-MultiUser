import { createDecipheriv, randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { newSecrets } from "../secrets.js";
import {
  type BackupContents,
  BackupError,
  backupName,
  keyId,
  launchBackup,
  openBackup,
  readKey,
  sealBackup,
  showKey,
  toPrune,
} from "./backup.js";

const { pepper, authSecret, password } = newSecrets();
const contents: BackupContents = {
  secrets: { pepper, authSecret, password },
  archive: new Uint8Array(randomBytes(4096)),
  appVersion: "0.1.0",
  createdAt: "2026-12-01T10:00:00.000Z",
};
const key = randomBytes(32);

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof BackupError) return e.code;
    throw e;
  }
  return "opened";
};

test("seal then open round-trips", () => {
  expect(openBackup(sealBackup(contents, key), key, "0.1.0")).toEqual(contents);
});

test("a wrong key is WRONG_KEY", () => {
  const file = sealBackup(contents, key);
  expect(code(() => openBackup(file, randomBytes(32), "0.1.0"))).toBe(
    "WRONG_KEY",
  );
});

test("one flipped byte in the body is WRONG_KEY", () => {
  const file = sealBackup(contents, key);
  for (const at of [file.length - 1, file.length - 20, file.length - 2000]) {
    const bad = Buffer.from(file);
    bad[at] = (bad[at] ?? 0) ^ 1;
    expect(code(() => openBackup(bad, key, "0.1.0"))).toBe("WRONG_KEY");
  }
});

test("a changed header line is WRONG_KEY", () => {
  const file = sealBackup(contents, key);
  const bad = Buffer.from(
    file.toString("latin1").replace("2026-12-01T10", "2026-12-02T10"),
    "latin1",
  );
  expect(bad.length).toBe(file.length);
  expect(bad.equals(file)).toBe(false);
  expect(code(() => openBackup(bad, key, "0.1.0"))).toBe("WRONG_KEY");
});

test("a text file is NOT_A_BACKUP", () => {
  for (const text of ["", "hello\n", "AIOSBK1", "AIOSBK1\nnot json\n"])
    expect(code(() => openBackup(Buffer.from(text), key, "0.1.0"))).toBe(
      "NOT_A_BACKUP",
    );
});

test("a backup from version 9.0.0 opened by 0.1.0 is NEWER_VERSION", () => {
  const file = sealBackup({ ...contents, appVersion: "9.0.0" }, key);
  expect(code(() => openBackup(file, key, "0.1.0"))).toBe("NEWER_VERSION");
  // Checked before decrypting: the wrong key gives the same answer.
  expect(code(() => openBackup(file, randomBytes(32), "0.1.0"))).toBe(
    "NEWER_VERSION",
  );
  expect(code(() => openBackup(file, key, "10.0.0"))).toBe("opened");
  expect(code(() => openBackup(sealBackup(contents, key), key, "0.10.0"))).toBe(
    "opened",
  );
});

test("the file does not contain the pepper's base64 or its raw bytes", () => {
  const file = sealBackup(contents, key);
  expect(file.includes(pepper)).toBe(false);
  expect(file.includes(Buffer.from(pepper, "base64"))).toBe(false);
  expect(file.includes(password)).toBe(false);
});

test("showKey and readKey round-trip, and readKey accepts lower case and spaces", () => {
  const shown = showKey(key);
  expect(shown).toMatch(/^([A-Z2-7]{4} ){12}[A-Z2-7]{4}$/);
  expect(readKey(shown)).toEqual(key);
  expect(readKey(shown.toLowerCase().replaceAll(" ", "  "))).toEqual(key);
  expect(readKey(` ${shown.replaceAll(" ", "")}\n`)).toEqual(key);
});

test("readKey of a short string is null", () => {
  const shown = showKey(key).replaceAll(" ", "");
  expect(readKey(shown.slice(0, -1))).toBeNull();
  expect(readKey("")).toBeNull();
  expect(readKey(`${shown}A`)).toBeNull();
  expect(readKey(`${shown.slice(0, -1)}1`)).toBeNull();
});

test("a backup made with a model key set does not hold it", () => {
  const modelKey = "sk-ant-test-in-no-backup";
  const secrets = { ...newSecrets(), modelKey };
  const file = sealBackup({ ...contents, secrets }, key);
  // As openBackup decrypts it, so that a part it drops is seen too.
  const start = file.indexOf(0x0a, 8) + 1;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    file.subarray(start, start + 12),
  );
  decipher.setAAD(file.subarray(0, start));
  decipher.setAuthTag(file.subarray(-16));
  const plain = Buffer.concat([
    decipher.update(file.subarray(start + 12, -16)),
    decipher.final(),
  ]);
  expect(plain.includes(secrets.pepper)).toBe(true);
  expect(plain.includes(modelKey)).toBe(false);
});

const names = (id: string, n: number) =>
  Array.from({ length: n }, (_, i) =>
    backupName(new Date(Date.UTC(2026, 11, 1 + i, 3, 4, 5)), id),
  );

test("toPrune of nine names with one id returns the oldest two", () => {
  const nine = names("1a2b3c4d", 9);
  expect(nine[0]).toBe("aios-backup-1a2b3c4d-20261201-030405.aiosbackup");
  const shuffled = [...nine].reverse();
  expect(toPrune(shuffled, "1a2b3c4d", 7).sort()).toEqual(nine.slice(0, 2));
  expect(toPrune(nine.slice(0, 7), "1a2b3c4d", 7)).toEqual([]);
});

test("toPrune never returns a name with another id", () => {
  const mine = names("1a2b3c4d", 9);
  const theirs = names("99999999", 9);
  expect(toPrune([...theirs, ...mine], "1a2b3c4d", 7).sort()).toEqual(
    mine.slice(0, 2),
  );
});

test("toPrune ignores names that are not backups", () => {
  const mine = names("1a2b3c4d", 7);
  const others = [
    "notes.txt",
    "aios-backup-1a2b3c4d-20201201-030405.aiosbackup.tmp",
    "aios-backup-1a2b3c4d-2020.aiosbackup",
    "old-aios-backup-1a2b3c4d-20201201-030405.aiosbackup",
  ];
  expect(toPrune([...others, ...mine], "1a2b3c4d", 7)).toEqual([]);
});

test("keyId is 8 hex characters, the same for one key and different for two", () => {
  expect(keyId(key)).toMatch(/^[0-9a-f]{8}$/);
  expect(keyId(Buffer.from(key))).toBe(keyId(key));
  expect(keyId(randomBytes(32))).not.toBe(keyId(key));
});

test("keyId is not a prefix of the key in hex or base64", () => {
  const id = keyId(key);
  expect(key.toString("hex").startsWith(id)).toBe(false);
  expect(key.toString("base64").startsWith(id)).toBe(false);
  expect(showKey(key).replaceAll(" ", "").toLowerCase().startsWith(id)).toBe(
    false,
  );
});

test("a backup from a prerelease opens in the same release and later ones, not earlier", () => {
  const beta = sealBackup({ ...contents, appVersion: "0.2.0-beta.1" }, key);
  expect(code(() => openBackup(beta, key, "0.2.0"))).toBe("opened");
  expect(code(() => openBackup(beta, key, "9.9.9"))).toBe("opened");
  expect(code(() => openBackup(beta, key, "0.1.0"))).toBe("NEWER_VERSION");
  const build = sealBackup({ ...contents, appVersion: "0.2.0+build.5" }, key);
  expect(code(() => openBackup(build, key, "0.2.0"))).toBe("opened");
});

test("a prerelease running version compares by its release", () => {
  const newer = sealBackup({ ...contents, appVersion: "0.3.0" }, key);
  expect(code(() => openBackup(newer, key, "0.3.0-beta.2"))).toBe("opened");
  expect(code(() => openBackup(newer, key, "0.2.0-beta.1"))).toBe(
    "NEWER_VERSION",
  );
  expect(code(() => openBackup(newer, key, "dev"))).toBe("NEWER_VERSION");
});

test("sealBackup refuses a version with no major.minor.patch", () => {
  for (const appVersion of ["dev", "1.2", "v1.2.3", ""])
    expect(() => sealBackup({ ...contents, appVersion }, key)).toThrow(
      "major.minor.patch",
    );
});

const NOW = new Date(Date.UTC(2026, 11, 20, 8, 0, 0));
const hoursAgo = (h: number) =>
  new Date(NOW.getTime() - h * 3_600_000).toISOString();
const folder = { backupDir: "/backups" };

test("launchBackup with no folder writes nothing", () => {
  expect(launchBackup({}, true, [], "1a2b3c4d", NOW)).toEqual({
    write: false,
    reason: "no folder",
  });
});

test("launchBackup within 24 hours of the last backup is not due", () => {
  expect(
    launchBackup(
      { ...folder, lastBackupAt: hoursAgo(23) },
      true,
      [],
      "1a2b3c4d",
      NOW,
    ),
  ).toEqual({ write: false, reason: "not due" });
});

test("launchBackup when due and the key was seen writes one, named for now", () => {
  expect(
    launchBackup(
      { ...folder, lastBackupAt: hoursAgo(25) },
      true,
      [],
      "1a2b3c4d",
      NOW,
    ),
  ).toEqual({
    write: true,
    name: "aios-backup-1a2b3c4d-20261220-080000.aiosbackup",
    prune: [],
  });
});

test("launchBackup when due and the key was not seen writes nothing", () => {
  expect(
    launchBackup(
      { ...folder, lastBackupAt: hoursAgo(48) },
      false,
      [],
      "1a2b3c4d",
      NOW,
    ),
  ).toEqual({
    write: false,
    reason: "waiting until the backup key has been seen",
  });
});

test("launchBackup with a lastBackupAt that does not parse is due", () => {
  for (const lastBackupAt of [undefined, "", "yesterday"])
    expect(
      launchBackup({ ...folder, lastBackupAt }, true, [], "1a2b3c4d", NOW)
        .write,
    ).toBe(true);
});

test("launchBackup prunes only this key's oldest, counting the new one", () => {
  const plan = (mine: number) =>
    launchBackup(
      folder,
      true,
      [...names("99999999", 9), ...names("1a2b3c4d", mine), "notes.txt"],
      "1a2b3c4d",
      NOW,
    );
  // Nine of this key and the new one make ten: the three oldest go.
  expect(plan(9)).toMatchObject({ prune: names("1a2b3c4d", 3) });
  // Eight and the new one make nine: the two oldest go.
  expect(plan(8)).toMatchObject({ prune: names("1a2b3c4d", 2) });
});

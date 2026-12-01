import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadSettings, type Settings, saveSettings } from "./settings.js";

const fresh = () => mkdtempSync(join(tmpdir(), "aios-settings-"));

test("a missing file gives the defaults", () => {
  expect(loadSettings(fresh())).toEqual({
    connector: { enabled: false, port: 47800 },
  });
});

test("save then load round-trips", () => {
  const dir = fresh();
  const s: Settings = {
    mode: "standalone",
    connector: { enabled: true, port: 47801 },
    backupDir: "/Users/example/Backups",
    lastBackupAt: "2026-12-01T10:00:00.000Z",
  };
  saveSettings(dir, s);
  expect(loadSettings(dir)).toEqual(s);
});

test("a file with connector null gives the default connector", () => {
  const dir = fresh();
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ mode: "standalone", connector: null, backupDir: 7 }),
  );
  expect(loadSettings(dir)).toEqual({
    mode: "standalone",
    connector: { enabled: false, port: 47800 },
  });
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ mode: "elsewhere", connector: { enabled: 1, port: 0 } }),
  );
  expect(loadSettings(dir)).toEqual({
    connector: { enabled: false, port: 47800 },
  });
});

test("a settings file that cannot be read gives the defaults", () => {
  const dir = fresh();
  mkdirSync(join(dir, "settings.json"));
  expect(loadSettings(dir)).toEqual({
    connector: { enabled: false, port: 47800 },
  });
  // Moved aside, so the next save works.
  saveSettings(dir, {
    mode: "standalone",
    connector: { enabled: false, port: 47800 },
  });
  expect(loadSettings(dir).mode).toBe("standalone");
});

test("a file that is not JSON gives the defaults and is kept as settings.json.bad", () => {
  const dir = fresh();
  writeFileSync(join(dir, "settings.json"), "{ not json");
  expect(loadSettings(dir)).toEqual({
    connector: { enabled: false, port: 47800 },
  });
  expect(readFileSync(join(dir, "settings.json.bad"), "utf8")).toBe(
    "{ not json",
  );
  expect(existsSync(join(dir, "settings.json"))).toBe(false);
});

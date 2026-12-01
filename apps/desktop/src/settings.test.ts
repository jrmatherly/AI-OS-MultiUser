import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

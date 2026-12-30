import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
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

test("a settings file that cannot be read gives the defaults and is left where it is", () => {
  const dir = fresh();
  mkdirSync(join(dir, "settings.json"));
  expect(loadSettings(dir)).toEqual({
    connector: { enabled: false, port: 47800 },
  });
  expect(statSync(join(dir, "settings.json")).isDirectory()).toBe(true);
  expect(existsSync(join(dir, "settings.json.bad"))).toBe(false);
});

test("a save after a failed read keeps the unread file as settings.json.unread", () => {
  const dir = fresh();
  mkdirSync(join(dir, "settings.json"));
  const s = loadSettings(dir);
  saveSettings(dir, { ...s, mode: "connect" });
  expect(statSync(join(dir, "settings.json.unread")).isDirectory()).toBe(true);
  expect(loadSettings(dir).mode).toBe("connect");
  // Once only: the next save replaces the file as usual.
  saveSettings(dir, s);
  expect(loadSettings(dir).mode).toBeUndefined();
});

test("JSON that is not an object gives the defaults and is kept as settings.json.bad", () => {
  const dir = fresh();
  writeFileSync(join(dir, "settings.json"), "7");
  expect(loadSettings(dir)).toEqual({
    connector: { enabled: false, port: 47800 },
  });
  expect(readFileSync(join(dir, "settings.json.bad"), "utf8")).toBe("7");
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

test("notesMade is kept only when it is true", () => {
  const kept = mkdtempSync(join(tmpdir(), "aios-settings-"));
  writeFileSync(join(kept, "settings.json"), '{"notesMade":true}');
  expect(loadSettings(kept).notesMade).toBe(true);
  const dropped = mkdtempSync(join(tmpdir(), "aios-settings-"));
  writeFileSync(join(dropped, "settings.json"), '{"notesMade":"yes"}');
  expect(loadSettings(dropped).notesMade).toBeUndefined();
});

test("updateShown is kept when it is a string and dropped when it is not", () => {
  const kept = fresh();
  writeFileSync(join(kept, "settings.json"), '{"updateShown":"0.1.3"}');
  expect(loadSettings(kept).updateShown).toBe("0.1.3");
  const dropped = fresh();
  writeFileSync(join(dropped, "settings.json"), '{"updateShown":7}');
  expect(loadSettings(dropped).updateShown).toBeUndefined();
});

test("updateFailed is kept when it is a string", () => {
  const dir = fresh();
  writeFileSync(join(dir, "settings.json"), '{"updateFailed":"0.1.3"}');
  expect(loadSettings(dir).updateFailed).toBe("0.1.3");
});

const assistantIn = (assistant: unknown) => {
  const dir = fresh();
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({ assistantPreview: true, assistant }),
  );
  return loadSettings(dir);
};

test("the assistant's settings and its preview line are there after the app saves", () => {
  for (const newLimit of [20, null, undefined]) {
    const assistant = {
      enabled: true,
      model: "claude-opus-5-6" as const,
      ...(newLimit !== undefined && { newLimit }),
    };
    const s = assistantIn(assistant);
    expect(s).toMatchObject({ assistantPreview: true, assistant });
    const dir = fresh();
    saveSettings(dir, { ...s, mode: "standalone" });
    expect(loadSettings(dir)).toEqual({ ...s, mode: "standalone" });
  }
});

test("a hand-edited assistant falls back to off, and a wrong limit does not leave it on without one", () => {
  const good = { enabled: true, model: "claude-haiku-5-5" };
  for (const wrong of [
    null,
    "on",
    { ...good, enabled: "yes" },
    { ...good, model: "claude-3" },
    { enabled: true },
    { ...good, newLimit: "20" },
    { ...good, newLimit: -1 },
  ]) {
    const s = assistantIn(wrong);
    expect(s).not.toHaveProperty("assistant");
    expect(s.assistantPreview).toBe(true);
  }
  const dir = fresh();
  writeFileSync(join(dir, "settings.json"), '{"assistantPreview":"yes"}');
  expect(loadSettings(dir)).not.toHaveProperty("assistantPreview");
});

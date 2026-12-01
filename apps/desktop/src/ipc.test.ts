import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CHANNELS, mayCall, restoreRefusal } from "./ipc.js";

const SHELL = "app://shell/";
const PRODUCT = "app://aios/personal";

test("a shell channel from app://shell/ is allowed", () => {
  for (const mode of [undefined, "standalone", "connect"] as const)
    expect(mayCall("shell:state", SHELL, mode)).toBe(true);
});

test("from app://aios/ it is refused", () => {
  expect(mayCall("shell:choose-standalone", PRODUCT, "standalone")).toBe(false);
  expect(mayCall("shell:state", "app://shell.evil/", undefined)).toBe(false);
  expect(mayCall("shell:state", "https://example.com/", undefined)).toBe(false);
});

test("a product channel is refused in connect mode", () => {
  for (const channel of ["app:take-backup-key", "app:backup-key-seen"]) {
    expect(mayCall(channel, PRODUCT, "standalone")).toBe(true);
    expect(mayCall(channel, PRODUCT, "connect")).toBe(false);
    expect(mayCall(channel, PRODUCT, undefined)).toBe(false);
    expect(mayCall(channel, SHELL, "standalone")).toBe(false);
    expect(mayCall(channel, "app://aios.evil/", "standalone")).toBe(false);
    expect(mayCall(channel, "https://example.com/", "standalone")).toBe(false);
  }
});

test("the backup key leaves to the shell only on shell channels", () => {
  expect(mayCall("shell:take-backup-key", SHELL, "standalone")).toBe(true);
  expect(mayCall("shell:take-backup-key", PRODUCT, "standalone")).toBe(false);
  expect(mayCall("shell:restore", PRODUCT, "standalone")).toBe(false);
});

test("the connector's channels serve app://shell/ only", () => {
  for (const channel of ["shell:connector", "shell:set-connector"]) {
    expect(mayCall(channel, SHELL, "standalone")).toBe(true);
    expect(mayCall(channel, PRODUCT, "standalone")).toBe(false);
    expect(mayCall(channel, "app://shell.evil/", "standalone")).toBe(false);
  }
});

test("the update channels serve app://shell/ only", () => {
  for (const channel of ["shell:install-update", "shell:open-release-page"]) {
    expect(mayCall(channel, SHELL, "connect")).toBe(true);
    expect(mayCall(channel, PRODUCT, "standalone")).toBe(false);
    expect(mayCall(channel, "app://shell.evil/", "standalone")).toBe(false);
  }
});

test("Back from the settings view serves app://shell/ only", () => {
  expect(mayCall("shell:back", SHELL, undefined)).toBe(true);
  expect(mayCall("shell:back", PRODUCT, "standalone")).toBe(false);
  expect(mayCall("shell:back", "app://shell.evil/", "connect")).toBe(false);
});

test("an unknown channel is refused", () => {
  expect(mayCall("shell:unknown", SHELL, "standalone")).toBe(false);
  expect(mayCall("toString", SHELL, "standalone")).toBe(false);
});

test("the preloads use exactly the table's channels, each from its own preload", () => {
  const used = (file: string) =>
    new Set(
      [
        ...readFileSync(join(import.meta.dirname, file), "utf8").matchAll(
          /"((?:shell|app):[a-z-]+)"/g,
        ),
      ].map((m) => m[1]),
    );
  const byKind = (kind: string) =>
    new Set(
      Object.entries(CHANNELS)
        .filter(([, k]) => k === kind)
        .map(([c]) => c),
    );
  expect(used("preload-shell.cts")).toEqual(byKind("shell"));
  expect(used("preload-app.cts")).toEqual(byKind("product"));
});

test("a restore is refused while the app starts or another restore runs, over an unsettled journal, and over leftovers", () => {
  const idle = {
    starting: false,
    restoring: false,
    pending: false,
    leftovers: false,
  };
  expect(restoreRefusal(idle)).toBeNull();
  expect(restoreRefusal({ ...idle, starting: true })).toEqual({
    error: "BUSY",
  });
  expect(restoreRefusal({ ...idle, restoring: true })).toEqual({
    error: "BUSY",
  });
  expect(restoreRefusal({ ...idle, pending: true, leftovers: true })).toEqual({
    error: "UNFINISHED",
  });
  expect(restoreRefusal({ ...idle, leftovers: true })).toEqual({
    error: "DATA_EXISTS",
  });
});

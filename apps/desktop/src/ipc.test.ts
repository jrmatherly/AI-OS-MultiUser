import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { admits, CHANNELS, mayCall, restoreRefusal } from "./ipc.js";

const SHELL = "app://shell/";
const PRODUCT = "app://aios/personal";
const VAULT = "app://vault/";
const vaultChannels = Object.keys(CHANNELS).filter(
  (c) => CHANNELS[c] === "vault",
);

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

test("the assistant's channels serve app://shell/ only", () => {
  const channels = [
    "shell:assistant",
    "shell:assistant-changed",
    "shell:set-assistant",
    "shell:stop-download",
    "shell:forget-model-key",
    "shell:remove-assistant-program",
    "shell:restart",
  ];
  for (const channel of channels) {
    expect(mayCall(channel, SHELL, "standalone")).toBe(true);
    for (const url of [PRODUCT, VAULT, "app://shell.evil/"])
      expect(mayCall(channel, url, "standalone"), channel).toBe(false);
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
          /"((?:shell|app|vault):[a-z-]+)"/g,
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
  expect(used("preload-vault.cts")).toEqual(byKind("vault"));
});

test("a vault channel is refused from app://aios and from app://shell, in both modes", () => {
  expect(vaultChannels).toHaveLength(21);
  for (const channel of vaultChannels)
    for (const mode of [undefined, "standalone", "connect"] as const) {
      expect(mayCall(channel, VAULT, mode)).toBe(true);
      for (const url of [
        PRODUCT,
        "app://aios/",
        SHELL,
        "app://vault.evil/",
        "https://example.com/",
      ])
        expect(mayCall(channel, url, mode), `${channel} ${url}`).toBe(false);
    }
});

test("a shell or product channel is refused from app://vault", () => {
  for (const [channel, kind] of Object.entries(CHANNELS))
    if (kind !== "vault")
      for (const mode of [undefined, "standalone", "connect"] as const)
        expect(mayCall(channel, VAULT, mode), channel).toBe(false);
});

test("a vault channel is refused from a frame inside the vault window and from another window at an app://vault address", () => {
  const contents = () => {
    const mainFrame = { url: VAULT };
    return { mainFrame };
  };
  const vault = contents();
  const other = contents();
  const child = { url: `${VAULT}inner` };
  for (const channel of vaultChannels) {
    expect(
      admits(
        channel,
        { sender: vault, senderFrame: vault.mainFrame },
        "connect",
        vault,
      ),
    ).toBe(true);
    expect(
      admits(channel, { sender: vault, senderFrame: child }, "connect", vault),
    ).toBe(false);
    expect(
      admits(
        channel,
        { sender: other, senderFrame: other.mainFrame },
        "standalone",
        vault,
      ),
    ).toBe(false);
    expect(
      admits(
        channel,
        { sender: vault, senderFrame: vault.mainFrame },
        "standalone",
        undefined,
      ),
    ).toBe(false);
  }
  // The identity check adds nothing for the other kinds.
  const shell = { mainFrame: { url: SHELL } };
  expect(
    admits(
      "shell:state",
      { sender: shell, senderFrame: shell.mainFrame },
      "connect",
      vault,
    ),
  ).toBe(true);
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

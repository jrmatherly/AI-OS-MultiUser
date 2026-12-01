import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { UpdateState } from "./ipc.js";
import { DAY_MS, startUpdates, type Updater, updatePlan } from "./update.js";

afterEach(() => {
  vi.useRealTimers();
});

/** electron-updater's autoUpdater, as far as the app uses it. */
function fakeUpdater() {
  const events = new EventEmitter();
  const u = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checkForUpdates: vi.fn(
      async (): Promise<{ downloadPromise?: Promise<unknown> } | null> => null,
    ),
    downloadUpdate: vi.fn(async () => []),
    quitAndInstall: vi.fn(),
    on: (event: string, fn: (arg: never) => void) =>
      events.on(event, fn as (arg: unknown) => void),
    emit: (event: string, arg: unknown) => events.emit(event, arg),
  };
  return u;
}

function start(plan: ReturnType<typeof updatePlan>) {
  const u = fakeUpdater();
  const make = vi.fn((): Updater => u);
  const states: UpdateState[] = [];
  const installFailed = vi.fn();
  const updates = startUpdates(plan, make, {
    onChange: (s) => states.push(s),
    log: () => {},
    installFailed,
  });
  return { u, make, states, updates, installFailed };
}

test("updatePlan is auto on a signed packaged Mac, notice on packaged Windows, and off otherwise", () => {
  expect(updatePlan("darwin", true, true)).toBe("auto");
  expect(updatePlan("win32", true, false)).toBe("notice");
  expect(updatePlan("win32", true, true)).toBe("notice");
  expect(updatePlan("darwin", false, true)).toBe("off");
  expect(updatePlan("win32", false, false)).toBe("off");
  expect(updatePlan("linux", true, true)).toBe("off");
});

test("an unsigned packaged Mac only says an update exists", () => {
  expect(updatePlan("darwin", true, false)).toBe("notice");
});

test("an unpackaged app never constructs the updater", () => {
  const { u, make, updates } = start(updatePlan("darwin", false, true));
  expect(updates).toBeUndefined();
  expect(make).not.toHaveBeenCalled();
  expect(u.checkForUpdates).not.toHaveBeenCalled();
});

test("a download is not installed without the person", async () => {
  const { u, states, updates } = start("auto");
  expect(u.autoDownload).toBe(true);
  expect(u.autoInstallOnAppQuit).toBe(false);
  u.emit("update-downloaded", { version: "0.2.0" });
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  expect(updates?.state()).toEqual({ kind: "ready", version: "0.2.0" });
  expect(states).toEqual([{ kind: "ready", version: "0.2.0" }]);
});

test("installing stops the server first, then restarts into the update", async () => {
  const { u, updates } = start("auto");
  const order: string[] = [];
  u.quitAndInstall.mockImplementation(() => order.push("install"));
  const stopServer = async () => {
    order.push("stop");
  };
  // Nothing is ready yet: nothing stops and nothing installs.
  expect(await updates?.install(stopServer)).toBe(false);
  expect(order).toEqual([]);
  u.emit("update-downloaded", { version: "0.2.0" });
  expect(await updates?.install(stopServer)).toBe(true);
  expect(order).toEqual(["stop", "install"]);
});

test("an install that fails after the server stopped brings the app back", async () => {
  const { u, updates, installFailed } = start("auto");
  // An error before any install, from a check, is only logged.
  u.emit("error", new Error("check"));
  expect(installFailed).not.toHaveBeenCalled();
  u.emit("update-downloaded", { version: "0.2.0" });
  await updates?.install(async () => {});
  u.emit("error", new Error("Squirrel.Mac refused the update"));
  expect(installFailed).toHaveBeenCalledTimes(1);
});

test("an install that throws brings the app back", async () => {
  const { u, updates, installFailed } = start("auto");
  u.quitAndInstall.mockImplementation(() => {
    throw new Error("no update");
  });
  u.emit("update-downloaded", { version: "0.2.0" });
  await updates?.install(async () => {});
  expect(installFailed).toHaveBeenCalledTimes(1);
});

test("a failed download is caught", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const u = fakeUpdater();
    u.checkForUpdates.mockResolvedValueOnce({
      downloadPromise: Promise.reject(new Error("download failed")),
    });
    startUpdates("auto", () => u, {
      onChange: () => {},
      log: () => {},
      installFailed: () => {},
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("on notice nothing is downloaded", async () => {
  const { u, updates } = start("notice");
  expect(u.autoDownload).toBe(false);
  expect(u.autoInstallOnAppQuit).toBe(false);
  u.emit("update-available", { version: "0.2.0" });
  expect(u.downloadUpdate).not.toHaveBeenCalled();
  expect(updates?.state()).toEqual({
    kind: "available",
    version: "0.2.0",
    url: "https://github.com/jrmatherly/AI-OS-MultiUser/releases/tag/v0.2.0",
  });
  // A notice is never installed from the app.
  expect(await updates?.install(async () => {})).toBe(false);
  expect(u.quitAndInstall).not.toHaveBeenCalled();
});

test("the updater checks at launch and every 24 hours", () => {
  vi.useFakeTimers();
  const { u } = start("auto");
  expect(u.checkForUpdates).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(DAY_MS - 1);
  expect(u.checkForUpdates).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(u.checkForUpdates).toHaveBeenCalledTimes(2);
});

test("a failed check is logged and changes nothing", async () => {
  const u = fakeUpdater();
  const lines: string[] = [];
  u.checkForUpdates.mockRejectedValueOnce(new Error("net::ERR_FAILED"));
  const updates = startUpdates("notice", () => u, {
    onChange: () => {},
    log: (l) => lines.push(l),
    installFailed: () => {},
  });
  u.emit("error", new TypeError("x"));
  await vi.waitFor(() => expect(lines).toContain("update failed: TypeError"));
  expect(updates?.state()).toBeUndefined();
});

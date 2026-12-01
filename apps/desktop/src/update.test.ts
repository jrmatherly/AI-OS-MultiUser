import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { mayOpenExternally } from "./harden.js";
import type { UpdateState } from "./ipc.js";
import {
  DAY_MS,
  NOTES_MAX,
  notesBlocks,
  notesText,
  opensByItself,
  releaseUrl,
  startUpdates,
  testUpdater,
  titleWith,
  type Updater,
  updatePlan,
} from "./update.js";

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
  const found: boolean[] = [];
  const lines: string[] = [];
  const installFailed = vi.fn();
  const updates = startUpdates(plan, make, {
    onChange: (s, atLaunch) => {
      states.push(s);
      found.push(atLaunch);
    },
    log: (l) => lines.push(l),
    installFailed,
  });
  return { u, make, states, found, lines, updates, installFailed };
}

test("updatePlan is auto on a signed packaged Mac, notice on packaged Windows, and off otherwise", () => {
  expect(updatePlan("darwin", true, "signed")).toBe("auto");
  expect(updatePlan("win32", true, "unsigned")).toBe("notice");
  expect(updatePlan("win32", true, "signed")).toBe("notice");
  expect(updatePlan("darwin", false, "signed")).toBe("off");
  expect(updatePlan("win32", false, "unsigned")).toBe("off");
  expect(updatePlan("linux", true, "signed")).toBe("off");
});

test("an unsigned packaged Mac only says an update exists", () => {
  expect(updatePlan("darwin", true, "unsigned")).toBe("notice");
  // A signature that could not be checked never downloads.
  expect(updatePlan("darwin", true, "unknown")).toBe("notice");
});

test("an unpackaged app never constructs the updater", () => {
  const { u, make, updates } = start(updatePlan("darwin", false, "signed"));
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
  expect(updates?.state()).toEqual({
    kind: "ready",
    version: "0.2.0",
    notes: "",
  });
  expect(states).toEqual([{ kind: "ready", version: "0.2.0", notes: "" }]);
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

test("a stop that throws brings the app back and ends the install", async () => {
  const { u, updates, installFailed } = start("auto");
  u.emit("update-downloaded", { version: "0.2.0" });
  const result = await updates?.install(async () => {
    throw new Error("the server did not stop");
  });
  expect(result).toBe(false);
  expect(u.quitAndInstall).not.toHaveBeenCalled();
  expect(installFailed).toHaveBeenCalledTimes(1);
  // The install is over: a later check's error does not restart the app again.
  u.emit("error", new Error("check"));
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
    url: "https://github.com/jrmatherly/AI-OS-MultiUser/releases/tag/desktop-v0.2.0",
    notes: "",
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

test("the release page is the one this repository's tags name", () => {
  expect(releaseUrl("0.2.0")).toBe(
    "https://github.com/jrmatherly/AI-OS-MultiUser/releases/tag/desktop-v0.2.0",
  );
  expect(mayOpenExternally(releaseUrl("0.2.0"), {})).toBe(true);
});

test("notesText keeps a string as characters, trims it and cuts it at the limit", () => {
  expect(notesText("  - Fixed <b>x</b>\n")).toBe("- Fixed <b>x</b>");
  expect(notesText("a".repeat(NOTES_MAX + 5))).toHaveLength(NOTES_MAX);
  expect(notesText(null)).toBe("");
  expect(notesText([{ version: "1.0.0", note: "x" }])).toBe("");
});

test("notes become headings, list items and text, with bold parts and nothing else", () => {
  expect(
    notesBlocks(
      "## What is new\n\n- **Apply** shows it\nPlain <b>x</b> [l](http://e)",
    ),
  ).toEqual([
    { kind: "heading", parts: [{ text: "What is new", bold: false }] },
    {
      kind: "item",
      parts: [
        { text: "Apply", bold: true },
        { text: " shows it", bold: false },
      ],
    },
    {
      kind: "text",
      parts: [{ text: "Plain <b>x</b> [l](http://e)", bold: false }],
    },
  ]);
  expect(notesBlocks("")).toEqual([]);
  // An unclosed pair stays as characters.
  expect(notesBlocks("a **b")).toEqual([
    { kind: "text", parts: [{ text: "a **b", bold: false }] },
  ]);
});

test("the window opens by itself only for a version found at launch and not yet shown", () => {
  expect(opensByItself(true, "0.1.3", undefined)).toBe(true);
  expect(opensByItself(true, "0.1.3", "0.1.2")).toBe(true);
  expect(opensByItself(true, "0.1.3", "0.1.3")).toBe(false);
  expect(opensByItself(false, "0.1.3", undefined)).toBe(false);
});

test("the window opens again for a version whose install did not work, at launch only", () => {
  expect(opensByItself(true, "0.1.3", "0.1.3", "0.1.3")).toBe(true);
  expect(opensByItself(true, "0.1.3", "0.1.3", "0.1.2")).toBe(false);
  expect(opensByItself(false, "0.1.3", "0.1.3", "0.1.3")).toBe(false);
});

test("on the auto plan an update is known as downloading before it is ready, with its notes", () => {
  const { u, states } = start("auto");
  u.emit("update-available", { version: "0.1.3", releaseNotes: "- One" });
  expect(states).toEqual([
    { kind: "downloading", version: "0.1.3", notes: "- One" },
  ]);
  u.emit("update-downloaded", { version: "0.1.3", releaseNotes: "- One" });
  expect(states.at(-1)).toEqual({
    kind: "ready",
    version: "0.1.3",
    notes: "- One",
  });
});

test("the notice plan carries the notes too", () => {
  const { u, states } = start("notice");
  u.emit("update-available", { version: "0.1.3", releaseNotes: "- One" });
  expect(states[0]).toMatchObject({ kind: "available", notes: "- One" });
});

test("a version found by the launch check says so, and one found by a later check does not", async () => {
  vi.useFakeTimers();
  const { u, found } = start("notice");
  u.emit("update-available", { version: "0.1.3" });
  await vi.advanceTimersByTimeAsync(0);
  u.emit("update-available", { version: "0.1.4" });
  expect(found).toEqual([true, false]);
});

test("ready keeps the launch mark its version got while downloading", async () => {
  vi.useFakeTimers();
  const { u, found } = start("auto");
  u.emit("update-available", { version: "0.1.3" });
  await vi.advanceTimersByTimeAsync(0);
  u.emit("update-downloaded", { version: "0.1.3" });
  expect(found).toEqual([true, true]);
});

test("a check that finds nothing, an update found and a download started each write a line", () => {
  const { u, lines } = start("auto");
  u.emit("update-not-available", { version: "0.1.2" });
  u.emit("update-available", { version: "0.1.3" });
  expect(lines).toEqual([
    "update check: nothing newer",
    "update found: 0.1.3",
    "update download started: 0.1.3",
  ]);
});

test("a later check that finds the version already downloaded leaves it ready", () => {
  const { u, states, lines } = start("auto");
  u.emit("update-available", { version: "0.1.3" });
  u.emit("update-downloaded", { version: "0.1.3" });
  const before = [states.length, lines.length];
  u.emit("update-available", { version: "0.1.3" });
  expect(states.at(-1)?.kind).toBe("ready");
  expect([states.length, lines.length]).toEqual(before);
});

test("a download that fails leaves the update known and not installable", async () => {
  const { u, states, updates } = start("auto");
  u.emit("update-available", { version: "0.1.3" });
  u.emit("error", Object.assign(new Error("x"), { code: "ERR_UPDATER_X" }));
  expect(states.at(-1)?.kind).toBe("downloading");
  expect(await updates?.install(async () => {})).toBe(false);
});

test("titleWith marks a title only while an update is known", () => {
  expect(titleWith("Personal · AIOS", true)).toBe(
    "Personal · AIOS — update available",
  );
  expect(titleWith("Personal · AIOS", false)).toBe("Personal · AIOS");
  expect(titleWith("", true)).toBe("AIOS — update available");
});

test("the test updater exists only unpackaged and plays one found version", async () => {
  const env = {
    AIOS_TEST_UPDATE: JSON.stringify({
      plan: "auto",
      version: "9.9.9",
      notes: "- N",
    }),
  };
  expect(testUpdater(true, env)).toBeUndefined();
  expect(testUpdater(false, {})).toBeUndefined();
  const t = testUpdater(false, env);
  const seen: string[] = [];
  const u = t?.make();
  u?.on("update-available", (i) => seen.push(`available ${i.version}`));
  u?.on("update-downloaded", (i) => seen.push(`downloaded ${i.version}`));
  await u?.checkForUpdates();
  expect(t?.plan).toBe("auto");
  expect(seen).toEqual(["available 9.9.9", "downloaded 9.9.9"]);
  // A later check says nothing by itself: a test says what it finds.
  await u?.checkForUpdates();
  (process as unknown as EventEmitter).emit(
    "aios-test-update",
    "update-available",
    "9.9.10",
  );
  expect(seen).toEqual([
    "available 9.9.9",
    "downloaded 9.9.9",
    "available 9.9.10",
  ]);
});

test("the test updater can hold the download back, or find nothing", async () => {
  const play = async (found: object) => {
    const seen: string[] = [];
    const u = testUpdater(false, {
      AIOS_TEST_UPDATE: JSON.stringify(found),
    })?.make();
    for (const e of [
      "update-available",
      "update-downloaded",
      "update-not-available",
    ] as const)
      u?.on(e, () => seen.push(e));
    await u?.checkForUpdates();
    return seen;
  };
  expect(await play({ plan: "auto", version: "9.9.9", ready: false })).toEqual([
    "update-available",
  ]);
  expect(await play({ plan: "notice", version: "9.9.9" })).toEqual([
    "update-available",
  ]);
  expect(await play({ plan: "auto" })).toEqual(["update-not-available"]);
});

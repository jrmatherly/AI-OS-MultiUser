# Desktop Update Notice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the desktop app finds a newer version at launch it shows a window with that version's release notes, once per version, and afterwards keeps a quiet "update available" indicator that reopens the window.

**Architecture:** The update window is one more view of the existing shell window (`app://shell`), beside Settings. `update.ts` keeps every decision as a pure function or inside `startUpdates` (what the state is, whether the window opens by itself, what the notes text is), and `main.ts` only wires them to the menu, the Dock, the window titles and `settings.json`. Release notes are written once, in `apps/desktop/CHANGELOG.md`; the release workflow cuts out the version's section, electron-builder puts it into `latest*.yml`, and electron-updater hands it to the app as plain text.

**Tech Stack:** Electron 45.5.0, electron-updater 6.8.11, electron-builder 26.18.0, Vitest, Playwright's Electron driver. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-01-desktop-update-notice.md`. Read its three decisions and its confirmed list in full before Task 1.

## Global Constraints

- The indicator lives in the AIOS menu (File menu on Windows), a badge on the Dock icon and the window's title. Nothing is drawn inside the notes window (`app://aios`): in connect mode its pages come from the organization's server.
- The window opens by itself once per version, on the first launch that finds that version. An update found by the 24-hour check opens no window.
- Release notes are untrusted text. Every character of them reaches the page through `textContent`. No `innerHTML`, no Markdown library, no link or image made from them. The only structure drawn is what `notesBlocks` (Task 1) recognises: headings, list items and bold.
- The app never restarts or installs on its own. `autoInstallOnAppQuit` stays false.
- The update section in Settings… stays, with the sentences it has today for "ready" and "available". It gains one for the new "downloading" state (Task 1 step 4).
- A packaged build never reads a test variable: `app.isPackaged` is checked first, as `testVault` does.
- Log lines carry a version and an error code or name, never a URL, a path or the notes.
- Never run `package:signed` on a developer's Mac. Suites run one at a time. Test runs keep `AIOS_TEST_BACKGROUND` as `e2e/app.ts` sets it.
- `.claude/rules/server.md`: a new behaviour gets a test that fails when the behaviour is removed, and a sentence in `deploy/DESKTOP.md` says how it is known (unit test, browser test, read here, not run).
- Commits are signed through 1Password. If signing fails, stop and ask the owner to unlock; never turn signing off. Chain a check to its commit with `&&`.

## Review Focus

1. **Notes that are hostile or huge** (markup, a script tag, a megabyte of text, control characters): the window shows them as characters, cut at 20,000, and stays usable. Tests in Tasks 1 and 3.
2. **An update found while the shell window shows something that matters** (first run, the backup key, sign-in, a blocked page): the notice must not replace that page and must not be lost. It waits until the notes window is open. Test in Task 3.
3. **A second newer version after one was dismissed** (0.1.3 closed, 0.1.4 found at a later launch): the window opens again by itself. Tests in Tasks 1 and 3.
4. **`settings.json` hand-edited or unwritable**: `updateShown` of the wrong type is ignored and the app starts; a failed save means the window may open again at the next launch, and nothing else. Test in Task 2.
5. **A download that fails after the notice was shown** (auto plan): the state stays "downloading", the install button stays disabled, `install()` answers false, and the log has the failure. Test in Task 1.

## Not in this plan

- **An update signed by another developer.** Task 6 offers an update that nobody signed. A second Developer ID does not exist on this Mac, and a self-signed one would need a throwaway keychain in the search list. That half of the tamper check stays "not run".
- **Links, tables, code and images** in the notes. Headings, list items and bold are drawn, as Sparkle draws them in the owner's Grant Matcher app (`~/dev/Research-Grant-Finder-Agent`, `docs/superpowers/specs/2026-11-24-first-use-polish/0.3.3-updates.md`, read on 2026-12-01). Anything else shows as its characters.
- **"Skip This Version"**, which Sparkle's window has. The owner's decision is once per version with an indicator, which needs no skip.
- **The notice on a published release.** That needs an installed build that has the notice and a later release: 0.1.2 carries it, and the release after shows it. Task 6's rehearsal stands in for it before anything ships, and Task 7 records the published run as "not run".
- **Windows in the rehearsal.** It runs on this Mac only.
- **A feed with no notes.** When `latest*.yml` carries none, electron-updater hands over the release page's body as HTML (read here: `computeReleaseNotes` in `GitHubProvider.js`), and the window would show its tags as characters. Task 5 makes the workflow refuse such a release, so this plan does nothing more about it.

## Checked before the plan was reviewed (2026-12-01)

- **The release-page link is wrong today.** `update.ts:77` builds `…/releases/tag/v<version>`, and this repository's tags are `desktop-v<version>`: `gh api repos/jrmatherly/AI-OS-MultiUser/releases/tags/v0.1.1` answers 404 and `…/tags/desktop-v0.1.1` answers the release. "Open the release page" has opened a 404 since 0.1.0 on every build that only gives notice. Task 1 fixes it.
- **The Dock badge and the title mark work in a background test run.** Measured with Electron 45.5.0 and a script in the scratchpad: with `app.dock.hide()`, `setBadge("1")` then `getBadge()` gives `"1"`; a `page-title-updated` handler that prevents the event and calls `setTitle` keeps the mark through a later `document.title` change on an unshown window.
- **Where the notes travel.** electron-builder reads `release-notes.md` from the build resources folder when `releaseInfo.releaseNotesFile` is not set (read here: `getResource` in `platformPackager.js`, called from `updateInfoBuilder.js:17`). Not run: Task 5 step 6 runs it.
- **How a browser test passes a variable to the app:** `electron.launch({ args, env: { ...process.env, NAME: value } })`, as `e2e/backup.spec.ts:303` does. `launch()` in `e2e/app.ts` takes no environment.

## File Structure

| File | Responsibility |
|---|---|
| `apps/desktop/src/ipc.ts` | `UpdateState` (three kinds, each with notes), the `update` shell view |
| `apps/desktop/src/update.ts` | State, log lines, `notesText`, `opensByItself`, `titleWith`, the test updater |
| `apps/desktop/src/settings.ts` | `updateShown` |
| `apps/desktop/src/harden.ts` | `menuTemplate` takes the optional update item |
| `apps/desktop/src/shell/shell.ts`, `shell.css` | The update view |
| `apps/desktop/src/shell/update-dot.svg`, `update-dot.png` | The Windows taskbar overlay |
| `apps/desktop/src/main.ts` | Wiring only |
| `apps/desktop/e2e/update.spec.ts` | The window, once per version, the indicator |
| `apps/desktop/CHANGELOG.md` | The notes, by version |
| `apps/desktop/scripts/release-notes.mjs` | Cuts one version's notes out of the changelog |
| `.github/workflows/desktop-release.yml` | Refuses a tag with no notes, puts them in the feed and the release |

---

### Task 1: The update state carries notes, and the silent states are logged

**Files:**
- Modify: `apps/desktop/src/ipc.ts` (`UpdateState`), `apps/desktop/src/update.ts`, `apps/desktop/src/shell/shell.ts:232-250` (`updateParts`, so the build still typechecks)
- Test: `apps/desktop/src/update.test.ts`

**Interfaces:**
- Produces, in `ipc.ts`:
  ```ts
  export type UpdateState =
    | { kind: "downloading"; version: string; notes: string }
    | { kind: "ready"; version: string; notes: string }
    | { kind: "available"; version: string; url: string; notes: string };
  ```
- Produces, in `update.ts`:
  ```ts
  export const NOTES_MAX = 20_000;
  /** A string, trimmed and cut at NOTES_MAX. Anything else (null, electron-updater's list form) is "". */
  export function notesText(raw: unknown): string;
  /** True for a version first seen by the check made at launch, and not the one already shown. */
  export function opensByItself(foundAtLaunch: boolean, version: string, shown: string | undefined): boolean;
  /** The release page of a version: this repository's tags are desktop-v<version>. */
  export function releaseUrl(version: string): string;
  ```
- Produces, in `ipc.ts` (the shell page imports types only, so the parsing runs in the main process):
  ```ts
  export type NoteBlock = {
    kind: "heading" | "item" | "text";
    parts: { text: string; bold: boolean }[];
  };
  ```
  and in `update.ts`:
  ```ts
  /** One block per non-empty line: "## " or "### " starts a heading, "- " or "* " an item, anything else text. "**x**" inside a line is a bold part. Nothing else is recognised. */
  export function notesBlocks(notes: string): NoteBlock[];
  ```
- Changes `startUpdates`' `opts.onChange` to `onChange(state: UpdateState, foundAtLaunch: boolean): void`. `foundAtLaunch` is fixed when a version is first seen: true when the event arrived before the first `checkForUpdates()` promise settled, and it keeps that value for later states of the same version (downloading then ready).
- `Updater.on` gains `"update-not-available"`, and its info type becomes `{ version: string; releaseNotes?: unknown }`.
- electron-updater emits `update-available` on every check that finds a newer version, the 24-hour ones too, and before `checkForUpdates()` resolves (read here: `AppUpdater.js:400-430`). So on the auto plan an `update-available` for the version that is already `ready` changes nothing and logs nothing: without that, "Restart and install" would go dead once a day until the download finished again.

- [ ] **Step 1: Write the failing tests** in `update.test.ts`, using the file's `start()` helper (give it a `lines: string[]` that `log` pushes to, and record `onChange`'s second argument):

```ts
test("notesText keeps a string as characters, trims it and cuts it at the limit", () => {
  expect(notesText("  - Fixed <b>x</b>\n")).toBe("- Fixed <b>x</b>");
  expect(notesText("a".repeat(NOTES_MAX + 5))).toHaveLength(NOTES_MAX);
  expect(notesText(null)).toBe("");
  expect(notesText([{ version: "1.0.0", note: "x" }])).toBe("");
});

test("the release page is the one this repository's tags name", () => {
  expect(releaseUrl("0.2.0")).toBe(
    "https://github.com/jrmatherly/AI-OS-MultiUser/releases/tag/desktop-v0.2.0",
  );
  expect(mayOpenExternally(releaseUrl("0.2.0"), {})).toBe(true);
});

test("notes become headings, list items and text, with bold parts and nothing else", () => {
  expect(notesBlocks("## What is new\n\n- **Apply** shows it\nPlain <b>x</b> [l](http://e)")).toEqual([
    { kind: "heading", parts: [{ text: "What is new", bold: false }] },
    { kind: "item", parts: [{ text: "Apply", bold: true }, { text: " shows it", bold: false }] },
    { kind: "text", parts: [{ text: "Plain <b>x</b> [l](http://e)", bold: false }] },
  ]);
  expect(notesBlocks("")).toEqual([]);
  // An unclosed pair stays as characters.
  expect(notesBlocks("a **b")).toEqual([{ kind: "text", parts: [{ text: "a **b", bold: false }] }]);
});

test("the window opens by itself only for a version found at launch and not yet shown", () => {
  expect(opensByItself(true, "0.1.3", undefined)).toBe(true);
  expect(opensByItself(true, "0.1.3", "0.1.2")).toBe(true);
  expect(opensByItself(true, "0.1.3", "0.1.3")).toBe(false);
  expect(opensByItself(false, "0.1.3", undefined)).toBe(false);
});

test("on the auto plan an update is known as downloading before it is ready, with its notes", async () => {
  const { u, states } = start("auto");
  u.emit("update-available", { version: "0.1.3", releaseNotes: "- One" });
  expect(states).toEqual([{ kind: "downloading", version: "0.1.3", notes: "- One" }]);
  u.emit("update-downloaded", { version: "0.1.3", releaseNotes: "- One" });
  expect(states.at(-1)).toEqual({ kind: "ready", version: "0.1.3", notes: "- One" });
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
```

- [ ] **Step 2: Run** `pnpm --filter @aios/desktop test -- update` — Expected: FAIL (`notesText` is not exported).

- [ ] **Step 3: Implement** in `ipc.ts` and `update.ts`. The `available` state's `url` is `releaseUrl(info.version)`; change the existing expectation at `update.test.ts:153` to the `desktop-v` form. The existing line `update ${s.kind}: ${s.version}` stays for `ready` and `available` (DESKTOP.md quotes "update ready: 0.1.1"); `downloading` logs the two new lines instead, and the notice plan logs `update found:` before its `update available:` line. `update download started` is written only on the auto plan.

- [ ] **Step 4: Make `updateParts` in `shell.ts` handle the third kind**: for `downloading`, the paragraph `Version {version} is downloading.` and the "Restart and install" button with `disabled = true`. `ready` and `available` keep their sentences.

- [ ] **Step 5: Run** `pnpm --filter @aios/desktop test && pnpm --filter @aios/desktop typecheck` — Expected: PASS, with every earlier test in `update.test.ts` still passing (update their expected states with `notes: ""`).

- [ ] **Step 6: Commit** — `git commit -m "Carry release notes in the update state and log the silent checks"`

---

### Task 2: The pieces of the indicator, and the version last shown

**Files:**
- Modify: `apps/desktop/src/settings.ts`, `apps/desktop/src/harden.ts` (`menuTemplate`), `apps/desktop/src/update.ts`
- Test: `apps/desktop/src/settings.test.ts`, `apps/desktop/src/harden.test.ts`, `apps/desktop/src/update.test.ts`

**Interfaces:**
- Produces: `Settings.updateShown?: string` (the version whose window was last shown).
- Produces: `menuTemplate(platform, packaged, settingsItem, updateItem?: MenuItemConstructorOptions)`. When given, `updateItem` sits directly above `settingsItem` in the same submenu on both platforms.
- Produces, in `update.ts`:
  ```ts
  export const UPDATE_MENU_LABEL = "Update Available…";
  /** The window's title with the indicator: "Personal · AIOS — update available". Unchanged when `on` is false. */
  export function titleWith(title: string, on: boolean): string;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
// settings.test.ts
test("updateShown is kept when it is a string and dropped when it is not", () => {
  // write {"updateShown":"0.1.3"} then {"updateShown":7} with the file's helper
  expect(loadSettings(dir).updateShown).toBe("0.1.3");
  expect(loadSettings(dir2).updateShown).toBeUndefined();
});

// harden.test.ts
test("the update item sits above Settings… on both platforms, and is absent when not given", () => {
  const item = { label: "Update Available…" };
  const labels = (p: NodeJS.Platform, withItem: boolean) =>
    (menuTemplate(p, true, { label: "Settings…" }, withItem ? item : undefined)[0]
      ?.submenu as { label?: string }[]).map((i) => i.label).filter(Boolean);
  expect(labels("darwin", true)).toEqual(["Update Available…", "Settings…"]);
  expect(labels("win32", true)).toEqual(["Update Available…", "Settings…"]);
  expect(labels("darwin", false)).toEqual(["Settings…"]);
});

// update.test.ts
test("titleWith marks a title only while an update is known", () => {
  expect(titleWith("Personal · AIOS", true)).toBe("Personal · AIOS — update available");
  expect(titleWith("Personal · AIOS", false)).toBe("Personal · AIOS");
  expect(titleWith("", true)).toBe("AIOS — update available");
});
```

- [ ] **Step 2: Run** `pnpm --filter @aios/desktop test` — Expected: FAIL on the three new tests.
- [ ] **Step 3: Implement** the three. `updateShown` uses the file's existing `text("updateShown")`.
- [ ] **Step 4: Run** `pnpm --filter @aios/desktop test && pnpm --filter @aios/desktop typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "Add the update menu item, the title mark and the version last shown"`

---

### Task 3: The update window, opened once per version

**Files:**
- Modify: `apps/desktop/src/ipc.ts` (`ShellState`), `apps/desktop/src/update.ts` (`testUpdater`), `apps/desktop/src/shell/shell.ts`, `apps/desktop/src/shell/shell.css`, `apps/desktop/src/main.ts`
- Create: `apps/desktop/e2e/update.spec.ts`
- Test: `apps/desktop/src/update.test.ts`, `apps/desktop/e2e/update.spec.ts`

**Interfaces:**
- Consumes: `UpdateState`, `opensByItself`, `Settings.updateShown` (Tasks 1 and 2).
- Produces, in `ipc.ts`: `ShellState` gains `{ view: "update"; update: UpdateState; blocks: NoteBlock[] }`, where `main.ts` sets `blocks` to `notesBlocks(update.notes)`.
- Produces, in `update.ts`:
  ```ts
  /** For the browser tests. AIOS_TEST_UPDATE holds JSON {"plan":"auto"|"notice","version":string,"notes":string,"late"?:true}. A packaged build never reads it. */
  export function testUpdater(packaged: boolean, env: NodeJS.ProcessEnv):
    { plan: UpdatePlan; make: () => Updater } | undefined;
  ```
  Its updater emits `update-available` during every `checkForUpdates()`, as the real one does, and `update-downloaded` once, right after the first, on `auto`. With `late: true` the first check emits `update-not-available` instead.
- Changes `startUpdates`: `opts` gains `everyMs?: number` (default `DAY_MS`), the time between checks. `main.ts` passes it only when the test updater is in use and `AIOS_TEST_UPDATE_EVERY_MS` is a positive whole number; otherwise it passes nothing. `Number(undefined)` is `NaN`, which `setInterval` runs every millisecond.
- Produces, in `main.ts`: `openUpdate()`, which reads `updates.state()` at that moment, displays `{ view: "update", update, blocks }`, saves `updateShown` and logs `update window: opened <version>`. It never shows a state captured earlier: a window that waited may meet an update that became ready meanwhile. `shell:back` also leaves the `update` view the way it leaves `settings`.

**A fault in today's code that this task fixes first.** `displayed` keeps saying `settings` after the shell window is closed (`shell:back` and the window's `closed` handler never reset it, `main.ts:285-287` and `936-941`), and `onChange` redraws whenever `displayed.view === "settings"` (`main.ts:1078`), which opens a new window through `display()`. So a closed Settings window comes back by itself when the update state changes. With the update view the same fault would reopen a dismissed notice at every later check. The fix is one line: the shell window's `closed` handler sets `displayed = status`.

**Behaviour `main.ts` wires (decide nothing else there):**
- `onChange(state, foundAtLaunch)`: if the shell window is open and shows `settings` or `update`, redraw it with the new state. If `opensByItself(foundAtLaunch, state.version, settings.updateShown)`, the window is wanted; if not, log once per version why: `update window: not opened for <version>: already shown` or `…: found by a later check`.
- A wanted window is shown at once when the notes window (`productWin`) is open. Otherwise it waits, and `showProduct()` shows it after `"window loaded"`. It never replaces `choose`, `starting`, `blocked`, `backup-key`, `connect-address` or `signed-out`.
- `showProduct()` closes the shell window today (`shellWin?.close()`); it must not close one that shows `update`.
- `updateShown` is saved when the window is displayed, not when the update is found. A failed save is logged by error code and changes nothing else.
- `--check-only` and plan `off` never open it.

**The view (exact copy):**
- `h1`: `Update available`
- Paragraph, by kind: `Version {version} is ready. Restart to install.` / `Version {version} is downloading.` / `Version {version} is available.` (reuse `updateParts`).
- `h2`: `What's new`, then `<div class="notes" role="region" tabindex="0" aria-label="Release notes">` built from `blocks` with `el()`: a `heading` is an `h3`, a run of neighbouring `item`s is one `ul` of `li`, a `text` is a `p`; a bold part is a `strong`, and every part's text is set through `textContent`. No blocks: the paragraph `No release notes came with this version.` and no region.
- Buttons: the kind's button from `updateParts`, then `Not now` (secondary), which calls `window.aiosShell.back()`.
- CSS: `.notes { overflow-wrap: anywhere; max-height: 14rem; overflow: auto; }` with the page's existing font and colours. The window keeps its size (560 by 440): the region scrolls.

- [ ] **Step 1: Write the failing unit test** for `testUpdater`:

```ts
test("the test updater exists only unpackaged and plays one found version", async () => {
  const env = { AIOS_TEST_UPDATE: JSON.stringify({ plan: "auto", version: "9.9.9", notes: "- N" }) };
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
});
```

- [ ] **Step 2: Write the failing browser tests** in `e2e/update.spec.ts`, with `windowAt`, `h1`, `chooseStandalone`, `APP_DIR` from `e2e/app.ts`, the app started by `electron.launch({ args: [APP_DIR, "--user-data-dir=…"], env: { ...process.env, AIOS_TEST_UPDATE: … } })`, and a standalone data folder prepared the way `e2e/standalone.spec.ts` prepares one. `NOTES` is `"- First line\n<img src=x onerror=\"document.title='pwned'\"><script>document.title='pwned'</script>"`.

```ts
test("an update found at launch opens a window with its notes, as text", async () => {
  // launch with AIOS_TEST_UPDATE {plan:"auto",version:"9.9.9",notes:NOTES}
  const shell = await windowAt(app, "app://shell");
  await expect(h1(shell, "Update available")).toBeVisible();
  const notes = shell.getByLabel("Release notes");
  await expect(notes.getByRole("listitem")).toHaveText(["First line"]);
  await expect(notes).toContainText("<img src=x onerror=");
  await expect(shell.locator(".notes img, .notes script, .notes a")).toHaveCount(0);
  expect(await shell.title()).not.toContain("pwned");
  await expect(shell.getByRole("button", { name: "Restart and install" })).toBeEnabled();
});

test("Not now closes it, and the same version does not open it again at the next launch", async () => {
  // click "Not now": no app://shell window remains and the notes window is still there.
  // read settings.json: updateShown === "9.9.9"
  // relaunch with the same variable: wait for the notes window and for the log line
  // "update window: not opened for 9.9.9: already shown"; then no app://shell window exists.
});

test("a dismissed window stays closed when the update's state changes or a later check finds it again", async () => {
  // AIOS_TEST_UPDATE_EVERY_MS=500. Click "Not now", wait until the log holds "update check" or
  // "update found" lines from two more checks, then: no app://shell window.
  // The same with Settings… opened and closed with its Back button in place of "Not now".
});

test("a newer version than the one dismissed opens the window again", async () => {
  // settings.json has updateShown "9.9.8"; launch with version "9.9.9": the heading is visible.
});

test("the window waits for the notes window instead of replacing first run", async () => {
  // a fresh data folder: the shell shows "How do you want to use AIOS?" and keeps showing it.
  // choose "On this computer only" and finish first run: then "Update available" appears.
  // settings.json gets updateShown only after that.
});

test("an update found by a later check opens no window", async () => {
  // {…, late:true} with AIOS_TEST_UPDATE_EVERY_MS=500. The second check can land while the shell still
  // shows "starting", so wait for the notes window and for the log line
  // "update window: not opened for 9.9.9: found by a later check";
  // then: no app://shell window, and settings.json has no updateShown.
});

test("on the notice plan the button opens the release page and nothing installs", async () => {
  // plan "notice": the button is "Open the release page"; "Restart and install" is absent.
});

test("empty notes still give a usable window", async () => {
  // notes "": "No release notes came with this version." is visible with both buttons.
});
```

A test never assigns `process.env.AIOS_TEST_UPDATE`: one worker runs several spec files, and the value would reach them. It goes in `env` at each launch.

- [ ] **Step 3: Run** `pnpm --filter @aios/desktop test -- update` and `pnpm --filter @aios/desktop e2e -- update` — Expected: FAIL.
- [ ] **Step 4: Implement** `testUpdater`, the view, and the wiring. In `main.ts` the updater is started with `testUpdater(app.isPackaged, process.env) ?? { plan: …, make: … }`, still `"off"` under `--check-only`.
- [ ] **Step 5: Run** the two commands of Step 3, then `pnpm --filter @aios/desktop typecheck && pnpm lint` — Expected: PASS.
- [ ] **Step 6: Remove the behaviour once** (rule in `server.md`): make `opensByItself` always return true, confirm the "does not open it again" and "later check" tests fail, and put it back.
- [ ] **Step 7: Commit** — `git commit -m "Show an update window with release notes, once per version"`

---

### Task 4: The indicator: menu, Dock badge, taskbar overlay, window title

**Files:**
- Modify: `apps/desktop/src/main.ts`, `apps/desktop/scripts/icon.mjs`
- Create: `apps/desktop/src/shell/update-dot.svg`, `apps/desktop/src/shell/update-dot.png` (rendered, committed)
- Test: `apps/desktop/e2e/update.spec.ts`

**Interfaces:**
- Consumes: `menuTemplate`'s fourth parameter, `UPDATE_MENU_LABEL`, `titleWith` (Task 2), `openUpdate()` (Task 3).
- Produces, in `main.ts`: `showIndicator()`, called from `onChange` whenever an update state exists. It is idempotent.

**What `showIndicator()` does:**
- Rebuilds the application menu with `{ label: UPDATE_MENU_LABEL, click: openUpdate }`.
- macOS: `app.dock?.setBadge("1")`.
- Windows: `setOverlayIcon(nativeImage.createFromPath(join(import.meta.dirname, "shell", "update-dot.png")), "Update available")` on each open window, and on each window created later.
- Titles: each window's `page-title-updated` is prevented and the title set to `titleWith(title, true)`; the current title is rewritten once when the indicator turns on. Both windows (`shellWindow()`, `showProduct()`) get the handler when created.
- The indicator stays on until the app quits. Nothing turns it off: an installed update restarts the app.

`update-dot.svg` is a 32 px circle in the icon's accent colour (read it from `build/icon.svg`); `node scripts/icon.mjs update-dot` renders it to `update-dot.png` beside it. With no argument the script renders the app icon as today, so drawing the dot does not rewrite `build/icon.png`. The `build` script already copies every non-TypeScript file of `src/shell` into `dist/shell`.

- [ ] **Step 1: Write the failing browser tests**

```ts
test("after Not now the indicator stays: a menu item, the Dock badge and the window title", async () => {
  // click "Not now"
  const labels = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.items.flatMap((i) => i.submenu?.items ?? []).map((i) => i.label));
  expect(labels).toContain("Update Available…");
  const product = await windowAt(app, "app://aios");
  await expect.poll(() => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => w.getTitle()))).toContainEqual(expect.stringMatching(/ — update available$/));
  if (process.platform === "darwin")
    expect(await app.evaluate(({ app }) => app.dock?.getBadge())).toBe("1");
  // a client-side navigation in the notes window keeps the mark on the new title
});

test("the menu item opens the same window again, notes included", async () => {
  // click the "Update Available…" item the way openSettings clicks "Settings…"
  // heading "Update available" visible, getByLabel("Release notes") contains "First line"
});

test("with no update there is no menu item, no badge and no mark", async () => {
  // launch without AIOS_TEST_UPDATE: labels lack "Update Available…", badge "" on macOS, no title ends with the mark
});

test("the update file for the Windows overlay is in the build", () => {
  expect(existsSync(join(APP_DIR, "dist", "shell", "update-dot.png"))).toBe(true);
});
```

- [ ] **Step 2: Run** `pnpm --filter @aios/desktop e2e -- update` — Expected: FAIL on the four.
- [ ] **Step 3: Draw and render the dot** — `node apps/desktop/scripts/icon.mjs update-dot`, then read `update-dot.png` as an image and check it is a filled circle on a clear background. `git status --short apps/desktop/build` must show `icon.png` unchanged.
- [ ] **Step 4: Implement** `showIndicator()` and the title handlers.
- [ ] **Step 5: Run** `pnpm --filter @aios/desktop e2e` (the whole desktop browser suite: the title handler touches every window) and `pnpm --filter @aios/desktop typecheck && pnpm lint` — Expected: PASS.
- [ ] **Step 6: Look at it** — `AIOS_TEST_BACKGROUND=0 AIOS_TEST_UPDATE='{"plan":"notice","version":"9.9.9","notes":"- A line"}' pnpm --filter @aios/desktop exec electron . --user-data-dir=<a scratchpad folder>`: the window, the badge on the Dock icon, the menu item and the title are as described. Say in the report what was seen. The Windows overlay is not run by a person: record it as "not run" in Task 7.
- [ ] **Step 7: Commit** — `git commit -m "Keep an update indicator in the menu, the Dock and the window title"`

---

### Task 5: The changelog feeds the update and the release page

**Files:**
- Create: `apps/desktop/CHANGELOG.md`, `apps/desktop/scripts/release-notes.mjs`, `apps/desktop/scripts/release-notes.test.mjs`
- Modify: `.github/workflows/desktop-release.yml`, `.gitignore` (add `apps/desktop/build/release-notes.md`), `apps/desktop/package.json` (script `"release-notes": "node scripts/release-notes.mjs"`)

**Interfaces:**
- Produces:
  ```js
  /** The text under "## <version>" up to the next "## " heading, trimmed. null when the heading is missing or its section is empty. */
  export function notesFor(changelog, version) {}
  ```
- The script run as a program reads `apps/desktop/package.json`'s version (or `process.argv[2]`), writes the notes to `apps/desktop/build/release-notes.md`, prints the path, and exits 1 with `no changelog entry for <version>` when `notesFor` is null.
- electron-builder reads `release-notes.md` from its build resources folder (`apps/desktop/build`) and writes it into `latest-mac.yml` and `latest.yml` as `releaseNotes` (read here: `app-builder-lib/out/publish/updateInfoBuilder.js`). electron-updater's GitHub provider uses that field when present and falls back to the release page's HTML only when it is absent (read here: `GitHubProvider.js`).

**`CHANGELOG.md` format:** a first paragraph saying each `## <version>` section is shown to people in the app's update window and copied to the release page. It is written for the person using the app, in plain words, as lines starting with `- `, with `**bold**` for a name on the screen and `### ` for a subheading when a version needs one. No links, no pull request numbers, no developer prefixes: the window draws none of them. The entry is part of the pull request that sets the version. Then, newest first: `## 0.1.2` (the app has its own icon; the app tells you when an update is there, with these notes), `## 0.1.1` (a sign-in link's arrival is logged; test runs no longer take the screen), `## 0.1.0` (first release). Write each from the merged pull requests #8 to #15, not from memory.

- [ ] **Step 1: Write the failing tests** in `release-notes.test.mjs`:

```js
const LOG = "# Changes\n\nIntro.\n\n## 0.1.2\n\n- Two\n- More\n\n## 0.1.1\n\n- One\n\n## 0.1.0\n";
test("a version's notes are the lines under its heading, up to the next one", () => {
  expect(notesFor(LOG, "0.1.2")).toBe("- Two\n- More");
  expect(notesFor(LOG, "0.1.1")).toBe("- One");
});
test("a missing or empty entry is null, and a longer version is not matched by a shorter one", () => {
  expect(notesFor(LOG, "0.1.3")).toBeNull();
  expect(notesFor(LOG, "0.1.0")).toBeNull();
  expect(notesFor(LOG, "0.1")).toBeNull();
  expect(notesFor("## 0.1.20\n\n- x\n", "0.1.2")).toBeNull();
});
// Fails the pull request that sets a version without writing its notes, before any tag exists.
test("the version in package.json has notes in the changelog", () => {
  const dir = join(import.meta.dirname, "..");
  const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  expect(notesFor(readFileSync(join(dir, "CHANGELOG.md"), "utf8"), version)).toMatch(/^- /m);
});
```

- [ ] **Step 2: Run** `pnpm --filter @aios/desktop test -- release-notes` — Expected: FAIL (no module).
- [ ] **Step 3: Implement** the script and write `CHANGELOG.md`.
- [ ] **Step 4: Run** the test — Expected: PASS. Then `node apps/desktop/scripts/release-notes.mjs 0.1.2` prints the path and `node apps/desktop/scripts/release-notes.mjs 9.9.9; echo $?` prints `no changelog entry for 9.9.9` and `1`.
- [ ] **Step 5: Change the workflow.**
  - `build` job, directly after "The tag matches the app's version": a step "The version has release notes" running `node apps/desktop/scripts/release-notes.mjs`. It fails the tag before anything is signed, and leaves the file where electron-builder finds it.
  - `draft` job: run the same script before "Create the draft release", and start `notes.md` with that file's text and a blank line, before the existing signing and checksum lines.
- [ ] **Step 6: Prove the notes reach the feed**, on this Mac, unsigned: `node apps/desktop/scripts/release-notes.mjs 0.1.2 && pnpm --filter @aios/desktop package && grep -A4 '^releaseNotes' apps/desktop/release/latest-mac.yml` — Expected: the 0.1.2 lines. If the field is absent, electron-builder did not pick the file up: set `releaseInfo.releaseNotesFile: build/release-notes.md` in `electron-builder.yml` only when the file exists (pass `-c.releaseInfo.releaseNotesFile=build/release-notes.md` from the workflow's package steps), run again, and record which was needed. Afterwards delete `apps/desktop/release/mac-arm64/` (it claims the `aios:` scheme) and `apps/desktop/build/release-notes.md`.
- [ ] **Step 7: Run** `pnpm --filter @aios/desktop test && pnpm lint`, and `actionlint .github/workflows/desktop-release.yml` if `command -v actionlint` finds it — Expected: PASS.
- [ ] **Step 8: Commit** — `git commit -m "Write release notes once, in a changelog the release and the app both read"`

---

### Task 6: A rehearsal of the real update, and of an update nobody signed

The owner asked for this on 2026-12-01, after the plan's first review. It is the only way to see the notice, the notes arriving through a real feed and the refusal of an unsigned update before a release ships, and the refusal cannot be shown with a published release at all. The model is Grant Matcher's `macos/rehearse-update.sh` (`~/dev/Research-Grant-Finder-Agent/NIH Extractor/macos/`).

**Checked on 2026-12-01:** this Mac's keychain holds one valid "Developer ID Application" identity (`security find-identity -v -p codesigning`). A build signed with it counts as "signed" to the app (`signature.ts:32` looks for that authority line and does not ask about notarization), so it gets the auto plan. **Not checked:** whether Squirrel.Mac accepts the update from a build that is signed and not notarized, and at which moment it refuses an unsigned one. The rehearsal is how that becomes known.

**The standing rule this task lifts, for this script only.** "Never run `package:signed` or a packaged first run on this Mac" protects the real app's data folder and keychain entry and keeps an accidental build from being signed. The rehearsal signs on purpose, under another name, so it touches neither. It runs only on the owner's word each time, and the owner answers any keychain prompt and does the clicks: an agent answers no macOS prompt.

**Files:**
- Create: `apps/desktop/scripts/rehearse-update.mjs`, `apps/desktop/scripts/rehearsal-builder.yml`
- Modify: `apps/desktop/package.json` (script `"rehearse:update": "node scripts/rehearse-update.mjs"`), `deploy/DESKTOP.md` (how to run it)

**`rehearsal-builder.yml`** extends `../electron-builder.yml` and overrides only:
- `appId: net.matherly.aios-rehearsal`, `productName: AIOS Rehearsal`, `extraMetadata.name: aios-rehearsal` and `extraMetadata.productName: AIOS Rehearsal`. The packed name names the data folder, the keychain entry and the updater cache (`electron-builder.yml:3`), so all three are the rehearsal's own.
- `publish: { provider: generic, url: http://127.0.0.1:47811 }`. The feed address is sealed into the signed app, so the port is fixed.
- `mac.notarize: false`.
- `protocols: []`, so the bundle does not declare the `aios:` scheme.

**What the script does** (`node scripts/rehearse-update.mjs [--unsigned-update]`):
1. Refuses to start without `REHEARSE_IDENTITY` (the identity's full name), when port 47811 is taken, or when a process named "AIOS Rehearsal" is running. Removes `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` from the environment it gives electron-builder, so nothing is sent to Apple.
2. Makes a work folder with `mkdtemp` and writes `build/release-notes.md` with rehearsal notes that use every drawn form and one hostile line: a `### ` heading, two `- ` items, a `**bold**` word, and `<img src=x onerror="document.title='pwned'">`.
3. Builds version 0.0.1 and then 0.0.2 with `electron-builder --publish never --config scripts/rehearsal-builder.yml -c.extraMetadata.version=<v> -c.directories.output=<work>/<v> -c.mac.identity="$REHEARSE_IDENTITY"`, after the same `turbo run build` and `stage` steps `package:signed` runs. With `--unsigned-update`, 0.0.2 is built with `-c.mac.identity=null`.
4. Checks 0.0.1 with `codesign --verify --deep --strict`, and that `codesign -dv` names the Developer ID authority.
5. Serves `<work>/0.0.2` (the zip, its blockmap and `latest-mac.yml`) on `127.0.0.1:47811` from the script itself with `node:http`, and prints `grep -c releaseNotes latest-mac.yml`.
6. Opens `<work>/0.0.1/mac-arm64/AIOS Rehearsal.app` with `open`, and prints what the person does: choose "On this computer only", set a passphrase and finish first run; then the update window appears; read the notes; click "Restart and install".
7. Follows `~/Library/Application Support/aios-rehearsal/logs/app.log` and the app's `Info.plist` until `REHEARSE_SECONDS` (default 300) have passed, printing each `update …` line as it arrives.
8. **Passes, without the flag,** when the log holds `update found: 0.0.2`, `update download started: 0.0.2`, `update ready: 0.0.2` and `update window: opened 0.0.2`, the app's `Info.plist` reads 0.0.2, and `codesign --verify --deep --strict` passes on it.
   **Passes, with `--unsigned-update`,** when the deadline arrives with `Info.plist` still at 0.0.1. It prints whether the log reached `update ready` first and every `update failed:` line, because where the refusal happens is what the run is for.
9. Always, on the way out: quits the app, stops the server, and deletes the work folder, `build/release-notes.md`, `~/Library/Application Support/aios-rehearsal`, `~/Library/Caches/aios-rehearsal-updater`, `~/Library/Caches/net.matherly.aios-rehearsal.ShipIt` and the keychain entry `AIOS Rehearsal Safe Storage`. It prints each path it removed and each it did not find. It deletes nothing whose path does not contain `aios-rehearsal` or the work folder.

**One effect on the real app, to say in DESKTOP.md and at the end of the script's output.** A packaged build claims the `aios:` scheme when it starts (`registerLinkScheme`, `connect/client.ts:131-135`), whatever its bundle declares. After a rehearsal the system may hand a sign-in link to a bundle that no longer exists. Start the installed AIOS once before the next connect-mode sign-in: it claims the scheme again at launch.

- [ ] **Step 1: Write the script and the config.** No unit test: the script is the check, and its exit code is the result.
- [ ] **Step 2: Check what can be checked without signing** — `node --check apps/desktop/scripts/rehearse-update.mjs`; run it with no `REHEARSE_IDENTITY` and expect exit 2 with the message naming the variable; `pnpm lint`.
- [ ] **Step 3: Commit** — `git commit -m "Add a rehearsal of a real update from a local feed"`
- [ ] **Step 4: Stop and ask the owner to run it, or to say go.** Give him the two commands and what he will be asked to click:
  `REHEARSE_IDENTITY="<the identity's name>" pnpm --filter @aios/desktop rehearse:update`
  `REHEARSE_IDENTITY="<the identity's name>" pnpm --filter @aios/desktop rehearse:update --unsigned-update`
- [ ] **Step 5: Record both runs** in the ledger with the log lines and the exit codes. A fault the rehearsal shows in Tasks 1 to 5 is fixed there, with a test, before Task 7. If the first run cannot pass for a reason outside this plan (Squirrel.Mac wants a notarized build), record what it said, keep the script, and mark the real update "not run".

---

### Task 7: The record, and the pull request

**Files:**
- Modify: `deploy/DESKTOP.md` ("Updates", "How a release is made", the Windows "Updates are by hand" paragraph), `docs/superpowers/specs/2026-12-01-desktop-update-notice.md` (status line)

- [ ] **Step 1: Run everything for the desktop app, one suite at a time**: `pnpm --filter @aios/desktop typecheck`, `pnpm lint`, `pnpm --filter @aios/desktop test`, `pnpm --filter @aios/desktop e2e`. Record the counts.
- [ ] **Step 2: Rewrite DESKTOP.md's update paragraphs** to say what the app now does, each sentence with how it is known:
  - the window, its notes, "Not now", once per version, and that a 24-hour find opens none (browser tests, with the test updater; no test contacts GitHub);
  - the menu item, the Dock badge and the title (browser tests; seen on this Mac in Task 4 step 6);
  - the Windows taskbar overlay (read here; not run);
  - the three new log lines, and that a check which finds nothing now writes `update check: nothing newer` (unit test);
  - the release steps: an entry in `apps/desktop/CHANGELOG.md` is part of the version's pull request, and the workflow stops a tag without one (unit test of the script; the workflow step is read here until the next tag runs it);
  - the rehearsal: what both runs showed, with the date, as "run on this Mac with a throwaway build" (Task 6 step 5);
  - **not run:** the notice on a published release, an update signed by another developer, and anything of this on Windows.
- [ ] **Step 3: Set the spec's status line** to "built in pull request #<n>; see `deploy/DESKTOP.md`, Updates, for what was run".
- [ ] **Step 4: Commit** — `git commit -m "Record the update notice and what was run"` — then push the branch and open the pull request. The owner merges by his word.

**After the merge, the owner's steps (not part of this plan's code):** the next release (0.1.2) carries the icon and the notice: bump `apps/desktop/package.json`, keep its `## 0.1.2` entry, tag `desktop-v0.1.2`, publish the draft. The installed 0.1.1 offers it in Settings… only, as before. The release after that is the first one a person sees the notice for.

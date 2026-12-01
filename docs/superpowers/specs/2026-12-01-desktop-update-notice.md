# Desktop app: telling a person an update is there

**Status:** requirements and the owner's decisions, 2026-12-01. Not planned or built. A plan comes before any code.

**Why this exists.** The first real update (0.1.0 to 0.1.1, 2026-12-01) worked, and showed two gaps (`deploy/DESKTOP.md`, "Updates"):

1. A person who never opens Settings… never learns an update is ready. Nothing else in the app says so.
2. A check that finds no update writes no log line, and neither does the start of a download. A launch 33 seconds after 0.1.1 was published found nothing and looked exactly like a stall.

## What the owner asked for (2026-12-01)

- When the app finds an update at launch, it shows a window that says an update is available, **with the release notes**.
- The person may close that window without installing.
- After that, an "update available" indicator stays visible. It must not distract or get in the way of working in the app.
- Clicking the indicator shows the same window again, release notes included.

## The owner's decisions (2026-12-01)

| Question | Decision |
|---|---|
| Where the indicator lives | **The AIOS menu, a badge on the Dock icon, and the window's title.** Not inside the notes window: in connect mode its pages come from the organization's server, and the app cannot draw in them. One behaviour for both modes. |
| Whether the window opens again by itself | **Once per version.** It opens on the first launch that finds a given version. After it is closed, only the indicator remains for that version. |
| Where the release notes come from | **A changelog file in this repository**, reviewed in the pull request. The release workflow copies a version's notes into the GitHub release, and the app shows that text. |

## Assumed, not yet confirmed by the owner

- **An update found while the app is already running** (the 24-hour check) turns the indicator on and opens no window.
- **Windows**, where an unsigned build cannot install an update: the same window and indicator, with "Open the release page" in place of "Restart and install".
- **macOS**, signed: the window appears when the update is known. The download goes on in the background as today, and the install button is enabled once it is ready.
- The update section in Settings… stays.
- "Once per version" needs the version last shown to be remembered across launches, in `settings.json`.
- Windows has no Dock: the taskbar's overlay icon stands in for the badge.

## Also to carry into the plan

- **Log lines for the silent states**: a check that finds nothing, an update found, a download started. Then a miss and a stall no longer look alike.
- **Release notes are untrusted text.** They are shown as text, never as markup the window would run, even though they come from this project's own release.
- **A release with no notes** must still show a usable window, and the release workflow should refuse a tag whose version has no changelog entry.
- **The app icon.** The About box and the Dock show Electron's default icon. The Dock badge sits on that icon, so the icon is chosen first. Chosen by the owner on 2026-12-01 after five rounds of options: a brain with an AI spark at its centre, inside two crossing orbits that carry three points for organization, team and personal knowledge (`apps/desktop/build/icon.svg`).
- **Not run in phase 3, still open:** an update offered from a feed whose build another developer signed, or nobody, must be refused.

## What exists today, to build on

- `apps/desktop/src/update.ts`: the plan (`auto` on a signed Mac build, `notice` elsewhere), the checks at launch and every 24 hours, and the state Settings… shows. Unit tests use a fake updater.
- `apps/desktop/src/main.ts`: starts the updater and holds the application menu and both windows.
- `apps/desktop/src/shell/`: the app's own pages (`app://shell`), where a new update view would live.
- `.github/workflows/desktop-release.yml`: writes the release's text today, which is only the Windows checksum line.

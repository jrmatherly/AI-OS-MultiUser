# Dependabot alerts open on 2026-12-05

Four moderate alerts were open on `main` at `067c7ec`. The owner asked for them to be folded into plan 4. Each line says how it is known. "Lead" means the lead session ran the command or opened the file. Advisory text comes from `gh api /advisories/<id>`.

## The alerts

| # | Advisory | Package, as locked | Reached by | Fixed in |
|---|---|---|---|---|
| 20 | GHSA-x3ff-w252-2g7j, Ed25519 signature malleability: `verify()` does not check `S < L` | `@stablelib/ed25519` 1.0.3 | `@aios/server` (runtime) through `@anthropic-ai/sdk` 1.16.0 and `@anthropic-ai/claude-agent-sdk` 0.3.334, then `standardwebhooks` 1.4.1 | No patched version listed (range `<= 2.0.2`) |
| 21 | GHSA-c6wh-w8c3-cv3g, CVE-2026-144291: an absolute `ignore` pattern is bypassed when the root or cwd path contains braces | `glob` 7.2.3 | `@aios/desktop` devDependency `electron-builder` 26.18.0, through `@electron/asar` and `rimraf` 2.6.3 | 14.0.6 |
| 2 | GHSA-c859-jr93-m5j4, CVE-2026-140006: `minimatch.escape()` output matches more or less than the literal input | `minimatch` 9.0.9 and 10.2.6 (3.1.5 and 5.1.9 are below the range) | `electron-builder` 26.18.0, through `@electron/universal` and `app-builder-lib` | 11.0.8 |
| 1 | GHSA-g3hv-75wg-m249, CVE-2026-118764: denial of service through globparts amplification | `minimatch` 9.0.9 and 10.2.6 | as above | 11.0.1 |

All lead: `gh api repos/jrmatherly/AI-OS-MultiUser/dependabot/alerts`, `pnpm why -r <package>`, `grep` of `pnpm-lock.yaml` (locked `minimatch` 3.1.5, 5.1.9, 9.0.9, 10.2.6, `glob` 7.2.3, `standardwebhooks` 1.4.1).

## What each one touches

- **`@stablelib/ed25519` ships in the server.** It came in with `standardwebhooks` 1.4.0 and 1.4.1. 1.3.0 depends on `fast-sha256` and `@stablelib/base64` only, and 1.4.2, published 2026-12-04, lists no dependencies (lead: `npm view standardwebhooks@<v> dependencies`). `@anthropic-ai/sdk` 1.16.0 asks for `standardwebhooks ^1.0.0`. 1.17.0, published 2026-12-03, asks for `>=1.0.0 <1.4.0` (lead: `npm view`). The SDK uses it to verify webhooks. Nothing in `apps/server/src` or `packages/core/src` mentions webhooks (lead: `grep -rln "webhooks\|standardwebhooks"` found nothing). So the flaw is in the image but on no path the server calls (inferred).
- **`glob` and `minimatch` are build tools only.** Each reaches the repo only through `electron-builder`, a devDependency of `@aios/desktop` (lead: `pnpm why`). They run on the build machine and CI, on paths the repo controls, and are not in the server image or inside the packaged desktop app (inferred: electron-builder packs the app's own dependencies, not its own). `electron-builder` 26.18.0 is the latest (lead: `npm view`). The fixes are in newer majors: `glob` 14 against 7, `minimatch` 11 against 9 and 10. npm marks `glob` 7 deprecated.

## Remediation for the plan to carry

- **Server: move `standardwebhooks` off 1.4.1.** Two routes, either removing `@stablelib/ed25519` from the lock:
  - a. `@anthropic-ai/sdk` 1.17.0, which caps it below 1.4.0. The Agent SDK also depends on `@anthropic-ai/sdk`, so check what 0.3.334 and 0.3.337 ask for before choosing. Moving the Agent SDK is a larger change, and the turn tests and the real-sandbox script would have to pass on it.
  - b. A lock update or an override to `standardwebhooks` 1.4.2, inside 1.16.0's `^1.0.0`. Check what 1.4.2 verifies with before relying on it.
  - The check either way: `pnpm why -r @stablelib/ed25519` finds nothing, and the server suite passes.
- **Desktop build tools: an override needs a build to prove it.** A scoped override of `minimatch` 9 and 10 to 11.0.8, in `pnpm-workspace.yaml` beside the `tar` override, with a comment saying when to remove it. Then `pnpm --filter @aios/desktop` packaging (the `Desktop` workflow) must still build on macOS and Windows. `glob` 7 to 14 is an API break for `@electron/asar` and `rimraf` 2, so an override is not safe. That alert needs either a newer `electron-builder` that drops `glob` 7 or a dismissal with the reason recorded, since the bug needs braces in the build path. Dismissing an alert is the owner's call.
- **Keep it apart from the skills work.** One task at the end of the plan, or its own small pull request first. Either keeps a failed desktop build from blocking the skills.

## Not checked

- What `standardwebhooks` 1.4.2 uses to verify, and whether its changelog names this advisory.
- Whether `@stablelib/ed25519` 2.1.0 or 2.1.1 fixes the flaw. The advisory names 2.0.2 as the latest it tested.
- A desktop build with a `minimatch` override.

## What Task 10 did

Plan 4's Task 10, on branch `phase-5-skills`, pull request 46. Each line says how it is known. "Checked here" means Task 11 ran the command on 2026-12-05 at `16d5832`.

- **Alert 20, `@stablelib/ed25519`.** Route a was taken: `@anthropic-ai/sdk` moved from 1.16.0 to 1.17.0 in `apps/server/package.json` (`233ad2b`). The Agent SDK stayed at 0.3.334. The lock holds `standardwebhooks` 1.3.0, and `pnpm why -r @stablelib/ed25519` finds nothing (checked here). The server suite passed on both engines after it (checked here, `skills.md`, "The build").
- **Alerts 1 and 2, `minimatch`.** `pnpm-workspace.yaml` overrides `minimatch@9` and `minimatch@10` to 11.0.10, with a comment that says when to remove it (`b1e327e`). The plan wrote 11.0.8. 11.0.10 was the newest release, published 2026-11-30 (checked here: `npm view minimatch time`). The commit does not say why it was chosen. The lock holds `minimatch` 3.1.5, 5.1.9 and 11.0.10 (checked here: `grep -nE "^  minimatch@" pnpm-lock.yaml`).
- **The desktop build with the override.** `pnpm --filter @aios/desktop package` and `check:packaged` passed on the Mac (from the commit message of `b1e327e`, not run again here). In CI, the `Desktop` workflow's `package` job passed on `macos-latest` and on `windows-latest` at `16d5832`, run 47581618508 (checked here: `gh run view`). So the second commit stays.
- **Alert 21, `glob` 7.** The owner dismissed it as a tolerable risk on 2026-12-05 (checked here: `gh api .../dependabot/alerts` shows it dismissed, reason `tolerable_risk`). Nothing was changed for it. Look again when a newer `electron-builder` drops `glob` 7.
- **The alerts' state.** Alerts 1, 2 and 20 still show open, because GitHub reads the default branch and pull request 46 is not merged (checked here). Not checked: that each closes after the merge.

Still not checked, from the list above: what `standardwebhooks` 1.4.2 verifies with, and whether `@stablelib/ed25519` 2.1.x fixes the flaw. Neither is in the lock now.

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

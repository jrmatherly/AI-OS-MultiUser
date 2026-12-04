---
paths:
  - "apps/**"
  - "packages/**"
  - "deploy/**"
  - ".github/**"
  - "vitest.base.ts"
  - "turbo.json"
---

# Multi-user server: rules and what enforces each

A rule stays here only while something below can fail. When a mistake can no longer be made, drop its row. When a correction repeats a rule that nothing enforces, enforce it in the same change.

| Rule | Enforced by |
|---|---|
| Reach the database through `withUser` or `withSystem`. `kysely` is imported only in `packages/core/src/db` and `packages/core/src/testing`. | Biome `noRestrictedImports` in `biome.json` (`pnpm lint`) |
| Every app table has forced row-level security and a policy, and `aios_app` holds exactly the listed grants. | `catalogSuite` in `packages/core/src/testing/suites.ts`, on both engines |
| Test settings shared by every package live in `vitest.base.ts`. A package's `vitest.config.ts` merges it. | `packages/core/src/repo-rules.test.ts` |
| A variable that switches a test suite on is read through `testEnv` (`@aios/core/testing`), listed in `TEST_ENV`, and passed by `turbo.json` together with `CI`. `E2E_PG_URL` and `E2E_ENGINE` are not in `TEST_ENV`: they pick the database of a Playwright run, and `enginePlan` in `apps/web/e2e/engine.ts` reads them for `global-setup.ts`. | `repo-rules.test.ts`; `testEnv` throws in CI when the variable is missing, so a suite cannot skip there. For the two `E2E_` variables, `enginePlan` throws when `E2E_ENGINE=postgres` comes without `E2E_PG_URL`, checked by `apps/web/e2e/engine.test.ts` |
| An auth path that Better Auth limits to 3 requests per window per address gets a ceiling in `rateLimit.customRules` (`apps/server/src/auth/auth.ts`), or a reason in `SHARED_TRIPWIRE`. Behind the proxy one address can be everyone. | "no auth path lets four quick requests from one address block that address" in `apps/server/src/auth/attempt-limits.test.ts` |
| An endpoint that checks a password is counted per account: add it to `WRONG_PASSWORD` in `auth.ts`. | Tests in `attempt-limits.test.ts` for the paths listed today. Nothing finds a new password-checking path: read `disabledPaths` and the plugin's endpoints when enabling one |
| A reader of personal notes filters to `tier = 'standard'` in its own query, so it never opens a vault note. | `packages/core/src/notes/vault-refusal.test.ts` for the list, search, export, import, by-id reads and the key rotation of today. Nothing finds a new reader: give it a case in that file |
| The vault window's code (`apps/web/src/vault/`) imports nothing that reaches the network: no `api/client.ts`, no `react-router`, no `fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon` or `RTCPeerConnection`. | `apps/web/src/vault/no-network.test.ts`, which walks the imports of `src/vault/main.tsx` |
| Agent worktrees go under `.claude/worktrees/`, which git and so Biome ignore. | `.gitignore`. Nothing checks the line stays: without it `pnpm lint` fails the next time a worktree exists |
| The skill mirror `.agents/skills/` is generated, never edited. | Hooks in `.claude/settings.json` (Claude Code only). `bash scripts/sync-codex-skills.sh` overwrites the mirror, so `git status --short .agents` after it shows any drift |

## Judgment calls nothing enforces

- A new behaviour gets a test that fails when the behaviour is removed. Check it by removing the behaviour once: reviews in phase 1 found a surviving mutant in most tasks.
- A statement in `deploy/README.md` or the design says how it is known: checked here, from review, inferred from a named document, or not run.
- A database change is run once against a database that already holds data, not only a fresh one.

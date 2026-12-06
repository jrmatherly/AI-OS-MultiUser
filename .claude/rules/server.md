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
| An assistant turn offers `Skill` and the note tools and no other built-in tool. It keeps `settingSources: []`, the `skills` list, `skipMcpDiscovery`, both hook switches, `disableSkillShellExecution` and `agent: ""`, so nothing in the placed folder or the sandbox's home runs or loads but the skills the server placed. A turn's process is given four variables and no key: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `ANTHROPIC_BASE_URL` (the meter) and `ANTHROPIC_CUSTOM_HEADERS` (the turn's `x-aios-turn` token). | `nothing in the folder but its skills runs or is offered`, `a skill the server did not place does not load`, `a plugin skill that is not on the list does not load`, `Claude Code's own skills do not load`, `an inline shell line in a skill does not run` and `the process is given four variables, no key and no server path` in `apps/server/src/assistant/turn.test.ts`. They start a real `claude`, so they are also the check when the Agent SDK or the image's Claude Code moves |
| `BETAS` holds every `anthropic-beta` value the pinned `claude` sends. An Agent SDK bump re-runs the capture. | `the bundled claude sends no anthropic-beta value the meter drops, for any shipped model` in `apps/server/src/assistant/turn.test.ts`, on PGlite, and the `afterAll` of `forEachServerEngine` in `apps/server/src/testing/kit.ts`, which fails any file whose test meters dropped a value |
| Only an owner changes which skill version is in use, and a version's row never changes. Both hold in code and in the row policies. | `only an owner approves`, `only an owner refuses` and `the database refuses the same change made around the code` in `packages/core/src/skills/skills.test.ts`, on both engines |
| No skill text goes to the server log or the audit log. A name, a version number and the SHA-256 of the `SKILL.md` may. An `assistant.network` row's data stays out of the server log. | `no skill text is in a log line or an audit row` in `apps/server/src/http/routes/skills.test.ts`, for a submit and an approve. `a network row's log line leaves out its data, and the stored row keeps it` in `packages/core/src/audit/audit.test.ts`. Nothing finds a new log line: give it a case |
| An approval's link list is parsed in a worker with a deadline, after a size check. | "a body built to be slow to read is refused within the deadline, and the server keeps answering", "a body the parser would overflow on is refused by the deadline" and "a throw in the parser is refused by its class, before the deadline" in `apps/server/src/assistant/approval.test.ts`; "a create whose body is over 1 MiB is refused without an approval" and "a body built to be slow to read is refused without an approval, and logged without its text" in `apps/server/src/assistant/turn.test.ts`, on both engines |
| The meter forwards two paths, to its configured upstream, with the listed headers and beta values. It never resolves a request's target as a URL. | "any path or method but the two is refused" and "the model gets the organization's key and only the listed headers" in `apps/server/src/assistant/meter.test.ts`, on both engines |
| The meter logs no body, header value, token or key. | "nothing of a request, an answer, a token or a key is in the log" in `apps/server/src/assistant/meter.test.ts`, for a served, a refused and an abandoned request. Nothing finds a new log line: give it a case |
| The meter's refusal at the limit ends the turn with `LIMIT` before `claude`'s own result. A turn whose model requests never reach the meter ends with `MODEL` within 30 seconds. Both rest on the bundled `claude` not asking again after the meter's `403`. | `a turn that crosses the limit ends with LIMIT before its next model request`, `a turn whose model requests never reach the meter ends early and says why` and `claude does not ask again after the meter's 403` in `apps/server/src/assistant/turn.test.ts`, on both engines. They start a real `claude`, so they are also the check when the Agent SDK moves |
| A shipped assistant skill (`packages/skills/assistant/`) names only the assistant's own note tools and records the SHA-256 of the kit file it was adapted from. When a kit `SKILL.md` changes, read the two side by side, then update the hash. | `packages/skills/src/assistant.test.ts`, which fails when the kit file changes |
| Agent worktrees go under `.claude/worktrees/`, which git and so Biome ignore. | `.gitignore`. Nothing checks the line stays: without it `pnpm lint` fails the next time a worktree exists |
| The skill mirror `.agents/skills/` is generated, never edited. | Hooks in `.claude/settings.json` (Claude Code only). `bash scripts/sync-codex-skills.sh` overwrites the mirror, so `git status --short .agents` after it shows any drift |

## Judgment calls nothing enforces

- A new behaviour gets a test that fails when the behaviour is removed. Check it by removing the behaviour once: reviews in phase 1 found a surviving mutant in most tasks.
- A statement in `deploy/README.md` or the design says how it is known: checked here, from review, inferred from a named document, or not run.
- A database change is run once against a database that already holds data, not only a fresh one.

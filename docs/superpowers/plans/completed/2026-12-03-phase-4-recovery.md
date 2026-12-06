# Phase 4, Recovery: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An organization can turn on escrow at deploy time: a member who lost both passphrase and recovery codes gets back into their personal space when two named custodians act together, every such recovery is recorded and shown to that member, and every person is told the recovery mode before they write anything.

**Architecture:** The mode, the threshold and the custodians are deploy-time settings. A custodian makes a key pair in the web UI from a code only they hold. The key is used only while the settings name that person's id with that key's fingerprint, which the server compares on every use. A member's browser splits their data key with Shamir's scheme and seals one share to each custodian's key. The server stores each sealed share under the pepper, in a table the application role cannot read. The application role writes no escrow table: every write is a database function, and a share leaves only through the one that writes the release record in the same statement. A recovery rebuilds one person's key, in that person's browser, and nowhere else.

**Tech Stack:** TypeScript as phases 1 to 3. WebCrypto in the browser for X25519, HKDF-SHA-256 and AES-256-GCM. `shamir-secret-sharing` 0.0.4 in `apps/web`, the one new runtime package. PostgreSQL and PGlite, one new migration.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", the whole "Owner decisions" table, "### Personal-space encryption" and "### Sign-in and membership" before any task. The "Owner decisions" table is settled.

**Skeleton:** `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`. This is the third of its four plans. It covers the Recovery block and this line of "Done when": an escrow recovery cannot happen without two custodians, and the affected user can see that it happened.

**Research:** `docs/superpowers/research/phase-4/recovery.md`, written 2026-12-01, before the identity build. A finding there is a lead. "Checked for this plan" lists what was read again. Its "For the owner" section is out of date: the owner has decided all four items.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Checked for this plan (2026-12-03)

Read at commit `e156ab8` (the code of `main` at `4ff678e`). A delegate read each file named, the author read the migrations again, and two fact-checkers read every row again. Two scripts were run, marked "ran it".

| Fact | Where |
|---|---|
| The files the research cites for the key hierarchy have not changed since it was written: `packages/core/src/keys/`, `crypto/`, `db/migrations/`, `apps/server/src/http/routes/personal.ts`, `apps/web/src/crypto/`, `personal.ts`, `pages/Personal*.tsx`, `copy.ts`, `apps/server/src/standalone.ts` | `git diff --stat 9e736aa HEAD` on those paths: empty |
| The newest migration is `0008_revision_client`. A migration is a module with `up(trx)`, appended to a module-private array in `packages/core/src/db/migrate.ts:20-29`. `migrate` has no way to stop at a named migration | read |
| `app.current_user_id()` is null in the system context (`withSystem`). `app.org_roles()` gives the caller's roles. `aios_owner` bypasses row-level security, so a definer function reads any table. `app.user_keys.user_id` is the primary key, and `recovery_codes` cascades from it | `0001_schemas.ts:10`, `:36-38`, `0002_notes.ts:15-21`, `0005_user_keys.ts:10-29` |
| PGlite 0.6.1 already runs a plpgsql definer function that reads `auth.member`, locks and deletes, a plpgsql trigger, a definer function that returns a table, and a partial unique index | `0006_purge_personal.ts`, `0004_audit_log.ts:31-63`, `0002_notes.ts`, each under test on both engines |
| `catalogSuite` takes `definerFunctions` (matched by name), `views` and `appGrants` from two callers with identical lists. It accepts a table with no grant and one policy | `packages/core/src/testing/suites.ts:515-586`, `packages/core/src/db/catalog.test.ts:11-23`, `apps/server/src/auth/auth.test.ts:445-457` |
| `rlsSuite` runs `count(*)` as `aios_app` on every table in schema `app` but two, so a table the role cannot read fails it | `suites.ts:37-41`, `:128-160` |
| The audit hash is computed in TypeScript (`hashRow`, `audit.ts:132`). The database trigger checks only that a row links to the head. No SQL function writes an audit row | `packages/core/src/audit/audit.ts:114-194`, `0004_audit_log.ts:42-58` |
| A plain member reads no audit row about themselves | `0004_audit_log.ts:23-26` |
| An administrator may reset the password of anyone who is neither owner nor administrator, and then signs in as them | `apps/server/src/auth/membership.ts:202-213`, `targetOf` at `:33-54` |
| A member leaves by two paths. `removeMember` is a series of separate calls with a point after `auth.api.removeMember` (`membership.ts:108-121`). The directory's `endAccess` runs inside the SCIM plugin's transaction, and so does the `keyBus.dropUser` after it (`scim.ts:175-187`). The first point after that commit is `scimHandler`, inside `if (response.ok)` (`scim.ts:247-283`), whose `deps` holds no `db` today | read |
| Set-up, rotation and unlock each do their work inside `audited(...)`, one `withUser` transaction with the audit row | `routes/personal.ts:214-240`, `:280-329`, `:391-412` |
| Every `/api/personal/*` route runs behind a secure-origin check and `requireFreshSession`, and the member gate refuses an impersonated session | `routes/personal.ts:256-266`, `http/session.ts:57-102` |
| A setting is a key in `migrationSchema`, a field of `Config` and a line of `toConfig`. `NAME_FILE` works for every key with no more code | `packages/core/src/config/config.ts:51-106`, `:181-256`, `env.ts:15` |
| The app tells a signed-in person something through a field on `GET /api/me` and an `<aside className="notice unseen">` in `Shell.tsx:131-142`. Mail is `deps.mail`, and "mail is set up" is `deps.mail !== undefined` | `routes/me.ts:21-31`, `membership.ts:265-275`, `deps.ts:14` |
| `main.ts` has a point after migrations (`:56-72`) and before `serve` (`:74`) | read |
| Standalone builds its own environment and never passes `process.env`. Its engine check throws a `ConfigError` at `standalone.ts:136-140` | `apps/desktop/src/standalone/first-run.ts:96-108` |
| Recovery codes use Crockford base32, `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, a module constant that is not exported. The code generator is inline in `newRecoveryCodes` | `apps/web/src/crypto/keys.ts:75-76`, `:117-123` |
| In WebCrypto, 32 derived bytes import as a PKCS#8 X25519 private key. Reading the public half from its JWK needs an extractable import, and a second, non-extractable import of the same bytes derives bits. A share sealed as in call 2 is 93 bytes, and 121 under the pepper | ran it, Node 24, the fact-checker's script; `wrap.mjs:39-43` imports twice |
| The web app uses no IndexedDB. The web browser tests serve the built app and run Chromium only, with one worker. Projects are split by tag: `main` runs every spec not tagged `@bootstrap`. `global-setup.ts` seeds each database before any server starts, so user ids are known first, then starts three servers (main, mail-fails, bootstrap) that belong to the set-up process. A worker reaches them only through a control route that restarts `main` with its fixed environment. Ports 8787 to 8790 are taken. A spec's people come from `seed.ts` (owner, admin, alice, bob, carol, mallory) or a fixture that makes one per test | `apps/web/playwright.config.ts:7-25`, `global-setup.ts:173-176`, `:234-317`, `fixtures.ts:86-93`, `seed.ts:12` |
| No web Vitest test renders a page: they call functions. There is no `@testing-library` package. axe runs only in Playwright specs, through `@axe-core/playwright` | `apps/web/package.json`, `apps/web/src/pages/*.test.ts` |
| The desktop tests are a separate Playwright project. `launch(userData)`, `chooseStandalone` and `windowAt(app, "app://aios")` open the built bundle, and a second `launch` on the same folder reopens it | `apps/desktop/e2e/app.ts:26-82` |
| A policy that must also admit the system context says `app.current_user_id() is null`. `withSystem` runs as `aios_app` with no user, and `app.is_member()` is false there | `0003_bootstrap_state.ts:24`, `0007_attempt_counts.ts:7`, `packages/core/src/db/tx.ts:26-43`, `0002_notes.ts:8-13` |
| `auth."user"` has `role`, `banned` and `createdAt` in the server's database. The core tests' stub of it has `id` and `email` only, and on PGlite a `language sql` function that names a missing column fails when it is created | `end-access.ts:62`, `bootstrap.ts:245`, `packages/core/src/testing/engines.ts:231-238`; ran it, PGlite 0.6.1 |
| A plpgsql definer function that returns a row of an `app` table, and one that returns `jsonb`, both work on PGlite 0.6.1 | ran it |
| After an administrator's reset the person's every `/api` route answers 403 `PASSWORD_CHANGE_REQUIRED` until they change the password | `http/session.ts:38-44` |
| `ServerDeps` holds `unlock`, the store of unlocked keys, and `scimHandler`'s store lists only the users a request removed | `apps/server/src/deps.ts:12`, `scim.ts:180` |
| Set-up sends no data key to the server. Rotation updates the `user_keys` row in place, so nothing that references it is deleted | `apps/web/src/personal.ts:223-241`, `routes/personal.ts:280-293`, `packages/core/src/keys/user-keys.ts:294-298` |
| Electron is 45.5.0 and its macOS build carries Chromium 156, above the 133 that X25519 needs. The `app` scheme is registered standard and secure | `strings` on the framework binary; `apps/desktop/src/main.ts:177-185` |
| No product `package.json` names `shamir-secret-sharing`, `@noble/*` or `@hpke/*` | read each, and `pnpm-lock.yaml` |
| The Automation folder is not built. Only the tier value exists | `0002_notes.ts:39` |
| The three sentences that become false under escrow: `PRIVACY_SENTENCE` (`copy.ts:2-3`), the "lose both" sentence (`PersonalSetup.tsx:105-107`) and `NO_WAY_BACK` (`PersonalUnlock.tsx:26-27`) | read |

Not checked, and so a spike in the task named: the Shamir library first-hand and anything in a real browser or the desktop window (Task 1), the new functions on either engine (Task 2), and whether a key rebuilt in two real browsers opens a space (Task 6).

## Calls made in this plan

The spec and the owner's decisions do not settle these. Each is open to the owner's correction and ends with what it costs if it is wrong. Numbers in brackets are the recommendations of `recovery.md`, "What the plan must decide". Sentences marked "(review)" came from the review of 2026-12-03.

**The cryptography**

1. **Design B: each person's data key is split with Shamir's scheme, and each share is sealed to one custodian's own public key** [1]. No key exists that opens more than one person's space. Cost: `n` rows per person, and a custodian whose key is lost takes one share of every person with them.
2. **A share is sealed with X25519, HKDF-SHA-256 and AES-256-GCM through WebCrypto,** as `scripts/recovery/wrap.mjs` does [2]. A sealed share is 93 bytes: a one-time public key (32), a nonce (12), the 33-byte share and its tag (16). The purpose and both ids are the associated data. No P-256 fallback is built. Cost: a person on a browser older than Chrome 133, Firefox 130 or Safari 17 cannot be a custodian or join escrow, and is told so.
3. **A custodian's private key is derived from a custodian code:** 26 base32 characters, shown once, typed back, as recovery codes are [3]. Nothing secret of a custodian is stored on the server. Cost: a custodian who loses the code makes a new key, which counts only after whoever deploys names it (call 11).
4. **Shares are made in the browser,** at set-up and at unlock, after the person has been shown the custodians' names [4]. Cost: more client code than a server-side split.
5. **The server wraps each sealed share again under the pepper** [5], with context `escrow_shares\n<userId>\n<custodianId>`. Two custodians and a database copy are then not enough.
6. **A custodian's own key is split among the other custodians only.** A custodian never holds a share of their own space. Cost: a custodian is covered only when at least `threshold` other custodians exist, so full coverage needs `threshold + 1` custodians.

**The record**

7. **The application role reads the escrow tables and writes none of them** (review). Every write is a security-definer function. The role holds no privilege at all on `app.escrow_shares`. One function, `app.escrow_release`, returns a share, and it inserts the row of `app.escrow_releases` in the same statement. The route appends the `escrow.released` audit row in that transaction. The audit row is not written by the function, because the chain's hash is computed in TypeScript and a second implementation in SQL would have to match it byte for byte. Cost: thirteen functions. A server bug could release a share with a release row and no audit row. No code path can release one with neither, and none can reopen a request, move its expiry or change a release's time.
8. **The affected person reads the record from the request and release rows, not from the audit log** (departs from [7]). Row-level security lets a person read the requests about themselves and the releases under them. The audit read policy is not changed. Cost: a person sees their escrow history on one page and nothing else from the audit log, as today.
9. **Three ways a person is told:** a notice in the app, the "Recovery" section of their personal settings, and mail to their address when a request is opened and when a share is released, where mail is set up [7]. **The notice is dismissed only from an unlocked session, and a notice about a released share cannot be dismissed at all: it stays for 30 days after the last release** (review). Whoever completes a recovery holds the key, so an unlocked session proves nothing about who is looking. A request that had a release never drops off the person's list. Cost: a person who was properly recovered sees the notice for a month. Without mail, the notice is the only thing that reaches a person who does not open their settings.
10. **Nine audit types:** `escrow.custodian-enrolled`, `escrow.custodian-removed`, `escrow.joined`, `escrow.refused`, `escrow.requested`, `escrow.released`, `escrow.completed`, `escrow.cancelled`, `escrow.ended`. No row is written when a request expires, because nothing runs on a timer.

**The setting, and who is a custodian**

11. **Three deploy-time settings** [8, 9]: `RECOVERY_MODE` (`codes` or `escrow`, default `codes`), `RECOVERY_THRESHOLD` (2 to 10, default 2) and `RECOVERY_CUSTODIANS`. **Each custodian is named by user id and by the fingerprint of their key: `<userId>:<fingerprint>`** (review). A person makes a custodian key on their own page, which shows their user id and the key's fingerprint, and gives both to whoever deploys, by voice or in person. A key is used only while the settings hold its fingerprint, and the server compares the two on every view, join, set-up, rotation and release, not only at start (review). **A new key is held as pending and changes nothing until the settings name it** (review): the custodian's key in use, and every share sealed to it, stay as they are. The review found why an address is not enough: an administrator may reset any custodian's password, sign in as them and enrol a key of the administrator's own, and an address can be made to resolve to a new account. With the key pinned, a session alone never makes a custodian and never unmakes one, and a key swapped in the database is not used. Cost: naming or replacing a custodian is a step for whoever deploys and a restart, which locks every personal space. Whoever deploys is trusted with it, and already holds the pepper and the database.
12. **No stored "last mode" and no stored list version.** The list a person agreed to is a hash of the threshold and the current custodians' ids and keys, kept on that person's row. Start-up makes the database match the settings: it puts a pending key into use when the settings name it, marks which keys in use the settings pin, deletes the shares of a custodian the settings no longer name at all, and with `RECOVERY_MODE=codes` deletes every share. Safe to run twice. **A mistake in the settings deletes nothing** (review): a custodian who is still named with a fingerprint that matches no key is unpinned and keeps their shares, and a start with `RECOVERY_MODE` unset while shares exist is refused, so a lost variable cannot end escrow.
13. **Escrow is active for a person only when at least `threshold` custodians other than that person are current.** Before that the pages say escrow is on and not yet active, and set-up makes codes only. With exactly `threshold` custodians it is active for everyone but the custodians themselves (call 6).
14. **A custodian is current while their key is pinned and they are a member who is neither owner nor administrator.** The release function tests all of it at the moment of release, and so does the list everyone sees. Making a key is refused to an owner or administrator. Cost: the rule holds per instant. A custodian raised to administrator stops being one at once, and resumes with the same key if lowered again. An administrator can make a custodian ineligible by raising them, which can stop recoveries until an owner lowers them. Any session of a custodian, an administrator's after a reset included, can ask for a release: it gets a sealed share it cannot open, and leaves a release row, an audit row and a mail.
15. **Recovery codes stay in escrow mode** [10]. Set-up is unchanged but for one more step.

**Who may refuse**

16. **A person who holds no shares may refuse escrow, and may put the question off.** That is everyone who set up before escrow was active, and everyone after escrow was turned off and on again (review). The prompt on the unlock page has "Join", "Refuse" and "Not now", and "Not now" unlocks with no share made, so they can export first. A person who sets up while escrow is active joins at set-up and is not offered a refusal: they were told before they wrote anything. A person who refused can join later from their settings. A person who joined has no way to withdraw, which the decisions do not ask for. Cost: the organization's coverage is partial, and the administrators' view shows the counts.
17. **When the custodians change, a person who joined is shown the new names at their next unlock, with "Continue" and "Not now".** "Continue" makes a fresh split to the current list and deletes their old shares. Until then their old shares stay with the custodians still current. Cost: a person who never unlocks again keeps a split to a list that may have shrunk below the threshold.

**A recovery**

18. **The recipient's one-time key is a non-extractable X25519 key in the browser's IndexedDB,** with a 16-character fingerprint that the member reads to the custodians and that each custodian's browser computes from the key it is about to seal to [11]. If Task 1's spike finds that the desktop window does not keep IndexedDB, the key is instead derived from a request code shown once, by the function that derives a custodian's. Cost: a person who clears their browser's storage opens a new request.
19. **A request lives 7 days. A person has one open request at a time and may open three in 24 hours. A custodian's answer is stored on the request until it closes, so a lost response is fetched again. Any successful unlock closes the open request:** as `completed` when as many answers were stored as the person's split needs, otherwise as `cancelled` [12]. A custodian is shown only the requests of people they hold a share of.
20. **A share that was released is replaced** (review). A custodian who answered has seen one share in the clear. The first release under a request marks the person's row, so their next unlock makes a fresh split, whichever request it was and however it ended. A completed recovery goes further (call 22). Cost: one more prompt after a request that a custodian answered.
21. **The custodian is shown the latest account events, whatever their age** [13]: an administrator's password reset, a passkey removal, a directory link, add or removal, when the account was made, and when the notes were last opened with the passphrase. An administrator who resets a password to pose as a member is the attack a custodian is there to stop. A function returns those dates only to a custodian who holds a share of that person. Cost: a custodian learns those dates for people who ask.
22. **A recovery ends in a key rotation** (review). By then `threshold` custodians have each seen a share of the old key in the clear, and a fresh split of the same key would not take that back. The person chooses a new passphrase, and the existing rotation makes a new data key, re-seals the notes, and makes new recovery codes and new shares. Cost: one re-encryption of the space per recovery.

**Leaving, rotating, turning it off**

23. **A person who has left cannot be recovered through the app, by two means.** *Decided by the owner, 2026-12-01.* The release function refuses unless the subject is a member at that moment. And both ways of leaving delete the person's shares and cancel their request after they commit, with a sweep at start-up for a deletion that failed. Cost: the deletion does not reach backups. A directory deactivation and reactivation ends escrow for that person until they unlock again, and for one who had already lost passphrase and codes, for good.
24. **A key rotation replaces the shares in the rotation's own transaction.** A stale share would rebuild a key that opens nothing. A person who joined cannot rotate without new shares while escrow is active for them, which would be a withdrawal by another name. When it is not active for them, the rotation deletes their shares. A person who holds no shares rotates as today, and a rotation never joins them.
25. **Turning escrow off deletes every share at the next start,** writes one `escrow.ended` row with the count, and shows each person who had joined a notice that says what deletion does not reach and offers a rotation [15].
26. **Standalone refuses `RECOVERY_MODE=escrow` at start** [17].
27. **Administrators see counts on the Members page, and names in the audit log** [18] (reworded by the owner's decision of 2026-12-03, after the build; it read "Administrators see counts only"): members, joined under the current list, joined under an older list, refused. The counts come from a database function, and an administrator can read no other person's escrow row. The audit log names who joined and who refused, as calls 8 and 10 give it, and the page says so beside Join and Refuse. Cost: an administrator can see who refused, and in a small organization the counts alone identify a person.

**The whole**

28. **One pull request,** from branch `phase-4-recovery`, as the owner asked for the identity plan. A push is made only when a check that runs in CI alone needs it.
29. **The guide is `deploy/RECOVERY.md`.** `deploy/README.md` gets the table rows and a pointer.

## Global Constraints

- **Settled, not to be reopened:** recovery is a per-deployment setting, the default is user-held recovery codes, and an organization may turn on escrow. Escrow is a key split between two or more named custodians, with every use logged and visible to the affected user. Custodians may never recover the space of someone who has left. A person who wrote notes before escrow was turned on may refuse it, and may export first. An administrator may not be a custodian. Purge stays by hand. Escrow never covers the vault. One organization, one replica.
- **The anti-goal:** no administrator reads a personal space through the app, an impersonated session, the database or a backup. No step of this plan gives one person, or the server, a key that opens another person's space. A session, however it was obtained, never makes a custodian and never opens a share.
- **A data key is in the clear only where it is today:** the browser during set-up, unlock, a passphrase change, a code replacement, a rotation and a recovery, and the server's memory while unlocked. A share is in the clear only in the browser of the custodian it was sealed to.
- **Versions.** `shamir-secret-sharing` exactly `0.0.4`, a dependency of `apps/web` only.
- **Every new table is in schema `app`, has forced row-level security and a policy, and its grants are listed in both `catalogSuite` callers.** The server reaches the database through `withUser` or `withSystem`.
- **Nothing secret in a log, an audit row or an error message:** no share, sealed or not, no custodian code, no key.
- **Never on the owner's Mac for this plan:** a container other than the test database `aios-test-pg`, `sudo`, opening `deploy/secrets/` or `deploy/.env`, touching the volumes `aios_*`.
- **Names in examples are generic:** `aios.example.com`, `example.com` addresses.
- **Every statement in `deploy/RECOVERY.md` says how it is known:** checked by a named test, read in a named file, inferred from a named page, or not run.
- **Every rule in `.claude/rules/server.md` and in phases 1 to 3's Global Constraints still holds.**

## Conventions for every task

- **Branch:** `phase-4-recovery`, which exists. `main` is protected: a pull request, the checks `check` and `browser`, signed commits. The owner merges by his word.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, see them pass, run the whole suite, commit. Stage only the files the task names.
- **Run commands:** `docker start aios-test-pg`, then `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/server test <pattern>` (and `@aios/core`, `@aios/web`), `pnpm turbo run typecheck`, `set -o pipefail; RTK_DISABLED=1 pnpm lint`, `KUBECONFIG=/dev/null node deploy/chart/check.mjs`. One suite at a time. Do not set `CI` locally.
- **A behaviour's test must fail when the behaviour is removed.** Remove it once and watch the test fail before the commit.
- **Test lists.** Each test is a name and the exact result it asserts. Server and core tests run on both engines unless the task says otherwise.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use.
- **Spikes** are recorded in `docs/superpowers/research/2026-11-28-multi-user-aios-research.md` under `### Recovery plan, Task <n>` with "Ran it". A spike's outcome that the task does not name is a stop: report before going on.
- **People in tests.** Names such as ann, cal, dee, eli and fay are people the test makes: `newMember(kit, "member")` in server tests, fresh for each test that opens a request, since a person may open three a day. After an administrator's reset, the test changes the password before any other call as that person.
- **Copy.** Sentences in quotation marks in a task are the exact text.
- **Fingerprints, everywhere.** `fingerprintOf(bytes, chars)` is SHA-256 of the bytes, read as a big-endian bit string, 5 bits per character from the left, in the alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. A key fingerprint is 26 characters with no separator. A request fingerprint is 16 characters shown as `XXXX-XXXX-XXXX-XXXX`. The fixed vector both sides test: the 32 bytes `00 01 ... 1f`, whose expected strings Task 1 computes once and Task 2 copies.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **An administrator resets a custodian's password and signs in as them.** They can make a new key. It is held as pending: the real custodian's key stays in use, nobody's shares change, and the old code still answers requests. Tasks 2 and 3.
2. **A custodian loses their code.** They make a new key and give its fingerprint to whoever deploys. Until the restart their old key stays named, and nobody can use it. People stay recoverable through the others when enough remain. Tasks 3 and 5.
3. **A person rotates their key after joining.** Their shares follow the new key. A recovery after the rotation opens the space. Tasks 3 and 6.
4. **A person leaves while their recovery request is open.** No further share is released, the request is cancelled and their shares are gone. Tasks 2 and 3.
5. **Someone with a reset password asks the custodians.** The custodian sees the reset on the request, the real person is mailed, and the notice cannot be dismissed from that session. A person whose only way in was the password is locked out by the reset and cannot cancel it themselves: the mail and the custodians' call are what stop it. Task 4.
6. **The person's browser storage is cleared between the request and the answers.** The page says the request cannot be finished here and offers a new one, which cancels the old. Tasks 4 and 6.
7. **Escrow is switched on for an organization that already has notes, with one custodian named.** That is refused at start: the settings need as many custodians as the threshold. With two named and one key not yet matching, nobody is prompted, the pages say escrow is not yet active, and set-up still works. Tasks 2, 3 and 5.

## Landing Order

```
1 → 2 → 3 → 4 → 5 → 6 → 7
```

One branch, one pull request. Tasks 1 and 2 are independent of each other. Tasks 3 and 4 must not land without Task 5: a server that takes shares with no page that tells the person is the thing the setting exists to prevent.

## File Structure

```
apps/web/src/crypto/keys.ts               exports ALPHABET and newCode
apps/web/src/crypto/escrow.ts             split, combine, seal, open, custodian key, fingerprints
apps/web/src/crypto/request-key.ts        the recipient's one-time key in IndexedDB
packages/core/src/config/config.ts        recovery: mode, threshold, custodians
packages/core/src/db/migrations/0009_escrow.ts   five tables, thirteen functions
packages/core/src/db/migrate.ts           `until`, for the upgrade test
packages/core/src/testing/suites.ts       rlsSuite skips a table the role cannot read
packages/core/src/keys/escrow.ts          the only callers of those functions; fingerprintOf
packages/core/src/audit/audit.ts          nine audit types
apps/server/src/escrow/state.ts           who the custodians are, the list hash, what a person sees
apps/server/src/escrow/startup.ts         makes the database match the settings
apps/server/src/http/routes/escrow.ts     /api/personal/escrow/*, /api/custodian/*, /api/admin/escrow
apps/server/src/http/routes/personal.ts   set-up and rotation carry shares; unlock closes a request
apps/server/src/http/routes/me.ts         escrowNotice, isCustodian
apps/server/src/auth/membership.ts, scim.ts   shares deleted when a person leaves
apps/server/src/standalone.ts             refuses escrow
apps/web/src/escrow.ts                    the client's calls
apps/web/src/copy.ts                      the three sentences, by what the person holds
apps/web/src/pages/Custodian.tsx          make a key; open requests
apps/web/src/pages/EscrowPrompt.tsx       join, refuse, not now
apps/web/src/pages/PersonalSetup.tsx, PersonalUnlock.tsx, PersonalSettings.tsx, Shell.tsx, Members.tsx, Audit.tsx
apps/web/e2e/escrow.spec.ts               the whole ceremony, in a project and server of its own
apps/desktop/e2e/escrow-crypto.spec.ts    the spike in the desktop window
deploy/RECOVERY.md                        the guide
deploy/chart/, deploy/compose.yaml        three env names
```

---

### Task 1: Shares and sealing in the browser

**Files:**
- Create: `apps/web/src/crypto/escrow.ts`, `escrow.test.ts`, `apps/web/src/crypto/request-key.ts`, `apps/web/e2e/escrow-crypto.spec.ts`, `apps/desktop/e2e/escrow-crypto.spec.ts`
- Modify: `apps/web/src/crypto/keys.ts`, `apps/web/package.json` and `pnpm-lock.yaml` (`shamir-secret-sharing` `0.0.4`), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `Bytes`, `canonicalCode`, `MalformedRecoveryCodeError` in `apps/web/src/crypto/keys.ts`; the research scripts `shamir.mjs`, `wrap.mjs` and `flow.mjs` in `docs/superpowers/research/phase-4/scripts/recovery/` as the model for each function; `apps/desktop/e2e/app.ts` for the desktop window.
- Produces, in `keys.ts`: `export const ALPHABET` (today a module constant) and `export function newCode(): string`, the generator lifted out of `newRecoveryCodes`, which then calls it. No behaviour changes.
- Produces, in `escrow.ts`:
  ```ts
  export class EscrowUnsupportedError extends Error {}   // this browser has no X25519
  export class ShareOpenError extends Error {}           // wrong key or wrong context
  export const SEALED_SHARE_BYTES = 93;
  /** HKDF-SHA-256 over the canonical code, salt the user id, info "aios custodian v1". */
  export function custodianKey(code: string, userId: string): Promise<{ privateKey: CryptoKey; publicKey: Bytes }>; // publicKey is 32 bytes; privateKey is not extractable
  export function splitKey(dek: Bytes, shares: number, threshold: number): Promise<Bytes[]>; // each 33 bytes
  export function combineShares(shares: Bytes[]): Promise<Bytes>;
  export function sealShare(share: Bytes, publicKey: Bytes, context: string): Promise<Bytes>; // 93 bytes
  export function openShare(sealed: Bytes, privateKey: CryptoKey, context: string): Promise<Bytes>; // throws ShareOpenError
  export const storedContext = (userId: string, custodianId: string) => `aios escrow share v1\n${userId}\n${custodianId}`;
  export const releaseContext = (requestId: string, custodianId: string) => `aios escrow release v1\n${requestId}\n${custodianId}`;
  export function fingerprintOf(bytes: Bytes, chars: number): Promise<string>; // "Conventions", no separator
  export const keyFingerprint = (publicKey: Bytes) => fingerprintOf(publicKey, 26);
  export function requestFingerprint(publicKey: Bytes): Promise<string>; // 16 characters as "XXXX-XXXX-XXXX-XXXX"
  ```
- Produces, in `request-key.ts`:
  ```ts
  /** Makes a non-extractable X25519 key pair, stores it under the request id, returns the public half. */
  export function newRequestKey(requestId: string): Promise<Bytes>;
  export function requestKey(requestId: string): Promise<CryptoKey | null>; // null when this browser does not hold it
  export function forgetRequestKey(requestId: string): Promise<void>;
  export const REQUEST_KEY_DB: string; // the IndexedDB database's name, for a test that deletes it
  ```

Decisions:
- `sealShare`: a one-time X25519 key pair, `deriveBits` with the recipient's key, HKDF-SHA-256 with the context as `info`, AES-256-GCM with a random 12-byte nonce and the context as associated data. Output: one-time public key, nonce, ciphertext with tag.
- `custodianKey` wraps the derived 32 bytes as a PKCS#8 X25519 private key and imports it twice, as `wrap.mjs:39-43` does: once extractable, to read `x` from its JWK, and once non-extractable for the `privateKey` it returns. A JWK export of a non-extractable key throws `InvalidAccessError` (ran it).
- `splitKey` refuses a `dek` that is not 32 bytes, a threshold under 2 and fewer shares than the threshold.
- `combineShares` does not know a wrong result from a right one: a share from another split gives 32 wrong bytes and no error (ran, `shamir.mjs`). The caller checks the result against the server's verifier, as every unlock does.
- **Spike first,** two specs that run plain WebCrypto and IndexedDB code through `page.evaluate`, with `flow.mjs`'s steps written inline, since neither harness can import a source module into a page: `apps/web/e2e/escrow-crypto.spec.ts` in Chromium, and `apps/desktop/e2e/escrow-crypto.spec.ts` at `app://aios`. Each derives an X25519 key from bytes, seals and opens 33 bytes, then stores a non-extractable key in IndexedDB, reloads, and opens something sealed to it. The desktop spec then quits the app, calls `launch` again on the same folder and opens it once more, because a request lasts 7 days. Expected: all pass in both. If X25519 fails in either, stop and report. If only the IndexedDB step fails in the desktop window, `newRequestKey` returns a request code as well, `requestKey` takes it, and the key is derived by `custodianKey`'s method with info `aios request v1` (call 18). Record which. Both specs stay as tests.
- **Spike second:** the Shamir library first-hand. Record `split`'s and `combine`'s signatures, the share length for a 32-byte secret, and what `combine` does with one share. Then find the Cure53 and Zellic reports that its README names, and record the commit each covered beside the 0.0.4 tarball's. If neither is found, record that, and Task 7's guide says the library's audits are its authors' statement only. A missing report does not stop the task. A share that is not 33 bytes does: `SEALED_SHARE_BYTES` and Task 2's length check rest on it.

Tests (`escrow.test.ts`, Node's WebCrypto, no database):
- `any two of three shares rebuild the key`: all three pairs.
- `one share is refused`: `combineShares` of one share rejects.
- `a share from another split rebuilds a wrong key with no error`: the result differs from both keys.
- `a sealed share is 93 bytes and opens with the custodian's key`.
- `a sealed share does not open under another context`: `ShareOpenError`.
- `a sealed share does not open with another custodian's key`: `ShareOpenError`.
- `the same code and user give the same key, and another user gives another`.
- `a custodian's private key cannot be exported`: `exportKey("jwk", privateKey)` rejects.
- `a mistyped code is refused before any key is derived`: `MalformedRecoveryCodeError`.
- `fingerprints of the fixed vector`: `keyFingerprint` and `requestFingerprint` of the bytes `00..1f` equal two strings written in the test, which match `/^[0-9A-HJKMNP-TV-Z]{26}$/` and `/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/`.
- The existing `keys.test.ts` still passes after `newCode` is lifted out.

- [ ] **Step 1:** Add the package. Run the second spike and record it. Write the tests. Run `pnpm --filter @aios/web test escrow`. Expected: fail, `./escrow` not found.
- [ ] **Step 2:** Implement `escrow.ts` and the two exports of `keys.ts`. Tests pass.
- [ ] **Step 3:** Write `request-key.ts` and the two spike specs. Run each. Record the first spike.
- [ ] **Step 4:** Remove the context from `sealShare`'s associated data once and see `does not open under another context` fail. Put it back. Whole web suite, typecheck, lint. Commit: "Split a key between custodians in the browser".

### Task 2: The settings, the tables and the functions

**Files:**
- Create: `packages/core/src/db/migrations/0009_escrow.ts`, `packages/core/src/keys/escrow.ts`, `escrow.test.ts`
- Modify: `packages/core/src/db/migrate.ts`, `packages/core/src/db/schema.ts` (if the tables are typed), `packages/core/src/testing/suites.ts`, `packages/core/src/config/config.ts`, `config.test.ts`, `packages/core/src/audit/audit.ts`, `packages/core/src/index.ts`, `packages/core/src/db/catalog.test.ts`, `apps/server/src/auth/auth.test.ts` (the second catalog list), `apps/server/src/standalone.ts`, `standalone.test.ts`, and every file that builds a `Config` literal (`apps/server/src/testing/kit.ts:91`, `packages/core/src/testing/engines.ts:15`; the typecheck names any other). In the same `engines.ts`, `stubAuthTables` (`:231-238`) gains `role text`, `banned boolean` and `"createdAt" timestamptz default now()` on `auth."user"`: the server's real table has them and the new functions read them

**Interfaces:**
- Consumes: `withUser`, `withSystem`, `Tx`, `pepperWrap`, `pepperUnwrap`, `ConfigError`, the `AUTH_PASSKEYS` pattern in `config.ts`, `0006_purge_personal.ts` as the model for a definer function, and the personal lock `pg_advisory_xact_lock(7301016, hashtext(<userId>))`.
- Produces, in `Config`: `recovery: { mode: "codes" | "escrow"; modeSet: boolean; threshold: number; custodians: { userId: string; fingerprint: string }[] }`, where `modeSet` is false when `RECOVERY_MODE` was absent. Settings `RECOVERY_MODE`, `RECOVERY_THRESHOLD`, `RECOVERY_CUSTODIANS` (entries `<userId>:<fingerprint>`, separated by commas or spaces).
- Produces, in `migrate.ts`: `migrate(config, opts)` gains `opts.until?: string`, which applies migrations up to and including that name.
- Produces, in `audit.ts`: the nine types of call 10.
- Produces, in `keys/escrow.ts`, exported from `@aios/core`:
  ```ts
  export class EscrowNotAllowedError extends Error {}    // errcode AIO03
  export class EscrowRequestClosedError extends Error {} // errcode AIO04: not open, expired, or the subject is no longer a member
  export class EscrowTooManyRequestsError extends Error {} // errcode AIO05
  export function fingerprintOf(bytes: Buffer, chars: number): string; // "Conventions"
  export type Custodian = { userId: string; publicKey: Buffer | null; pendingKey: Buffer | null; enrolledAt: Date; pinned: boolean }; // publicKey is the key in use
  export type EscrowMember = { decision: "accepted" | "refused" | "ended"; listHash: string | null; threshold: number | null; shares: number; decidedAt: Date; endedAt: Date | null; endedSeenAt: Date | null };
  export type EscrowRequest = { id: string; userId: string; recipientKey: Buffer; openedAt: Date; expiresAt: Date; status: "open" | "completed" | "cancelled"; closedAt: Date | null; seenAt: Date | null };
  export type EscrowRelease = { requestId: string; custodianId: string; releasedAt: Date; resealed: Buffer | null };

  export function listCustodians(trx: Tx): Promise<Custodian[]>; // every row in the system context; for a person, the pinned rows and their own
  /** Stores the caller's new key as pending. Nothing in use changes. At most three a day, or EscrowTooManyRequestsError. */
  export function enrolCustodian(trx: Tx, userId: string, publicKey: Buffer): Promise<void>;
  export function escrowMember(trx: Tx, userId: string): Promise<EscrowMember | null>;
  /** Replaces every share of the caller, and records "accepted" with this hash and threshold. */
  export function setShares(trx: Tx, pepper: Buffer, userId: string, input: { listHash: string; threshold: number; shares: { custodianId: string; sealed: Buffer }[] }): Promise<void>;
  /** "refused": the caller, who must hold no shares. "stale": the caller; deletes their shares, nulls the hash, keeps the decision. "left": the system context, for a person who is not a member; deletes shares and row and cancels their open request. */
  export function clearShares(trx: Tx, userId: string, how: "refused" | "stale" | "left"): Promise<void>;
  /** System context. Idempotent. `named`: every id in the settings. `promote`: ids whose pending key the settings name. `pinned`: ids whose key in use, after the promotions, the settings name. */
  export function sweepEscrow(trx: Tx, input: { mode: "codes" | "escrow"; named: string[]; promote: string[]; pinned: string[] }): Promise<{ removed: string[]; promoted: string[]; sharesEnded: number }>;
  /** How many of the caller's shares are sealed to a custodian who is current now. */
  export function usableShares(trx: Tx, userId: string): Promise<number>;
  export function openRequest(trx: Tx, userId: string, id: string, recipientKey: Buffer): Promise<EscrowRequest>;
  export function myRequests(trx: Tx, userId: string): Promise<(EscrowRequest & { releases: EscrowRelease[] })[]>; // newest first: every request that had a release, and the newest 20 of the rest
  export function openRequestsFor(trx: Tx, custodianId: string): Promise<(EscrowRequest & { released: boolean })[]>;
  /** Returns the browser-sealed share with the pepper layer removed. `first` is false when this custodian had already released under this request. */
  export function releaseShare(trx: Tx, pepper: Buffer, requestId: string, custodianId: string): Promise<{ sealed: Buffer; subjectId: string; recipientKey: Buffer; first: boolean }>;
  /** False when the caller has no release row under an open request. */
  export function storeResealed(trx: Tx, requestId: string, custodianId: string, resealed: Buffer): Promise<boolean>;
  export function requestContext(trx: Tx, requestId: string): Promise<{ type: string; at: Date }[]>;
  export function closeRequest(trx: Tx, userId: string): Promise<"completed" | "cancelled" | null>;
  export function markSeen(trx: Tx, userId: string): Promise<void>;
  /** True while a release about the person is under 30 days old, or a request about them has no `seen_at`, or an escrow ended after they last saw that it had. */
  export function hasEscrowNotice(trx: Tx, userId: string): Promise<boolean>;
  export function escrowCounts(trx: Tx, listHash: string | null): Promise<{ members: number; current: number; older: number; refused: number }>; // owner or admin, else EscrowNotAllowedError
  ```

Decisions:
- `config.ts`: with `RECOVERY_MODE=escrow`, each of these throws a `ConfigError` that names the variable only: fewer custodians than the threshold, more than 10, a user id named twice, an entry without one `:`, a fingerprint that is not 26 characters of the alphabet. With `codes`, the other two settings are checked for shape and otherwise ignored.
- `standalone.ts`: after the engine check, `config.recovery.mode !== "codes"` throws `ConfigError("Standalone has no custodians: RECOVERY_MODE must be codes")`.
- `suites.ts`: the `appTables` query of `rlsSuite` gains `and has_table_privilege('aios_app', c.oid, 'SELECT')`, with one comment line: a table the role cannot read is covered by `the application role cannot read a share`.
- The migration, as `aios_owner`. Every table has forced row-level security. **`aios_app` is granted SELECT on four tables and nothing on `escrow_shares`.** `me` is `(select app.current_user_id())`.

  | Table | Columns | Read policy |
  |---|---|---|
  | `escrow_custodians` | `user_id text primary key`, `public_key bytea` (32 bytes, the key in use, null until one is promoted), `pending_key bytea` (32 bytes or null), `enrolled_at timestamptz default now()`, `enrol_times timestamptz[] default '{}'`, `pinned boolean default false` | a member reads the pinned rows and their own row; the system context (`app.current_user_id() is null`) reads all |
  | `escrow_members` | `user_id text primary key references app.user_keys on delete cascade`, `decision text` (`accepted`, `refused`, `ended`), `list_hash text`, `threshold int`, `shares int default 0`, `decided_at`, `ended_at`, `ended_seen_at` | own row only |
  | `escrow_shares` | `user_id text references app.user_keys on delete cascade`, `custodian_id text references app.escrow_custodians on delete cascade`, `sealed bytea`, primary key both | one policy `using (false)` |
  | `escrow_requests` | `id uuid primary key`, `user_id text references app.user_keys on delete cascade`, `recipient_key bytea` (32 bytes), `opened_at timestamptz default now()`, `expires_at`, `status text` (`open`, `completed`, `cancelled`), `closed_at`, `seen_at`; a unique index on `user_id` where `status = 'open'` | own rows |
  | `escrow_releases` | `request_id uuid references app.escrow_requests on delete cascade`, `custodian_id text`, `released_at timestamptz default now()`, `resealed bytea`, primary key both | the custodian's own rows, or rows whose request is the reader's |

- Thirteen functions, each plpgsql, `security definer set search_path = ''`, execute revoked from `public` and granted to `aios_app`. "Current custodian" below means: a row in `escrow_custodians` with `pinned` and a key in use, an `auth.member` row, roles holding neither `owner` nor `admin`, and an `auth."user"` row whose `role` is not `admin` and that is not banned. Every function that reads or changes a person's shares, requests or releases takes that person's personal lock first, the caller's own for the functions that act on the caller.
  - `app.escrow_enrol(p_key bytea) returns void`: the caller must be a member who is neither owner nor admin (`AIO03`). Inserts their row if there is none and sets `pending_key`. It touches no key in use, no `pinned` and no share. It keeps the times of the caller's calls in the last 24 hours in a column `enrol_times timestamptz[]` and refuses a fourth (`AIO05`).
  - `app.escrow_set_shares(p_list_hash text, p_threshold int, p_custodians text[], p_sealed bytea[]) returns void`: the caller must have a `user_keys` row. Refuses (`AIO03`) a custodian id that is the caller's, appears twice or is not a current custodian, arrays of different lengths, a `p_threshold` under 2, and fewer shares than `p_threshold`. Deletes the caller's shares, inserts the new ones, and upserts `escrow_members` to `accepted` with the hash, the threshold, the count and `ended_at` null.
  - `app.escrow_clear(p_user text, p_how text) returns void`: as its TypeScript caller documents. `refused` raises `AIO03` when the caller's `shares` is above 0. `left` needs the system context and no `auth.member` row for `p_user`, and sets that person's open request to `cancelled`.
  - `app.escrow_sweep(p_mode text, p_named text[], p_promote text[], p_pinned text[]) returns jsonb`: system context only. For each id in `p_promote` with a pending key: deletes the shares sealed to that custodian, moves `pending_key` to `public_key` and nulls `pending_key`. Sets `pinned` on each row to whether its id is in `p_pinned`. For each row whose id is not in `p_named`: deletes its shares and the row, and returns the id as removed. A row that is named and not pinned keeps its shares. Recounts every `shares`. Does for every user with no `auth.member` row what `left` does. When `p_mode` is `codes`: deletes every share, and each `accepted` row becomes `ended` with hash null, `shares` 0 and `ended_at` now. Returns `{ "removed": [...], "promoted": [...], "sharesEnded": n }`.
  - `app.escrow_usable_shares() returns int`: the count of the caller's shares whose custodian is current.
  - `app.escrow_open_request(p_id uuid, p_key bytea) returns app.escrow_requests`: the caller's usable shares must be at least their stored `threshold` (`AIO03`). At most three requests opened by the caller in the last 24 hours (`AIO05`). Cancels the caller's open request, nulling its `resealed` rows, and inserts the new one with `expires_at` 7 days on.
  - `app.escrow_open_requests() returns table (id uuid, user_id text, recipient_key bytea, opened_at timestamptz, expires_at timestamptz, released boolean)`: for a current custodian, the open, unexpired requests of people they hold a share of. For anyone else, no rows.
  - `app.escrow_release(p_request uuid) returns table (sealed bytea, subject text, recipient_key bytea, first boolean)`: the caller must be a current custodian (`AIO03`). The request must be `open`, unexpired, not the caller's own, and its subject must have an `auth.member` row (`AIO04`). A share for (subject, caller) must exist (`AIO03`). Inserts the `escrow_releases` row, or leaves the one that exists. On a first release it sets the subject's `list_hash` to null (call 20).
  - `app.escrow_store_resealed(p_request uuid, p_resealed bytea) returns boolean`: one `update` of the caller's release row, joined to the request being open. 93 bytes, or `AIO03`.
  - `app.escrow_close_request() returns text`: closes the caller's open request, if any: `completed` when the count of its rows with `resealed` set is at least the caller's stored `threshold`, else `cancelled`. Nulls every `resealed` under it.
  - `app.escrow_seen() returns void`: sets `seen_at` to now on the caller's requests, and `ended_seen_at` to now where `ended_at` is set.
  - `app.escrow_context(p_request uuid) returns table (type text, at timestamptz)`: for a current custodian who holds a share of the subject of an open, unexpired request: the newest `audit_log` row about that subject for each of `admin.password-reset`, `passkey.removed`, `directory.linked`, `directory.added`, `directory.removed` and `personal.unlocked`, and one row `account.created` from `auth."user"."createdAt"`. For anyone else, no rows.
  - `app.escrow_counts(p_list_hash text) returns table (members int, current int, older int, refused int)`: for an owner or admin (`AIO03` otherwise): the count of `auth.member` rows, of `accepted` rows with shares whose hash is `p_list_hash`, of `accepted` rows with shares and another hash, and of `refused` rows.
- `setShares` wraps each `sealed` with `pepperWrap(pepper, "escrow_shares\n<userId>\n<custodianId>", sealed)` before the call, and `releaseShare` unwraps with the same context. `setShares` refuses a `sealed` that is not 93 bytes.
- Ids for requests come from the caller (`randomUUID()`).
- **Spike first:** write the tables and `app.escrow_release` alone, on PGlite and PostgreSQL, and show three things as `aios_app`: `select * from app.escrow_shares` is refused for lack of privilege, a release with no open request raises `AIO04`, and a release returns the share and leaves a release row that the same transaction reads back. If PGlite refuses any statement, stop and report.

Tests:
- `config.test.ts`: `recovery defaults to codes with a threshold of 2`. `escrow needs as many custodians as the threshold`. `a custodian named twice is refused`. `a fingerprint of the wrong length is refused`. `a threshold of 1 is refused`. Each failure's message holds the variable's name and no value.
- `standalone.test.ts`: `standalone refuses escrow`.
- `catalog.test.ts` and `auth.test.ts`: the lists gain SELECT on the four tables and the thirteen function names. `catalogSuite` and `rlsSuite` pass on both engines.
- `escrow.test.ts`, with members ann (the subject), cal, dee and eli (custodians, pinned by a `sweepEscrow` in the test's set-up), fay (a member) and an administrator:
  - `fingerprintOf matches the browser's`: the fixed vector of "Conventions" gives the two strings Task 1's test holds.
  - `the application role cannot read a share`: a raw `select` on `app.escrow_shares` as `aios_app` throws.
  - `the application role cannot write the record`: as `aios_app`, an `update` of `escrow_requests` (status, `expires_at`), of `escrow_releases` (`released_at`), of `escrow_members` (`decision`) and of `escrow_custodians` (`pinned`, `public_key`) each throw for lack of privilege.
  - `an administrator reads nobody else's escrow row`: a raw select on `escrow_members` as the administrator returns only their own.
  - `an administrator cannot make a custodian key`: `EscrowNotAllowedError`.
  - `a key nobody pinned takes no share`: fay enrols, and ann's `setShares` naming fay throws `EscrowNotAllowedError`. `fay's unpinned row is read by fay and by nobody else`.
  - `a new key is pending and changes nothing in use`: cal enrols again: `publicKey` and `pinned` are unchanged, ann's `shares` stays 3, and cal's release under an open request still returns ann's share.
  - `a sweep that names the pending key puts it into use and deletes the old shares`: ann's `shares` drops to 2, and `promoted` holds cal.
  - `a fourth new key in a day is refused`: `EscrowTooManyRequestsError`.
  - `a named custodian whose key is not pinned keeps their shares, and one no longer named loses them`: a sweep with cal in `named` and not in `pinned` leaves ann's `shares` at 3 and `usableShares(ann)` at 2. A sweep without cal in `named` leaves 2 and 2, and `removed` holds cal.
  - `the system context reads every custodian row`: `listCustodians` in `withSystem` returns the pinned and the unpinned.
  - `shares are stored under the pepper`: read as the owner role, the stored bytes are not the bytes given and are 121 long.
  - `setting shares twice leaves only the second set`. `fewer shares than the threshold are refused`. `a custodian named twice and a threshold of 1 are refused`.
  - `a person cannot seal a share to themselves`: cal naming cal: `EscrowNotAllowedError`.
  - `a release returns the sealed share and leaves a record`: the bytes equal what ann gave, `first` is true, and `myRequests(ann)` shows one release by cal.
  - `a second release by the same custodian returns the same share, adds no row and is not first`.
  - `a release needs an open request`: with none, with a cancelled one and with one whose `expires_at` is past (set as the owner role): `EscrowRequestClosedError`.
  - `a custodian cannot release under their own request`.
  - `a custodian who became an administrator cannot release, and can again when lowered`.
  - `no share is released for a person who has left`: ann's `auth.member` row is deleted: `EscrowRequestClosedError`.
  - `opening a second request cancels the first and clears its answers`. `a fourth request in a day is refused`: `EscrowTooManyRequestsError`.
  - `a person with too few usable shares cannot open a request`: with none, and with two shares of which one custodian is unpinned.
  - `an answer is stored only after a release`: `storeResealed` is false with no release row, true after one.
  - `closing completes with two stored answers and cancels with one, or with two releases and no answer`.
  - `a first release marks the person for a fresh split, whatever happens to the request`: cal releases under request 1, ann opens request 2 and closes it: `listHash` is null, `shares` unchanged.
  - `a release returns the recipient's key of that request`.
  - `a person reads the releases about them and nobody else's`: ann sees hers, fay sees none, the administrator sees none.
  - `a custodian sees only the requests of people they hold a share of`: eli, pinned after ann's split, has an empty list, and dee's holds ann's.
  - `refusing is refused while the person holds shares, and allowed after escrow ended`. `clearing as stale deletes the shares and keeps the decision accepted`. `clearing as left is refused while the person is a member, and cancels their open request once they are not`.
  - `the sweep with codes ends every share and marks who had joined as ended`. `the sweep run twice changes nothing the second time`. `an escrow that ends a second time raises its notice again`.
  - `the notice is on for a new request and off after seen`. `after a release, seen does not turn the notice off`. `31 days after the last release the notice is off` (`vi.setSystemTime`). `twenty-one later requests do not drop a request that had a release from the list`.
  - `the counts are four numbers, and a plain member is refused them`.
  - `a purge takes the escrow rows with it`: after `purgePersonalSpace`, no row of any escrow table names ann.
  - `the context shows a reset 40 days old and the last unlock to a current custodian who holds a share, and nothing to anyone else or once the request is closed`: the old row is written under `vi.setSystemTime`, since `appendAudit` stamps the current time.
  - `the migration runs on a database that already holds notes and keys`: its own database from `createTestDatabase` and `openDatabase`, not `forEachEngine`, which always migrates fully. `migrate` with `until: "0008_revision_client"`, set up two users with notes, `migrate` again, and both users still unlock.

- [ ] **Step 1:** The spike. Record it.
- [ ] **Step 2:** Write the config and standalone tests. Run `@aios/core test config`. Expected: fail, `recovery` is undefined. Implement. Pass.
- [ ] **Step 3:** Write `escrow.test.ts`, the catalog lists and the `suites.ts` line. Expected: fail, `./escrow` not found. Write the rest of the migration, `until`, and `keys/escrow.ts`. Pass on both engines.
- [ ] **Step 4:** Remove one behaviour at a time (the membership test in `escrow_release`, its current-custodian test, its own-request test, the pin test in `escrow_set_shares`, the fingerprint-named promotion in `escrow_sweep` by promoting every pending key, the mark on a first release, the pepper wrap, the insert of the release row) and see the matching test fail. Put each back. Whole suite, typecheck, lint. Commit: "Keep custodians' shares where the application cannot read them".

### Task 3: Custodians, joining, refusing and leaving on the server

**Files:**
- Create: `apps/server/src/escrow/state.ts`, `startup.ts`, `apps/server/src/http/routes/escrow.ts`, `escrow.test.ts`
- Modify: `apps/server/src/http/app.ts` (mount), `apps/server/src/main.ts` (start-up), `apps/server/src/http/routes/personal.ts`, `apps/server/src/http/routes/me.ts`, `apps/server/src/auth/membership.ts`, `apps/server/src/auth/scim.ts`, `apps/server/src/http/errors.ts`

**Interfaces:**
- Consumes: everything Task 2 produces; `ServerDeps` (`config`, `db`, `audit`, `log`, `auth`, `mail`, `keyBus`); `audited` in `routes/personal.ts:214`; `requireFreshSession`, `requireAdmin`; the set-up and rotate handlers in `routes/personal.ts:280-329`; `removeMember` (`membership.ts:73`); `scimHandler` (`scim.ts:247-283`); for names, `(await deps.auth.$context).adapter.findMany({ model: "user", where: [{ field: "id", value: ids, operator: "in" }] })`, the shape `routes/me.ts:16-19` uses.
- Produces, in `state.ts`:
  ```ts
  export type CustodianView = { userId: string; name: string; email: string; keyFingerprint: string };
  export type EscrowView = {
    mode: "codes" | "escrow"; threshold: number;
    active: boolean;                                // for this caller: mode is escrow and `keys` holds at least `threshold` entries
    custodians: CustodianView[];                    // the current custodians, in the settings' order
    keys: { userId: string; publicKey: string }[];  // base64, the current custodians other than the caller
    listHash: string | null;                        // null unless active
    me: { decision: "accepted" | "refused" | "ended" | null; current: boolean; shares: number; usable: number; threshold: number | null; ended: string | null };
  };
  export function escrowView(deps: ServerDeps, userId: string): Promise<EscrowView>;
  /** SHA-256, hex, over the threshold and the sorted "<userId>:<base64 key>" lines of every current custodian, the caller included, so one deployment state has one hash. */
  export function listHashOf(threshold: number, custodians: { userId: string; publicKey: string }[]): string;
  ```
- Produces, in `startup.ts`: `export function syncEscrow(deps: ServerDeps): Promise<void>`, called from `main.ts` after migrations and before `serve`.
- Produces, on `GET /api/me`: `isCustodian: boolean`, true for a current custodian.
- Produces, routes, all behind the secure-origin check and `requireFreshSession`:

  | Route | Body | Answers |
  |---|---|---|
  | GET `/api/personal/escrow` | | `EscrowView`, plus `requests` from `myRequests` with each custodian's name |
  | POST `/api/personal/escrow/join` | `{ dek, listHash, shares: [{ custodianId, sealed }] }` | 204. `confirmKey` on `dek` first. 409 `ESCROW_NOT_ACTIVE`. 409 `ESCROW_LIST_CHANGED` when `listHash` is not the current one. 422 unless there is exactly one share per entry of the caller's `keys` |
  | POST `/api/personal/escrow/refuse` | | 204. 409 `ESCROW_ALREADY_JOINED` for a person who holds shares |
  | GET `/api/custodian/key` | | `{ userId, keyFingerprint: string or null, pendingFingerprint: string or null, current: boolean, eligible: boolean }` |
  | POST `/api/custodian/key` | `{ publicKey }` | 204. 403 `ADMIN_CUSTODIAN` for an owner or administrator. 429 on the fourth in a day |
  | GET `/api/admin/escrow` | | `{ members, current, older, refused }`, counts only, behind `requireAdmin` |

- Changes, in `routes/personal.ts`: `POST /api/personal/setup` and `POST /api/personal/rotate` accept optional `escrow: { listHash, shares }`, and call `setShares` inside the handler's `audited` transaction, after `saveUserKey` or `rotateUserKey`. Both check the list hash and one share per entry of the caller's `keys`, as `join` does. Rotation, which holds the key, runs `confirmKey` as today. Set-up has no key on the server and checks nothing more. Set-up answers 422 `ESCROW_REQUIRED` when escrow is active for the caller and the body has none, and with shares it writes `escrow.joined` beside `personal.setup` and still answers 204. A rotation with none answers 422 `ESCROW_REQUIRED` when escrow is active for the caller and their decision is `accepted`. Otherwise it calls `clearShares(trx, userId, "stale")` in the same transaction. Shares sent by a person whose decision is not `accepted` are refused with 409 `ESCROW_NOT_JOINED`: a rotation never joins anyone.
- Produces, in `errors.ts`: `EscrowNotAllowedError` and `EscrowRequestClosedError` map to 404 `NOT_FOUND`, and `EscrowTooManyRequestsError` to 429 `TOO_MANY_REQUESTS`, unless a route catches them first.

Decisions:
- **A current custodian, in TypeScript:** everything the database's test asks (pinned, a key in use, a member, neither owner nor administrator by either role field, not banned), and one thing more that only the server can check: `fingerprintOf(publicKey, 26)` equals the fingerprint the settings name for that id. `state.ts` applies it in `escrowView`, `listHashOf`'s input, `join`, set-up, rotation, `GET /api/me` and the release route of Task 4. `pinned` in the database is a cache of it.
- `active` and `listHash` are per caller, as the type says. `me.current` is: decision `accepted`, `usable` at least `me.threshold`, and the stored hash equals `listHash`. `me.usable` is `usableShares`.
- Every route and `state.ts` read `deps.config.recovery` on each request, never once at mount, so a test can change it.
- `join` passes `config.recovery.threshold` to `setShares`. It is audited `escrow.joined` with `data: { custodians: <count> }`. `refuse` is audited `escrow.refused`. `POST /api/custodian/key` is audited `escrow.custodian-enrolled`, and where `deps.mail` is set the person is mailed: subject "A custodian key was made for your account", text "If this was not you, tell whoever runs this server. The key is not used until they name it, and your present key keeps working." Each audit row rides `audited`.
- `syncEscrow`, in `withSystem`: when `config.recovery.modeSet` is false and any `escrow_members` row has shares, it throws `ConfigError("RECOVERY_MODE is not set, and this database holds custodians' shares. Set it to escrow, or to codes to delete them.")`. Otherwise it reads `listCustodians` and builds `named` (every id in the settings), `promote` (ids whose pending key has the named fingerprint) and `pinned` (ids whose key in use, or pending key about to be promoted, has it). It calls `sweepEscrow`, writes `escrow.custodian-removed` for each id in `removed`, `escrow.custodian-enrolled` with `data: { promoted: true }` for each in `promoted`, and one `escrow.ended` with `data: { count }` when `sharesEnded` is above 0. It logs one line for each named entry that matches no key, by its position in the list.
- Leaving: `removeMember` calls `clearShares(trx, userId, "left")` in `withSystem` after `auth.api.removeMember` returns. `scimHandler` does the same inside `if (response.ok)`, for each user its store marks as removed, and its `deps` gains `db`. A failure of either is logged and does not fail the removal: `escrow_release` already refuses, and the next start sweeps.
- A custodian who leaves keeps their key row while the settings name them. They cannot sign in, and `escrow_release` needs a member. If they return, by an administrator's or the directory's act, they are a custodian again while the settings still name their key. The guide says to take a leaver out of the settings.

Tests (`escrow.test.ts`, through the app, both engines, with `RECOVERY_MODE=escrow`, threshold 2, and a helper `named(...people)` that sets the settings from each person's stored key and runs `syncEscrow`):
- `a key nobody named makes no custodian`: cal makes a key. `GET /api/custodian/key` shows a pending fingerprint and `current: false`, ann's view has no custodians, and `/api/me` for cal has `isCustodian: false`.
- `escrow is active for a member once two named keys match`: after `named(cal, dee)`, ann's view has `active: true`, two `keys` and a `listHash`.
- `with exactly threshold custodians, a custodian sets up with codes only and is not prompted`: after `named(cal, dee)`, cal's view has `active: false` and one key, and cal's set-up with no `escrow` answers 204.
- `a custodian and a plain member see the same list hash, and a custodian's keys leave their own out`: after `named(cal, dee, eli)`.
- `a named key with the wrong fingerprint is not used, and deletes nothing`: ann joins under `named(cal, dee, eli)`. The settings then name eli with dee's fingerprint: eli is not in the view, ann's `shares` is 3 and `usable` 2.
- `a key changed in the database while pinned is not offered and releases nothing`: as the owner role, cal's `public_key` is replaced and `pinned` left true. Ann's view drops cal, a join naming cal is refused, and `/api/me` for cal has `isCustodian: false`.
- `the application role cannot pin anyone by calling the sweep`: as `aios_app` with no user set, a sweep that pins fay leaves fay out of every view.
- `an administrator who signs in as a custodian changes nothing`: after `named(cal, dee)` and ann's join, the administrator resets cal's password, signs in as cal, changes the password and posts a new key. Cal is still current on the old key, ann's `shares` is unchanged, and a second `syncEscrow` with the same settings changes nothing.
- `a pending key comes into use when the settings name it`: the settings name cal's new fingerprint, `syncEscrow` runs: one `escrow.custodian-enrolled` row with `promoted`, and ann's `current` is false.
- `an administrator cannot make a key`: 403 `ADMIN_CUSTODIAN`. `a custodian raised to administrator leaves the list`.
- `making a key mails the person`: with `withMail`, one message to cal's address.
- `joining needs the right key`: a wrong `dek` answers as a wrong unlock does, and `shares` stays 0.
- `joining under an old list is refused`: `named(cal, dee, eli)` between the view and the join: 409 `ESCROW_LIST_CHANGED`.
- `joining needs a share for every custodian offered`: two keys offered and one share sent: 422.
- `set-up while escrow is active needs shares`: 422 `ESCROW_REQUIRED`. With them, 204, `decision: "accepted"`, `current: true`, and an `escrow.joined` row.
- `set-up before escrow is active makes codes only`: 204 with no `escrow`, and `decision: null`.
- `a person who holds no shares may refuse, and one who holds shares may not`.
- `a rotation carries new shares`: after it, `releaseShare` for cal returns the new share.
- `a person who joined cannot rotate without shares while escrow is active`: 422 `ESCROW_REQUIRED`, and the key is unchanged.
- `a rotation by a person who refused takes no shares`: with `escrow` in the body, 409 `ESCROW_NOT_JOINED`. Without, 204 and `decision` still `refused`.
- `a rotation while escrow is not active for the person deletes their shares`: `shares` 0, decision still `accepted`.
- `a removed member's shares are deleted and their request is cancelled`. `a person the directory deactivates loses their shares`.
- `a restart without a custodian removes them, deletes their shares, and asks everyone again`: one `escrow.custodian-removed` row, and ann's `current` is false.
- `a restart with the mode unset is refused while shares exist`: `syncEscrow` throws, and ann's `shares` is unchanged. With no shares it runs.
- `a restart with codes ends escrow, says so to each person who had joined, and lets them refuse when it returns`: one `escrow.ended` row with the count, ann's `decision` is `ended` and `me.ended` a date. After `named(cal, dee)` under `escrow` again, ann's refuse answers 204.
- `the administrators' counts name nobody`: the body's keys are exactly `members`, `current`, `older`, `refused`, and a custodian who joined counts as `current`.
- `an impersonated session reaches none of these routes`: 401.

- [ ] **Step 1:** Write the tests. Run `@aios/server test escrow`. Expected: fail, 404 on `/api/personal/escrow`.
- [ ] **Step 2:** Implement `state.ts`, the routes, the two handler changes and the error mapping. Pass.
- [ ] **Step 3:** Implement `syncEscrow` and the two leaving paths. Pass.
- [ ] **Step 4:** Remove one behaviour at a time (the `confirmKey` in `join`, the list-hash check, the share-per-custodian check, the fingerprint comparison in `syncEscrow`, the fingerprint comparison in `state.ts`, the unset-mode refusal, the refusal of a joined person's rotation without shares, the clear in `removeMember`, the clear in `scimHandler`, the clear in a rotation) and see the matching test fail. Put each back. Whole suite, typecheck, lint. Commit: "Name custodians by their keys, and join, refuse and leave escrow".

### Task 4: A recovery on the server

**Files:**
- Modify: `apps/server/src/http/routes/escrow.ts`, `escrow.test.ts`, `apps/server/src/http/routes/personal.ts` (the unlock handler), `apps/server/src/http/routes/me.ts`

**Interfaces:**
- Consumes: from `@aios/core`, with the signatures of Task 2: `openRequest`, `openRequestsFor`, `releaseShare` (returns `{ sealed, subjectId, recipientKey, first }`), `listCustodians` and `fingerprintOf`, `storeResealed` (returns `boolean`), `requestContext`, `closeRequest`, `myRequests`, `markSeen`, `hasEscrowNotice`, `escrowMember`, and the three error classes, which `errors.ts` already maps (404, 404, 429). `deps.mail`; `deps.unlock.has(caller)` for "this session is unlocked"; the unlock handler at `routes/personal.ts:391-412`.
- Produces, routes, behind the secure-origin check and `requireFreshSession`:

  | Route | Body | Answers |
  |---|---|---|
  | POST `/api/personal/escrow/requests` | `{ id, recipientKey }` | 201 `{ id, expiresAt }`. 409 `ESCROW_TOO_FEW` when the caller's usable shares are fewer than their threshold. 429 on the fourth in a day |
  | GET `/api/personal/escrow/requests/open` | | the caller's open request with `releases: [{ custodianId, name, releasedAt, resealed }]`, or 404 |
  | POST `/api/personal/escrow/seen` | | 204. 409 `LOCKED` unless this session is unlocked |
  | GET `/api/custodian/requests` | | `[{ id, userId, name, email, openedAt, expiresAt, recipientKey, context: [{ type, at }], released }]` |
  | POST `/api/custodian/requests/:id/release` | | `{ sealed, recipientKey, subjectId }`, base64. 404 for a refusal of either kind |
  | PUT `/api/custodian/requests/:id/release` | `{ resealed }` | 204. 404 when `storeResealed` is false. 422 unless 93 bytes |

- Produces, on `GET /api/me`: `escrowNotice: boolean`, from `hasEscrowNotice`.

Decisions:
- The custodian's page computes the request's fingerprint from `recipientKey` itself. The server sends no fingerprint.
- `POST .../release` first checks that the caller's stored key has the fingerprint the settings name for them, by Task 3's rule, and answers 404 if not. Opening a request is audited `escrow.requested`. `POST .../release` then runs `releaseShare`, and when `first`, `appendAudit` of `escrow.released` with `subjectId` the subject and `actorId` the custodian, in one `withUser` transaction, and answers after the commit.
- The unlock handler calls `closeRequest(trx, userId)` in its transaction and appends `escrow.completed` or `escrow.cancelled` when it closed one.
- Mail, where `deps.mail` is set, to the subject's address: on a request, subject "A recovery of your personal space was requested", and on each first release, "A custodian released a share of your personal space". The text names the time, and for a release the custodian's name, and says: "If this was not you, tell the custodians and an owner now. If you can still open your personal space with your passphrase, opening it cancels the request." A failed send is logged without the address and changes nothing else.

Tests (`escrow.test.ts`, ann joined with cal, dee and eli):
- `a request is listed to the custodians who hold a share, with the recipient's key`: the three see it, and fay's list is empty.
- `a person with too few usable shares cannot ask`: 409 `ESCROW_TOO_FEW`.
- `a release returns the share sealed to that custodian and records it`: the bytes are the ones ann sent for cal, one `escrow.released` audit row with `actorId` cal and `subjectId` ann, and ann's open request shows cal's name.
- `a release fetched twice is audited once`.
- `the answer is stored on the request and can be fetched again`: after the PUT, two GETs by ann return the same `resealed`.
- `a custodian cannot store an answer without releasing first`: 404.
- `the custodian sees an administrator's reset from 40 days ago on the request`: `context` holds `admin.password-reset`.
- `opening with the passphrase cancels an open request`: unlock, then `escrow.cancelled`, cal's next release is 404, and the stored answers are gone.
- `an unlock after two stored answers completes the request`: `escrow.completed`. `two releases with no answer stored do not complete it`.
- `a second request cancels the first, and a release under the first is refused`. `a fourth request in a day is refused`: 429.
- `no share is released once the person has left`: `removeMember(ann)`, then cal's release is 404.
- `the person is mailed when asked about and when a share leaves`: with `withMail`, `kit.mail.sent` holds two messages to ann's address, and neither holds a share or a key.
- `a failed mail does not stop a release`: `failNext()`, and the release still answers 200.
- `a locked session cannot dismiss the notice`: `seen` answers 409, and `escrowNotice` stays true. `after a release, an unlocked seen leaves the notice on`.
- `a custodian whose stored key no longer matches the settings releases nothing`: 404, and no release row.
- `these routes are refused on an impersonated session`: 401.

- [ ] **Step 1:** Write the tests. Run. Expected: fail, 404 on `/api/personal/escrow/requests`.
- [ ] **Step 2:** Implement. Pass on both engines.
- [ ] **Step 3:** Remove one behaviour at a time (the audit append in release, the close in unlock, the unlocked check in `seen`, the mail on a request) and see the matching test fail. Put each back. Whole suite, typecheck, lint. Commit: "Release shares to a person who asked, on the record".

### Task 5: What every person sees

**Files:**
- Create: `apps/web/src/escrow.ts`, `apps/web/src/pages/EscrowPrompt.tsx`, `apps/web/src/pages/Custodian.tsx`, `apps/web/src/escrow.test.ts`
- Modify: `apps/web/src/copy.ts`, `apps/web/src/personal.ts`, `apps/web/src/pages/PersonalSetup.tsx`, `PersonalUnlock.tsx`, `PersonalSettings.tsx`, `Transfer.tsx`, `Shell.tsx` (the `Me` type at `:15` gains `escrowNotice` and `isCustodian`), `Members.tsx`, `Audit.tsx`, `apps/web/src/main.tsx`

**Interfaces:**
- Consumes: from `apps/web/src/crypto/escrow.ts`: `custodianKey`, `splitKey`, `sealShare`, `storedContext`, `keyFingerprint`, `EscrowUnsupportedError`; `newCode` in `crypto/keys.ts`; the routes of Tasks 3 and 4, with the shapes in their tables; `setUp`, `rotate`, `openWithPassphrase`, `sendKey`, `b64` in `personal.ts`; the recovery-code display and type-back of `PersonalSetup.tsx:9-72`; the notice `aside` of `Shell.tsx:131-142`; `LABELS` and `FIELDS` in `Audit.tsx`.
- Produces, in `escrow.ts`:
  ```ts
  export type EscrowView = /* the server's EscrowView, with `requests` */;
  export function getEscrow(): Promise<EscrowView>;
  export const holdsShares = (view: EscrowView) => view.me.shares > 0;
  /** Enough of the person's shares are with custodians who are current. */
  export const covered = (view: EscrowView) => view.me.threshold !== null && view.me.usable >= view.me.threshold;
  /** Splits `dek` to `view.keys` with `view.threshold`, seals each share with storedContext. */
  export function makeShares(dek: Bytes, userId: string, view: EscrowView): Promise<{ listHash: string; shares: { custodianId: string; sealed: string }[] }>;
  export function join(dek: Bytes, userId: string, view: EscrowView): Promise<void>;
  export function refuse(): Promise<void>;
  export function makeCustodianKey(code: string, userId: string): Promise<string>; // posts the public key, returns its fingerprint
  ```
- Changes, in `personal.ts`: `setUp(passphrase, userId, view?)` sends `escrow` when `view.active`. `rotate(passphrase, userId, view?)` sends it only when `view.active` and the person's decision is `accepted`, so a rotation never joins a person who refused or has not decided.
- Produces, in `copy.ts`: `privacySentence(view)`, `loseBothSentence(view)`, `noWayBack(view)`, each returning today's text for a person who holds no shares.

Decisions:
- **Copy.** The sentences turn on the shares the person holds, not on the mode. A person who is `covered` reads the custodian sentences below. A person who holds shares and is not covered reads, in place of each of the three: "Too few of your custodians remain. Until you open your notes and make new shares, only your passphrase and your recovery codes open them." `N` is `view.me.threshold` for a person who holds shares and `view.threshold` otherwise, written as a word up to ten. Names are the current custodians', each with their address in brackets, joined with commas and "and".
  - On set-up, above the passphrase field, when `active`: "This organization has turned on recovery through custodians. If you lose your passphrase and your recovery codes, any N of these people, acting together, can let you back in: NAMES. They can do this without your passphrase. Every recovery made through this app is recorded and shown to you. N custodians who also obtained this server's data and its secrets could recover your notes without the app, and that would leave no record. Custodians cannot use this app to recover the notes of someone who has left the organization." A checkbox, "I have read who the custodians are", must be ticked to continue.
  - On set-up under `escrow` when not `active`: "This organization has turned on recovery through custodians, but too few custodians are in place so far. Until they are, only your passphrase and your recovery codes open these notes. You will be asked before any custodian can help recover them."
  - `privacySentence` for a person who is covered: "Your personal notes are encrypted. Administrators cannot read them through this app, and neither can anyone holding the database or a backup. N custodians acting together can recover them, and each recovery made through this app is recorded and shown to you. Someone who controls the server itself could read them."
  - `loseBothSentence` for the same person: "Choose a passphrase to protect it. If you lose both the passphrase and your recovery codes, ask the custodians."
  - `noWayBack` for the same person is not shown. Task 6 puts "Ask the custodians" in its place.
- **`EscrowPrompt`** is shown by `PersonalUnlock` after the passphrase has opened the key and before `sendKey`, when `view.active`, `me.current` is false and the person's decision is not `refused`.
  - For a person who holds no shares and whose decision is null or `ended`: heading "Recovery through custodians", the set-up paragraph above, and three buttons: "Join", "Refuse" and "Not now". Under them: "Not now opens your notes as before. You can export them first and decide later."
  - For a person whose decision is `accepted`: heading "The custodians have changed, or a custodian has seen one share of your key", the names now, the sentence "Continue makes new shares for these custodians and deletes the old ones.", and "Continue" and "Not now".
  - "Join" and "Continue" call `join` and then unlock. "Refuse" calls `refuse` and then unlocks. "Not now" unlocks.
  - When `join` answers 409 `ESCROW_LIST_CHANGED`, the prompt fetches the view and shows itself again with the new names. On 409 `ESCROW_NOT_ACTIVE` it unlocks.
- **Set-up when the answer disagrees with what was shown.** On 422 `ESCROW_REQUIRED`, 409 `ESCROW_NOT_ACTIVE` or 409 `ESCROW_LIST_CHANGED`, the page fetches the view and shows the step again, with the paragraph and the box when escrow is now active. It never sends shares the person was not shown the custodians for.
- **`PersonalSettings`** gains a "Recovery" section: the mode in one sentence; under escrow the custodians' names, addresses and key fingerprints, and whether the person holds shares, with "Join" (asks for the passphrase) for a person who refused or put it off; "Recovery activity", a list of the person's requests, each with its date, its state, and who released a share and when, or "No recovery has been asked for."; and a link, "Custodian key", to `/custodian`. Opening the section while unlocked calls `seen`.
- **`Shell`** shows one `aside` while `me.escrowNotice`, labelled "Recovery activity": "A recovery of your personal space was asked for, or the recovery setting changed. See what happened." The link goes to the settings section. When `view.me.ended` is set, that section says: "Recovery through custodians was turned off on DATE. The copies of your key that custodians could open were deleted from this server. Backups made before that date still hold them. Rotating your key makes those copies useless for anything you write from now on." with the existing rotate control beside it. The navigation shows "Custodian" while `me.isCustodian`.
- **`Custodian.tsx`,** at `/custodian`.
  - With no key: "A custodian helps a colleague back into their personal notes when they have lost both their passphrase and their recovery codes. It always takes N custodians. Make a key only if whoever runs this server asked you to. You will be shown a code. Keep it somewhere only you can reach: it cannot be shown again, and nobody can reset it." Then the code from `newCode()`, shown once and typed back, as recovery codes are, then `makeCustodianKey`.
  - With a pending key: "Your new key is not in use yet. Give these two values to whoever runs this server yourself, by voice or in person, never through this app and never through someone else: your user id USERID and your key's fingerprint FINGERPRINT."
  - With a key in use: "You are a custodian. Your key's fingerprint is FINGERPRINT." and "Make a new key" behind a confirmation: "Your present key keeps working until whoever runs this server names the new one. When they do, every share you hold for other people is deleted, and each person makes you a new one the next time they open their notes."
  - For an owner or administrator: "An owner or an administrator cannot be a custodian."
  - On `EscrowUnsupportedError`: "This browser cannot do this. Use a current version of Chrome, Edge, Firefox or Safari."
  - The open requests are Task 6's.
- **`Members.tsx`,** for an owner or administrator, under escrow: one line, "Recovery through custodians: X of Y members have joined under the current custodians, Z under earlier ones, W refused."
- **`Audit.tsx`:** a label for each of the nine types, and `count` and `custodians` shown.

Tests (`escrow.test.ts`, Vitest, functions only. No web test renders a page, so the pages' behaviour and their axe checks are in Task 6's browser spec):
- `makeShares makes one share per key`. `two of the shares it makes rebuild the key` (open with two custodian keys, combine).
- `each of the three sentences is today's text for a person who holds no shares, under either mode`.
- `a covered person under an escrow that is not active for them still reads the custodian sentence`.
- `a person with one usable share of two reads the too-few sentence`.
- `the privacy sentence uses the threshold the person's shares were made with`.
- `a rotation by a person who refused sends no shares`, and `a rotation by a person who joined sends them`: the request body, with `fetch` stubbed as the existing `personal` tests stub it.

- [ ] **Step 1:** Write the tests. Run `@aios/web test`. Expected: fail, `./escrow` not found.
- [ ] **Step 2:** Implement `escrow.ts`, `copy.ts` and the changes to `personal.ts`. The unit tests pass.
- [ ] **Step 3:** Implement the pages. Typecheck. Open each new state once in the dev server and read it against the copy above.
- [ ] **Step 4:** Whole web suite, typecheck, lint. Commit: "Tell every person the recovery mode, and let them join or refuse".

### Task 6: Asking the custodians, end to end

**Files:**
- Create: `apps/web/e2e/escrow.spec.ts`
- Modify: `apps/web/src/escrow.ts`, `apps/web/src/pages/PersonalUnlock.tsx`, `Custodian.tsx`, `apps/web/playwright.config.ts`, `apps/web/e2e/global-setup.ts`, `apps/web/e2e/seed.ts`, `apps/web/e2e/fixtures.ts`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: from `crypto/escrow.ts` and `crypto/request-key.ts`: `newRequestKey`, `requestKey`, `forgetRequestKey`, `openShare`, `sealShare`, `combineShares`, `custodianKey`, `releaseContext`, `storedContext`, `requestFingerprint`, `REQUEST_KEY_DB`; Task 4's routes; `getEscrow` and `EscrowView` in `apps/web/src/escrow.ts`; the code-recovery path of `PersonalUnlock.tsx:162-226` (new passphrase, `setPassphrase`, unlock) and `rotate(passphrase, userId, view)` in `personal.ts`, which returns the new recovery codes; the `mail-fails` server and its own seeded database in `global-setup.ts:208-210`, `:236-260` as the model; the `personalUser` fixture in `fixtures.ts` as the model for a person made per test.
- Produces, in `escrow.ts`:
  ```ts
  export function askCustodians(): Promise<{ id: string; fingerprint: string; expiresAt: string }>;
  /** Null until as many answers are in as the person's split needs. Throws RequestKeyMissingError when this browser does not hold the request's key. */
  export function rebuildKey(view: EscrowView): Promise<Bytes | null>;
  export class RequestKeyMissingError extends Error {}
  /** The custodian's side: release, open with the code's key, seal to the recipient, store. */
  export function answerRequest(code: string, custodianId: string, request: { id: string; userId: string }): Promise<void>;
  ```

Decisions:
- `PersonalUnlock`, for a person who holds shares, shows "Ask the custodians" under the recovery-code field. Pressing it shows: "Ask N of these people to help: NAMES. Speak to each of them. Read them this code, so they know they are answering this request and not another: FINGERPRINT. The request lasts 7 days. Keep using this browser: the request can only be finished here." The page then checks for answers every 15 seconds while it is open, and shows "X of N custodians have answered."
- With enough answers, `rebuildKey` returns the key and the page continues as after a recovery code: a new passphrase, `setPassphrase`, unlock. It then calls `rotate` with the new passphrase and the view (call 22), which makes a new data key, new shares and new recovery codes, shows the codes, and calls `forgetRequestKey`. While the rotation runs the page says: "Making a new key for your notes, so the shares the custodians used stop working."
- When the rebuilt key fails the server's check: "The custodians' answers did not open your notes. Ask again." with a button that opens a new request.
- On `RequestKeyMissingError`: "This request was started in another browser, or this browser's storage was cleared. Start a new request." with the same button.
- `PersonalUnlock` treats a person whose open request has any release as not current, so an unlock with the passphrase shows the "Continue" prompt of Task 5 before it sends the key.
- `Custodian.tsx` lists the open requests: the member's name and address, when it was asked, the fingerprint the page computes from `recipientKey`, and the account events as sentences ("An administrator reset this person's password on DATE.", "This person's notes were last opened on DATE.", and likewise for the others). Above the list: "Before you answer, speak to the person, by voice or in person, on a number you already had. Check that the code they read you matches the one shown here. If you cannot reach them, do not answer. A password reset or a directory change shortly before a request is what an attack looks like. A sign-in through your organization's identity provider leaves no event here." Each request has a field for the custodian code and "Release my share". After a release: "Your share was sent. N custodians must answer."
- `answerRequest` opens the stored share with `storedContext(request.userId, custodianId)` and seals it with `releaseContext(request.id, custodianId)`.
- **The spec's server.** A fourth server, `escrow`, on `PORTS.escrow = 8791`, with a database and seed folder of its own, as `mail-fails` has. The spec is tagged `@escrow`, the `main` project's exclusion becomes `/@bootstrap|@escrow/`, and a new project `escrow` has `grep: /@escrow/` and that port as its base address.
- **Custodians without a restart.** The server refuses to start in escrow mode with fewer custodians than the threshold, and a worker cannot restart it with new settings. So the seed makes the keys: for the seeded members alice, bob and carol it derives a key from a fixed test code by `custodianKey`'s method (Node's WebCrypto has the same calls), posts it to `/api/custodian/key`, and writes the three codes and the three `<userId>:<fingerprint>` entries into that folder's `seed.json`. The `escrow` server then starts with `RECOVERY_MODE=escrow`, threshold 2 and those entries, and its start-up puts the three pending keys into use. Carol is the custodian the reset test aims at.
- **A person per test.** A fixture `escrowUser`, modelled on `personalUser`, makes a fresh member for each test, since set-up happens once and a person may open three requests a day.
- Clearing a browser's request key is `page.evaluate` of `indexedDB.deleteDatabase(REQUEST_KEY_DB)`. Playwright has no call for it.

Tests (`escrow.spec.ts`, tagged `@escrow`, Chromium; "ann" is the test's `escrowUser`, and alice, bob and carol are the custodians):
- `two custodians bring a person back`: ann sets up, ticks the box, writes a personal note. In a context with her session and no passphrase she asks the custodians. Alice sees her name and the same fingerprint, types her code and releases. Ann's page shows "1 of 2". Bob releases. Ann chooses a new passphrase, sees new codes, and her note is there. Her settings list the request as completed with alice's and bob's names, and the notice is still shown after she opens them.
- `the shares the custodians used open nothing afterwards`: the test records the two release responses, opens each in Node with the fixed codes by `openShare`'s method, and combines them after the recovery. `POST /api/personal/unlock` with the result is refused as a wrong key.
- `one custodian is not enough`: after alice alone, ann's page still waits.
- `set-up cannot continue until the box is ticked, and the prompt offers Refuse only to a person who holds no shares`: a member who set up on the `escrow` server through the API with no shares sees "Join", "Refuse" and "Not now" at unlock, and "Not now" opens the notes with `shares` still 0. Ann, who joined, is not prompted.
- `a person who refused is not prompted, and can join from their settings`.
- `the administrator sees counts and no names`: the Members line reads "of", and the page holds neither ann's decision nor a request.
- `a key made in a custodian's session after a password reset changes nothing`: the administrator resets carol's password, signs in as carol, changes the password and makes a key. Carol's page shows the pending sentence, and ann's settings still list three custodians.
- `an administrator is told they cannot be a custodian`.
- `a cleared browser cannot finish the request`: ann asks, her context's request key is deleted, alice and bob answer, and her page shows the start-a-new-request sentence.
- `a recovery after a rotation still opens the notes`: ann rotates from her settings, then is brought back as in the first test.
- `opening the settings while locked does not dismiss the notice`.
- `the pages pass axe`: set-up with the box, the prompt, the custodian page with a request, the waiting state, and the settings' Recovery section.

- [ ] **Step 1:** Write the project, the server, the seed's keys, the fixture and the spec. Run the `escrow` project locally on PGlite. Expected: fail, no "Ask the custodians" button.
- [ ] **Step 2:** Implement. The spec passes on PGlite and on PostgreSQL (`E2E_ENGINE=postgres` with `E2E_PG_URL`). The `main` and `bootstrap` projects still pass.
- [ ] **Step 3:** Break `releaseContext` on one side once and see `two custodians bring a person back` fail at "did not open your notes". Put it back. Record the run in the research record: this is the first time a key rebuilt in two real browsers opened a space.
- [ ] **Step 4:** Whole browser suite, typecheck, lint. Commit: "Ask the custodians".

### Task 7: The guide, the deployment and the record

**Files:**
- Create: `deploy/RECOVERY.md`
- Modify: `deploy/README.md`, `deploy/compose.yaml`, `deploy/KUBERNETES.md`, `deploy/chart/values.yaml`, `values.schema.json`, `templates/deployment.yaml`, `check.mjs`, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`, this plan ("Revision after building"), `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: how `AUTH_PASSKEYS` and `AUTH_SCIM_PROVIDER` reach the chart and `compose.yaml`; `deploy/IDENTITY.md` as the model for the guide's "how it is known" marks and its last section.

Decisions:
- The chart and `compose.yaml` pass `RECOVERY_MODE`, `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS` as plain values. None is a secret.
- `deploy/RECOVERY.md` covers, each statement marked with how it is known:
  - The two modes and the three settings.
  - Who decides the custodians, and naming one, in order: the person makes a key on their Custodian page while signed in; they read their user id and fingerprint to whoever deploys, themselves, by voice or in person, never relayed by anyone; that person first reads the audit log for an `admin.password-reset` or an earlier `escrow.custodian-enrolled` on that id, then adds the entry and restarts. Why it is done this way: an administrator can reset a custodian's password, so only a key that whoever deploys heard from the custodian is used. Where whoever deploys is also an owner or administrator, pinning adds nothing against that person.
  - Reading the start-up log after every change: a line for a named entry that matches no key means a typo or a key not made yet. Nothing is deleted for it. A custodian taken out of the settings loses their shares at that start. `RECOVERY_MODE` must be set explicitly once anyone has joined: a start without it is refused.
  - Choosing custodians: people who are neither owners nor administrators, and who cannot read the database or the server's secrets. `threshold + 1` of them, so the custodians are covered too. Take a custodian who leaves out of the settings.
  - What escrow does not protect against: `threshold` custodians who also hold the database and the pepper can recover without the app and without a record. The restore steps keep the database and the secrets together, so whoever restores a backup holds both. Whoever deploys names the custodians and so is trusted with all of it.
  - Turning it on for an organization that has notes: nobody is covered until they next unlock, a person who already lost both passphrase and codes is not rescued, and each person may refuse.
  - Changing a custodian: a restart, which locks every space; each person is asked again; a person who does not come back keeps their old shares.
  - A custodian who lost their code makes a new key and is named again. Until then the lost key stays named and cannot answer.
  - Turning it off: what is deleted, that backups keep the old shares until they expire, and the rotation offer.
  - A recovery, step by step, for the member and for the custodian, with the sentence about speaking to the person. What a custodian sees about the person who asks.
  - Without mail, the notice in the app is the only thing that reaches a person, so set up mail before escrow.
  - What a directory deactivation does to a person's escrow (call 23), and that raising a custodian to administrator stops them being one (call 14).
  - That a recovery re-encrypts the person's whole space, and that its notice stays for 30 days.
  - What the administrator sees.
  - "What was run, and what was not."
- The spec: the "Recovery" bullet of "Personal-space encryption" says what was built. "Calls made in this design" gains this plan's calls 1, 3, 6, 7, 11, 14 and 16 in one line each. "Open and unverified" gains what was not run.
- The skeleton: the Recovery block gains "built" and its plan's path, and the "Done when" line is marked met with the test names of Tasks 2, 4 and 6 and the CI run id.
- Not run, and said so: any browser but Chromium; a custodian on a phone; more than three custodians; a space with thousands of revisions through a rotation; the Automation folder, which is not built and whose recovery follows this setting when it is.

Tests:
- `check.mjs`: `the recovery settings reach both containers`: with the three values set, both containers have the three variables.

- [ ] **Step 1:** The chart, compose and `check.mjs`. `KUBECONFIG=/dev/null node deploy/chart/check.mjs` prints `chart ok`.
- [ ] **Step 2:** Write the guide. Read every statement against its test or file.
- [ ] **Step 3:** The spec, the skeleton and "Revision after building". Push, open the pull request, read `check` and `browser`, and fill the run ids.
- [ ] **Step 4:** Commit: "Record the recovery plan's build and what was not run".

## Left out, on purpose

- **A custodian's handover of their shares to a successor.** The research ran it. It would keep people who never come back covered at full margin when a custodian leaves in good order. Without it, a person is re-split at their next unlock, and one who never returns keeps the shares of the custodians still current.
- **A way for a person who joined to withdraw.** The decisions give a refusal to people who wrote before escrow, not a withdrawal afterwards.
- **A check at start-up that the pepper is the right one.** The spec's "Open and unverified" calls it a design question for this plan. It is a separate change to start-up and to set-up, and nothing here depends on it. A wrong pepper makes every release fail to unwrap, as it makes every unlock fail today.
- **A retention period and a legal hold.** Purge stays by hand, by the owner's decision.
- **A second factor on the custodian's release,** such as a hardware key. The custodian code is the factor.
- **A custodian list anyone edits in the UI.**
- **An audit row when a request expires,** and any job on a timer.
- **Threshold decryption, a deployment key, distributed key generation.** Designs A1 and A2 of the research.
- **Escrow for the vault and for the Automation folder.** The vault is never covered. The Automation folder is not built.

## Not verified when this plan was written

- Nothing in this plan has run but the fact-checker's WebCrypto script on Node 24.
- The Shamir library's behaviour first-hand, and that its audits cover the published 0.0.4. Task 1.
- A non-extractable X25519 key in IndexedDB, in Chromium and in the desktop window. Task 1.
- That the seed can derive a custodian's key in Node byte for byte as the page does. Task 1's fixed-vector test and Task 6's first test show it.
- That a table with no grant raises, not answers 0 rows, in `rlsSuite` as it stands. Inferred from PostgreSQL's privilege rules. Task 2 changes the suite either way.
- That nobody can verify a stored share is good before a recovery needs it. A member's browser could send junk and be counted as joined. Inherent to shares the server cannot open.
- How long a rotation takes on a large space. "Turning it off" may send many people through one. Not measured, and Task 7's guide says so.
- Whether an administrator sees an invitation link when mail is on, and whether Better Auth lets an administrator raise a member to administrator. Neither changes a task, since custodians are no longer found by address and call 14 states the cost.

## Review (2026-12-03)

Two reviewers read the first draft, a fact-checker and a security reviewer. Neither wrote it. All 20 fact findings (F1 to F20) and all 14 security findings (S1 to S14) held and are folded in above. The ones that changed the design:

- **S1, S2, S3 (Critical).** One administrator could reset two custodians' passwords, enrol keys of their own in the custodians' sessions, and recover anyone, on the record. An address named in the settings could also be made to resolve to a new account. Call 11 now pins each custodian's key by fingerprint beside their user id, and Review Focus 1 and three tests hold it.
- **S8.** The first draft let the application role update the request, release and member rows. Call 7 now gives it no write on any escrow table.
- **S4.** Whoever held a person's session could dismiss the notice. Call 9.
- **S5.** A released share stayed good after its request closed. Call 20.
- **S6.** A person who joined could never refuse again, even after escrow was turned off and on. Call 16.
- **S7.** The current-custodian test now needs a member who is not banned and holds neither role, in the database as in TypeScript. That a lowered administrator resumes is stated as a cost in call 14, not closed.
- **S9, S10, S11, S12.** No 30-day window on what a custodian sees. Copy keyed on the shares a person holds and the threshold they were made with. An 80-bit request fingerprint that the custodian's browser computes. Answers deleted when a request closes.
- **F1, F2, F3, F8, F9.** `rlsSuite` would have failed on a table the role cannot read. The directory's clear was placed inside the plugin's transaction. The upgrade test had no way to stop at `0008`. The spike could not run in either harness as described. The escrow spec would have changed set-up for the specs that run after it.

**Second review, of the revised plan.** A second fact-checker and a second security reviewer read the revision. Their verdict: against one administrator using only the app, confidentiality holds. All 19 fact findings (G1 to G19) and all 12 security findings (T1 to T12) held and are folded in. The ones that changed the design:

- **T1 (Critical).** The pin was compared to the settings only at start, so someone who can write the database could swap a key and leave the flag on. The server now compares the fingerprint on every use (call 11, Task 3).
- **T2, T6.** Making a new key deleted that custodian's shares at once, so one reset session could strand people already locked out, and a typo or a lost variable at start could delete shares. A new key is now pending until named, a named custodian keeps their shares when their key does not match, and a start with the mode unset is refused while shares exist (calls 11 and 12).
- **T3, T4.** After a recovery two custodians have each seen a share of an unchanged key. A recovery now ends in a rotation (call 22), and the fresh-split mark is set at the first release, not at close (call 20).
- **T5.** Whoever completes a recovery holds the key and could dismiss the notice. A notice about a release now lasts 30 days whatever is clicked (call 9).
- **T7, T8, T10.** The copy told a person they were covered with too few usable shares. A rotation without shares was a way to withdraw. An administrator could read every person's escrow row.
- **G1, G2 (Critical).** A custodian could not set up a personal space with exactly `threshold` custodians. `syncEscrow` could read no custodian row in the system context, so every start would have unpinned everyone.
- **G5 to G10.** A rotation would have joined a person who refused. Task 5's page tests had no harness. The browser spec could not restart its server, would have run in the `main` project too, and its tests would have broken each other.

The plan as it now stands has not been reviewed a third time.

## For the owner

**Approved by the owner, 2026-12-03,** as written, with the eight items below. He asked that the build start in a later session. Nothing here blocks the build. Each item is built as written unless he says otherwise.

1. **Naming a custodian takes whoever deploys, and a restart** (call 11). Changing one is safe to get wrong: a new key waits as pending, and a mistake in the settings deletes nothing. It is the price of his decision that an administrator may not be a custodian: every custodian is then an account an administrator can reset, so a custodian's key has to be vouched for outside the app. The other way to close it keeps naming by address and makes a key replaceable only with the old code, which leaves a custodian who has not enrolled yet open to the same takeover.
2. **Who may refuse** (call 16). His decision names "a person who wrote notes before escrow was turned on". The build cannot tell when escrow was turned on without storing it, so the rule is: a person who holds no shares may refuse. That also lets a person refuse who set up while escrow was on but before enough custodians were in place.
3. **Full coverage needs one more custodian than the threshold** (call 6), because a custodian's own key goes to the others only. The other reading lets a custodian hold a share of their own space, and then one other custodian is enough to recover a custodian.
4. **The person reads their own escrow record on their settings page, not in the audit log** (call 8).
5. **A custodian learns account dates about a person who asks** (call 21): the last reset, the last unlock, when the account was made.
6. **A recovery re-encrypts the person's whole space** (call 22), because two custodians have by then each seen a share of the old key.
7. **A notice about a released share stays for 30 days and cannot be dismissed** (call 9). A shorter time, or none after an owner acknowledges it, are the other choices.
8. **Handover and withdrawal are left out.** If custodians are expected to change often, handover is the first thing to add.

## Revision after building (2026-12-03)

Tasks 1 to 6 are built on branch `phase-4-recovery`, Task 7 wrote the guide, the deployment settings and this record, and one fix wave answered the two final reviews of the whole branch. The text above is the plan as written and is not changed. "Ruling" means the build's controller decided it during the build. Each ruling is open to the owner's correction. The built code is the authority: where a line here and the code differ, the code is right. What was run and what was not is in `deploy/RECOVERY.md`, "What was run, and what was not", and in the spec's "Open and unverified".

How it stands:

- **Tasks 1 to 5 are committed. Task 6 is staged, and Task 7 and the final fixes are in the working tree, all uncommitted,** because the commit-signing agent (1Password) refuses to sign. The owner unlocks it; the commits follow.
- **Pushed once, as pull request 32.** At commit `aeacccf`, workflow `CI` 47113674612 (jobs `check` and `browser`), `Desktop` 47113674541 and `kubernetes` 47113674416 passed. The fixes from the pull request's review came after that commit.
- **Every count in this section is from a local run** on one Apple Silicon Mac against the test PostgreSQL container, at the working tree of 2026-12-03 after the final fixes and before the final commits, taken from the build's reports in `.superpowers/sdd/2026-12-03-phase-4-recovery/` (not committed).
- **The two final reviews are done:** security and code (`final-security-review.md`, ready with fixes, 0 Critical, 2 Important) and the guide and record (`final-guide-review.md`, approve with fixes, 0 Critical, 6 Important, 13 Minor). Both are in that folder. The fix wave's report is `final-fix-report.md` there.

Every ruling in the build's ledger, one line each, with what it costs:

1. Tasks 1 and 2 ran one after the other though independent, since both edit the research record and the machine runs one suite at a time. Cost: wall-clock time only.
2. Implementers commit and never push; the controller pushes when a check that runs only in CI needs it (the owner's standing word). Cost: a failure that only CI finds is found late.
3. Task 2 got the fixed-vector fingerprint strings from Task 1's report, in its dispatch. Cost: none known.
4. The desktop window that loses IndexedDB at a quit takes the plan's named fallback (call 18), not a `persist:` partition. Cost: a request code the desktop person keeps for up to 7 days.
5. The fallback's shape is one derivation everywhere: a request code from `newCode()`, the key derived as a custodian's is, the store read first. Cost: one more secret shown once.
6. `sealShare` keeps its context in both the HKDF info and the associated data. Cost: a redundancy no test isolates, since removing one binding alone fails no test.
7. Task 2 was dispatched while Task 1 was under review. Cost: a Task 1 fix round would wait for Task 2's implementer.
8. Task 1's two Importants, the untested IndexedDB path and the spike specs' inline copy, were closed by Task 6's browser tests, not by a fake store. Cost: untested store code on the branch until Task 6.
9. Task 1's Minor 1 stands: the public half of a derived key comes from an extractable copy (the double import the brief named). Cost: an extractable copy of the derived key alive for one call.
10. `aios_owner` holds `select (id, role, banned, "createdAt")` on `auth."user"`, with no grant option. Cost: the migration owner role reads four more columns. The final security review judged it sound.
11. Task 3 waited for Task 2's review. Cost: about ten minutes.
12. Task 3 was dispatched beside Task 2's re-review, which is read-only on a diff file. Cost: a finding left over would need one small extra commit.
13. Migration `0009_escrow` may be edited in place until this branch merges. Cost: a hand-made local database migrated mid-build keeps a stale policy and lacks the `dek_changed_at` column the final fixes added, so nobody on it could unlock. None is known.
14. An expired request takes no further answer and serves none, and a recovery that did happen stays "completed". Cost: a person whose last answer arrived just before the expiry, and who returns after it, asks again.
15. The names a person is shown are the custodians their shares go to. Cost: a custodian does not see their own name in the paragraph.
16. Task 6 was dispatched beside Task 5's re-review, as in 12. Cost: as in 12.
17. The request code is shown in every environment, and the plan's sentence "Keep using this browser: the request can only be finished here." was replaced. Cost: words the owner did not approve, listed under "For the owner, after building".
18. Task 7 got no task review of its own; the final guide review read the same documents whole. Cost: a gap in Task 7 found one step later.
19. A completed recovery forces a new key: `app.user_keys.dek_changed_at`, set by a rotation only, and `me.rotationDue` in the recovery view while a completed request closed after it. Cost: one more forced re-encryption for a person whose rotation did not finish.
20. Under `escrow`, a start is refused when an entry of `RECOVERY_CUSTODIANS` names no user, before the sweep, naming the entry by its place. Under `codes` the entry is logged by its place and the start goes on, since no share exists and a kept list may name an account deleted since. Cost: under `escrow`, a start refused for a custodian whose account was deleted, until their entry is taken out.
21. The sweep keeps a row that holds only a pending key when the settings do not name it. Cost: pending rows of people never named stay in the table.
22. Refusing escrow needs the key, as joining does. Cost: none known; refusing is offered only after the passphrase opened the key.
23. After a recovery the rotation uses the custodians the person was shown, and on `ESCROW_LIST_CHANGED` the page names the new ones with "Continue". Cost: one more press for a person whose custodians changed during their request.

A process decision with a cost, outside the "Ruling:" lines: Task 1's first fix round, three one-line changes, had no re-review seat. Cost: a missed slip in a doc sentence. The ledger also records the dispatch overlaps and the lesson that two implementers must not edit the research record at once.

Departures from the plan, with where each lives. Some are rulings in the list above, given here with their detail:

- **The request key comes from a request code shown once** (call 18, Task 1). The first spike found that the desktop window loses IndexedDB when the app quits: its session is `session.fromPartition("aios")` (`apps/desktop/src/main.ts`), which is in memory. The plan named this outcome and its fallback. The desktop session was left as it is, because a persistent one changes what the desktop app keeps on disk, which phase 3 chose against. The fallback is built for every environment, not only the desktop: `newRequestKey(requestId)` returns `{ publicKey, code }` and also stores the key pair in IndexedDB, and `requestKey(requestId, code?)` reads the store first and derives from the code when the store has none. The key is derived by `custodianKey`'s method, with the request id as salt and the info `aios request v1`. In `apps/web/src/crypto/request-key.ts`. Cost: one more secret shown once, which a desktop person must keep for up to 7 days.
- **The member's page shows the request code, and a typed code finishes a request in a browser that lost its storage** (Task 6). The plan's page had no code. In `apps/web/src/pages/AskCustodians.tsx`. Three sentences of copy came with it, listed under "For the owner, after building".
- **The code the member reads out always comes from their own browser's key** (Task 6, review Important 1). As first built, the page took the request's key from the server after the first poll and after a reload. Someone who can write the database could then swap the key, and both sides would read the same wrong code. `request-key.ts` now stores the public half beside the private one and adds `requestPublicKey(requestId, code?)`. When the server's key for the request differs, the page shows no code and tells the person to start again and tell an owner. Test: `escrow.spec.ts`, `the code read to the custodians comes from this browser's key`.
- **`aios_owner` holds a column grant on `auth."user"`** (Task 2). The row of "Checked for this plan" that says "a definer function reads any table" is wrong for that table: bypassing row-level security does not bypass table privileges, and the owner role held grants on `auth.member`, `auth.team` and `auth."teamMember"` only. The spike failed with `42501` on both engines. The grant is `select (id, role, banned, "createdAt")`, with no grant option, in `asAuth` in `packages/core/src/db/migrate.ts`. It keeps the address, the name and every credential column out of the owner role, and `aios_app` gains nothing. Test: `core escrow.test.ts`, `the owner role reads a user's role and not their email`.
- **An expired request takes no further answer and serves none** (Task 4, call 19). `escrow_store_resealed` returns false for one, and `GET /api/personal/escrow/requests/open` answers 404 for one. `escrow_close_request` still counts the answers stored in time, so a recovery that did happen stays "completed". The page treats the 404 as no request and offers to ask again. Cost: a person whose last answer arrived just before the expiry, and who returns after it, asks again. Tests: `core escrow.test.ts`, `an answer is not stored once the request has expired`; `server escrow.test.ts`, `an expired request is not served as open`; `escrow.spec.ts`, `an expired request leaves the page offering to ask again`, with the server's answer routed.
- **The names a person is shown are the custodians their shares go to** (Task 5, review Important). Task 5 says "Names are the current custodians'". A reader who is a custodian would then read their own name in "these people can let you back in", though their shares go to the others only. `shareHolders(view)` in `apps/web/src/escrow.ts` gives the names for the paragraph and the prompt. The settings' list of custodians with fingerprints stays whole. Cost: a custodian does not see their own name in the paragraph.
- **The unlock page waits for the escrow view before it shows a form, under `codes` too** (Task 5, the controller's fix after review). The page's sentences and the prompt depend on the view. Cost: a failing `GET /api/personal/escrow` blocks unlock by passphrase and by code on that browser, with "Try again" offered. In `apps/web/src/pages/PersonalUnlock.tsx`.
- **`escrow_release` and `escrow_context` test the custodian again after they take the person's lock** (Task 2, review Important 1). A release that waited behind a sweep, a role change or a ban would otherwise still return the share. `escrow_open_requests` makes its test inside its one query. Test: `core escrow.test.ts`, `a release that waited for the person's lock tests the custodian again`, PostgreSQL only.
- **A start under `codes` also cancels every open request** and clears its answers, since no request can be answered without shares. The plan's sweep named the shares and the member rows only. Test: `core escrow.test.ts`, `the sweep with codes cancels every open request and clears its answers`.
- **The `escrow_members` read policy admits the system context** (Task 3). `syncEscrow` could not otherwise see whether shares exist before it refuses an unset mode. It gives nothing new: an `aios_app` session can already set its user id to anyone's.
- **Migration `0009_escrow` was edited in place,** for the two lines above, for the expiry ruling and for the final fixes. Ruling: it may be, until this branch merges. No deployed database ran an intermediate version, and test databases are made per run.
- **`sealShare` keeps its context in both the HKDF info and the associated data,** as Task 1's decision says. Either binding alone is enough, so Step 4's removal of one does not fail the test. The removal of both does, and the research record says so.
- **The client-side rule "a person whose open request has any release is not current" was removed** (Task 6). The server already does it: `escrow_release` clears the person's list hash at a first release, and the page reads the view when the passphrase is submitted. Its removal survived the tests, so it was dead code.
- **`forgetRequestKey` runs after the unlock and before the rotation,** not after the codes are shown (Task 6). The unlock closes the request and deletes its answers, so the request key opens nothing from then on.
- **Someone who can run statements as the database's application role can enrol a key and mark it as in use, by calling the sweep.** Any transaction with no user id is the system context, as the plan's design has it. They read no share, and the server offers a browser only keys whose fingerprint the settings name. Test: `server escrow.test.ts`, `the application role cannot pin anyone by calling the sweep`. The guide says so where it says what the pin protects against.
- **The final fixes** (`final-fix-report.md`):
  - A completed recovery forces a new key (ruling 19). `rotateUserKey` sets `dek_changed_at`; `replaceUserKeyWrap` does not. While `me.rotationDue` is true, the unlock page shows "Replace your key" once the passphrase opens the key, names the custodians and offers "Continue" when the rotation makes shares, runs the rotation with the passphrase just typed, and shows the new codes. A failed rotation opens the space with the old key and is asked for again at the next unlock. Tests: `core user-keys.test.ts`, `a rotation marks the data key changed, and a passphrase change does not`; `server escrow.test.ts`, `a completed recovery makes a rotation due until the key is replaced, and a cancelled one does not`; `escrow.spec.ts`, `a recovery whose tab closed before the rotation demands it at the next unlock`.
  - A mistyped user id no longer deletes a custodian (ruling 20). In `apps/server/src/escrow/startup.ts`. Tests: `server escrow.test.ts`, `a start with a custodian's user id mistyped is refused, and deletes nothing`, and `a start under codes with an unknown user id runs, and logs the entry by its place`. Call 12's "a mistake in the settings deletes nothing" was false of a wrong id before this.
  - A pending-only row survives a sweep (ruling 21), and `removed` names only rows with a key in use, so "Stopped being a custodian" is no longer written for a person who only made a key. In `escrow_sweep`. Test: `core escrow.test.ts`, `a sweep keeps a row that holds only a pending key, and names it nowhere as removed`.
  - `POST /api/personal/escrow/refuse` takes `{ dek }` and checks it (ruling 22). Test: `server escrow.test.ts`, `refusing needs the right key, and a wrong one records nothing`.
  - The rotation after a recovery uses the view the page showed (ruling 23). In `apps/web/src/pages/AskCustodians.tsx`, `replaceKey`. Test: `escrow.spec.ts`, `after a recovery the new shares go to the custodians the person was shown`.
  - `escrow.requested`, `escrow.released`, `escrow.completed` and `escrow.cancelled` carry `data: { requestId }`, and the audit page shows it as "request". `escrow_close_request` returns the request's id with the outcome. Tests: the four server tests that read those rows, and `apps/web/src/pages/audit-line.test.ts`, `shows the request a recovery's row is about`.
  - The set-up page's not-yet-active paragraph comes from `inactiveNotice(view)` in `apps/web/src/copy.ts`, tested in Node because no browser state reaches it: `web escrow.test.ts`, `set-up under escrow with too few custodians in place reads the not-yet-active paragraph`.
  - Dead code removed: `escrowView` in `apps/server/src/escrow/state.ts`, and `Custodian.enrolledAt` in `packages/core/src/keys/escrow.ts`.

Smaller departures, each as the code has it:

- **Route answers.** One share per custodian is checked with 422 `ESCROW_SHARES`. A refusal by a person with no personal space answers 409 `PERSONAL_NOT_CONFIGURED`, and a refusal with a wrong key answers 401 `WRONG_KEY`, as an unlock does. A `PUT` of an answer of the wrong length answers 422 `INVALID_INPUT`. `GET /api/custodian/requests` answers an empty list to a person who is not a current custodian. `GET /api/personal/escrow` carries `requests`, with each custodian's name. `me.current` also needs a list hash that is not null.
- **The auth rows are read before the transaction opens** (`namedPeople` in `apps/server/src/escrow/state.ts`), because on PGlite the auth adapter waits for the one connection a transaction holds. The database tests the custodian again on every store and release.
- **Files the plan did not name.** `apps/web/e2e/escrow-steps.ts`, shared by the two spike specs. `apps/web/src/pages/AskCustodians.tsx`, for the size of the page. `apps/web/e2e/escrow-seed.ts`, so the desktop's type-check does not read web sources through `seed.ts`. A test helper `asAuthOwner` in `packages/core/src/testing/`.
- **No `escrowUser` fixture.** `personalUser` already makes a fresh member on whichever server the project points at. The escrow seed also sets up three members under codes before the escrow server starts, because set-up on a running escrow server refuses a member with no shares.
- **`rebuildKey(view, request, code?)`,** not `(view)`: the page needs the open request for its count anyway.
- **The set-up page prints the custodian sentences as they will be once set-up has split the key,** not today's "nobody can open these notes" beside a paragraph that says custodians can. In `apps/web/src/pages/PersonalSetup.tsx`.
- **`escrow.spec.ts` has 17 tests, not the 12 listed.** Added: the code from the browser's own key, the failed rotation, the expired request, the rotation a closed tab left due, and the rotation to the custodians the person was shown.
- **Task 7 did not change `deploy/chart/templates/deployment.yaml`.** The chart's shared helper already passes every accepted `env` name to both containers, so the three names needed only the schema, the comment in `values.yaml` and the check.
- **Task 5's "open each new state once in the dev server" was not done.** There is no dev script. Task 6's browser spec was the first time the pages ran.

Outside the plan, on the same branch:

- **The desktop end-to-end specs are now type-checked** (`apps/desktop/tsconfig.e2e.json`, commit `ed0d4b2`, by the owner's word during the build). Task 6 then found that `turbo run typecheck` served a cached pass over a real failure there, because the desktop task's inputs did not include `apps/web/e2e`. `turbo.json` now names that folder in `@aios/desktop#typecheck`.
- **The poll in the lock-wait test filters on the personal lock's class id and this database** (commit `56c72e6`). Before, another database's waiting lock could let the test pass without reaching the check it is for.

Of "Not verified when this plan was written":

- **The Shamir library, first-hand: settled.** `split` and `combine` as the plan assumed, and a 33-byte share for a 32-byte key. **That its audits cover the published 0.0.4: they do not.** 0.0.4 was built from commit `ab8673658aeece52b6961d4aade2b0a62f7e1299`. Cure53 covered `3383ad927211615f3d70b5ceb5489f8a149be191`, and Zellic `cd8422d`. 0.0.4 does not force a non-zero top coefficient, which reverts the change made for Cure53's PVY-01-002. The reason upstream gave was not checked. The guide says the audits are of earlier commits.
- **A non-extractable X25519 key in IndexedDB: holds in Chromium, and in the desktop window only until the app quits.** Hence the request code.
- **The seed derives a custodian's key in Node byte for byte as the page does: settled,** by the fixed vector on both sides and by Task 6's seed, whose keys the pages then used.
- **A table with no grant raises for the application role: settled,** `42501` on both engines.
- **Still true and not closed:** nobody can verify a stored share is good before a recovery needs it.
- **Still not run:** how long a rotation takes on a large space, whether an administrator sees an invitation link when mail is on, and whether Better Auth lets an administrator raise a member to administrator.

Not run. The guide's last section says what to do to run each:

- Any browser but Chromium.
- A first custodian key made on the Custodian page. The browser tests' seed makes keys through the API.
- The ceremony in the desktop window. Only the crypto spike ran there.
- A custodian on a phone.
- More than three custodians, or a threshold above 2.
- A large space through a rotation.
- The Keycloak-backed browser specs locally. CI runs them.
- Mail delivery beyond the test kit.
- An upgrade of a real deployment.
- The compose stack and a cluster with the three settings.

Four tests each failed once under machine load and passed when run again. None was investigated. The first three did not fail in the identity build's CI runs. None of the four failed in CI run 47113674612:

- `an editor creates, edits and finds an org note`, the notes search test, on PostgreSQL.
- `a note opened from the list after a restart asks for the passphrase, then shows the note`, the personal restart test, on PGlite.
- `a note the connector writes shows the app in its revisions`, `connector.spec.ts:116`, on PGlite.
- `apps/server/src/connector/local.test.ts`, which failed at file level once on PostgreSQL with no failing test, and passes 6 of 6 alone.

The first three are the identity build's. The fourth is new in this build. Another project's containers were running on the same machine throughout. The fix wave's report says which of them, if any, recurred in its runs.

**Call 27 said administrators see counts only, and the owner reworded it on 2026-12-03** (see "After the merge" below). It was true of the Members page and of the escrow tables: an administrator reads no other person's escrow row. The audit log names who joined, refused, asked and released, and owners and administrators read it. Calls 8 and 10 chose that.

The closed-tab gap, narrowed and still open in part (call 22). A completed recovery now makes the next unlock through the page replace the key. It stays open where the page is not used: a client that posts the key to `POST /api/personal/unlock` itself, an attacker's own client after a recovery, and an unlock with a recovery code, which leaves the replacement to the next passphrase unlock. Only a completed request asks for it, so releases under requests that closed as cancelled ask only for new shares of the same key. The guide says so under "What escrow does not protect against".

Left for a later change, none of them a failing check. Each was found by a reviewer, by reading, and not rechecked here:

- Task 2. The lock wait in `releaseShare`, `storeResealed` and `requestContext` has no bound. `enrolled_at` is reset by a new pending key; nothing reads it now. `escrow_custodians` passes `rlsSuite`'s "0 rows" check only because it is empty there. `openRequestsFor` and `storeResealed` keep an unused custodian id parameter. One test's `sharesEnded >= 3` is loose, and the functions use `#variable_conflict use_column`. A refusal by a person with no `user_keys` row raises a foreign-key error, not `AIO03`, though the route checks the key first.
- Task 3. `me.usable` trusts the database's `pinned`. Every `GET /api/me` opens a transaction for `isCustodian`. The task's report says one test file was skipped without naming it.
- Task 4. The request mail takes its address from the session, not the stored row. `ESCROW_TOO_FEW` counts by `pinned`, not by the fingerprint rule. A bad `recipientKey` answers 400 and a bad `resealed` 422. The 40-day test rewrites the hash-chained audit log. No test forces a rollback between a release and its audit row. The open-request route tests expiry on the server's clock, and the database on its own. (The missing request id in the `escrow.*` rows was fixed in the final wave.)
- Task 5. After a Join from the settings gets `ESCROW_LIST_CHANGED`, the form remounts and drops its error. `copy.ts` is no longer a leaf module. No loading status shows while the view loads, and the notice's `#recovery` link does not scroll. No test covers the page behaviours of that task's fixes 2 to 5. The unlock page waits for the recovery view, under `codes` too.
- Task 6. The custodian page's "N custodians must answer" uses the organization's threshold. A small race in the unlock is left by the removed client-side rule. An account event of an unknown type shows as its raw identifier. A stored request key whose request expired is never forgotten. A person who typed a request code and then opens a new request elsewhere is shown the "does not match" sentence, a false alarm that fails safe.
- Final review. One answer that opens but is not the share spoils a rebuild when more custodians answered than the threshold; the person asks again. `escrow_seen` has no rule of its own, so someone running statements as the application role can hide a request that had no release. A request cancelled by a newer request, by the sweep or by leaving writes no `escrow.cancelled` row. The size 93 of a sealed share is defined in four places, the alphabet in three and the fingerprint rule in two; a drift fails closed. The "current custodian" rule lives in SQL and in TypeScript, and a new privileged role must be added to both. `SEALED_SHARE_BYTES` in the web app is read only by its test. `openRequestsFor` fills fields with constants nobody reads. `rlsSuite` now skips any table `aios_app` cannot select, so `catalogSuite`'s grant list is what catches a table that loses its grant. A stricter rotation rule, due when a threshold of distinct custodians released since the last split, was not built.

### After the pull request's review

Four reviewers read pull request 32 at commit `aeacccf`: code, silent failures, tests, and the guide against the code. None found a Critical issue. Fixed in the commit after it:

- A custodian no longer current could still store an answer. The route and `escrow_store_resealed` now test it.
- New shares left the person's open request open, so later answers came from another split. `storeShares` now closes the request first, with its audit row, and `escrow_set_shares` closes it too.
- A passphrase unlock that completed an answered request left the key to be replaced at the unlock after. It is replaced in that visit.
- A browser without X25519 was told "The server could not be reached" in the personal flows. It is told what the custodian page already says.
- Five behaviours had no test that failed with the behaviour removed: the second read of the request in a release that waited, the fingerprint rule on the custodian's list, the sweep's clean-up of a person who left, expiry on the list and the context, and the secure-origin check on the custodian routes.
- Four statements in `deploy/RECOVERY.md` and `deploy/KUBERNETES.md` and two comments said what the code does not do.

Left, each needing a sentence the owner has not approved: a failed Join on the settings page drops its error when the list changed (already under Task 5 above); the prompt opens the space without a word when a Join found escrow no longer active; a custodian banned or lowered in the middle of a set-up or a join answers "Not found". Not tested: that a failed clean-up of a leaver does not fail the removal (`apps/server/src/auth/scim.ts`).

### After the merge (2026-12-03)

Pull request 32 merged as `76706c7`. Looked into afterwards, and built in the pull request after it:

- **The secret-sharing library stays at 0.0.4.** Its installed source matches the registry tarball and the tag `v0.0.4`. No audit covers 0.0.4: Cure53 read a beta commit and Zellic read 0.0.2. The one code change in 0.0.4 undoes the fix for Cure53's finding PVY-01-002, which had forced each polynomial's top coefficient to be non-zero; coefficients drawn uniformly, zero included, are the scheme as Shamir gave it. `combine` returns a wrong key silently for bad shares, and the server refuses a rebuilt key that does not match the stored verifier (`WRONG_KEY`). No advisory was found in OSV, GitHub or npm on 2026-12-03. Not verified: upstream's own account of the revert, and whether a vulnerability two people asked to report privately in upstream issue 37 exists.
- **Call 27 is reworded: names stay in the audit log.** A row without the person would hide nothing, because the person's own named `personal.unlocked` or `personal.setup` row is written beside it (read in the routes, not run), and the counts change as an administrator watches. Bitwarden's event log ties "enrolled in account recovery" and "withdrew from account recovery" to the member (read at `bitwarden.com/help/event-logs/`, 2026-12-03). The prompt and the settings' Join form now say "Owners and administrators can see whether you joined or refused."
- **The request-code sentence is reworded** to "Either one is enough to finish the request. Without both, it cannot be finished."
- **Three behaviours nothing had run now have tests**, each checked by removing the behaviour: `a person who puts off the prompt while an answered request is open still replaces the key in the same visit` (`apps/web/e2e/escrow.spec.ts`), `a rotation with shares while an answered request is open completes it on the record` and `a removal whose share clean-up fails still removes the member, and logs it` (`apps/server/src/http/routes/escrow.test.ts`). Not run: an unlock with an answered request open while escrow is not active for the person, and the directory's deactivation with a failing clean-up.

## For the owner, after building

The eight items of "For the owner" are each built as written. The owner approved them on 2026-12-03 with the plan.

1. Naming a custodian takes whoever deploys, and a restart. Built as written (`server escrow.test.ts`: `a pending key comes into use when the settings name it`, `an administrator who signs in as a custodian changes nothing`). "A mistake in the settings deletes nothing" now holds for a mistyped user id too (`a start with a custodian's user id mistyped is refused, and deletes nothing`).
2. A person who holds no shares may refuse. Built as written (`a person who holds no shares may refuse, and one who holds shares may not`), and the refusal needs the key (`refusing needs the right key, and a wrong one records nothing`).
3. Full coverage needs one more custodian than the threshold. Built as written (`with exactly threshold custodians, a custodian sets up with codes only and is not prompted`).
4. The person reads their own record on their settings page. Built as written (`escrow.spec.ts`: `two custodians bring a person back`).
5. A custodian learns account dates about a person who asks. Built as written (`the custodian sees an administrator's reset from 40 days ago on the request`).
6. A recovery re-encrypts the person's whole space. Built as written, and a recovery whose rotation did not finish asks for it at the next unlock through the page (`escrow.spec.ts`: `the shares the custodians used open nothing afterwards`, `a recovery whose tab closed before the rotation demands it at the next unlock`). What stays open is below.
7. A notice about a released share stays for 30 days. Built as written (`after a release, an unlocked seen leaves the notice on`; `core escrow.test.ts`: `31 days after the last release the notice is off`).
8. Handover and withdrawal are left out. Not built.

### Copy he did not approve

The plan's sentence "Keep using this browser: the request can only be finished here." became false once a code could finish a request elsewhere. The controller wrote three pieces of copy in its place, in `apps/web/src/pages/AskCustodians.tsx`:

1. In the ask paragraph: "Keep using this browser, and keep the request code below. Either one is enough to finish the request. Without both, it cannot be finished." (the last two sentences reworded with the owner's word on 2026-12-03; they read "Without one of them the request cannot be finished.") **Changed 2026-12-03:** the sentence now depends on the state, and "Without both, it cannot be finished." became "With neither, you have to start a new request." (vault plan, Task 8, entries 1 and 1b).
2. Under it, once: "Your request code: CODE" and "Keep it somewhere only you can reach. It is not sent to the server and cannot be shown again." **Changed 2026-12-03:** "Write it down or save it somewhere only you can reach." (vault plan, Task 8, entry 2).
3. Where the browser does not hold the key: "If you kept the request code, type it to finish this request here.", with a field "Request code" and a button "Use the code". **Changed 2026-12-03:** the sentence stays, the button reads "Use the request code", and the request code is offered before a new request (vault plan, Task 8, entry 3).

Two more were written during Task 6's fix round, for states the plan did not have:

4. Where the server's key differs from the browser's: "This request does not match the key this browser made. Do not read any code to the custodians. Start a new request, and tell an owner." **Changed 2026-12-03** (vault plan, Task 8, entry 4).
5. Where the rotation fails, under the heading "Replace your key": "Your personal space is open with your new passphrase, but your key was not replaced. Replace it in your personal settings, so the shares the custodians used stop working." **Changed 2026-12-03:** the sentence depends on whether the space is open after the failure (vault plan, Task 8, entry 5).

The final fixes reuse existing sentences in new places, and add two page sentences and two log messages:

6. The rotation after a recovery now runs under the heading "Replace your key", where it ran under "Choose a new passphrase". **Approved 2026-12-03** (vault plan, Task 8, entry 6).
7. The rotation a completed recovery leaves due, and the rotation after the custodians changed, show the heading "Replace your key", the custodians, the prompt's sentence "Continue makes new shares for these custodians and deletes the old ones." and a "Continue" button. **Changed 2026-12-03** on the rotation's own screen; the prompt keeps the sentence (vault plan, Task 8, entry 7).
8. Above the rotation a completed recovery leaves due: "A recovery of your personal space through the custodians was completed, and your key has not been replaced since. It is replaced now, before your personal space opens, so the shares the custodians used stop working." **Changed 2026-12-03** (vault plan, Task 8, entry 8).
9. When that rotation fails, in place of sentence 5: "Your personal space is open, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings, so the shares the custodians used stop working." **Changed 2026-12-03:** the sentence depends on whether the space is open after the failure (vault plan, Task 8, entry 9).
10. A start under `escrow` refused for an unknown user id logs "RECOVERY_CUSTODIANS entry <n> names no user. Correct its user id, or take the entry out if that person's account was deleted." **Approved 2026-12-03** (vault plan, Task 8, entry 10).
11. Under `codes`, an unknown user id logs "escrow: custodian <n> in RECOVERY_CUSTODIANS names no user", and the start goes on. **Changed 2026-12-03:** both log lines name the entry and say what to do (vault plan, Task 8, entry 11).
12. The audit page shows a recovery row's request id as "request <id>". **Approved 2026-12-03** (vault plan, Task 8, entry 12).

Task 5 also wrote short lines the plan did not give: the settings' lines, the custodian code step, a busy status and the nine audit labels. They are listed in that task's report.

### For him to know or decide

1. **The commits were made and pushed once he unlocked signing** (pull request 32). When this was written: the ssh signing agent (1Password) refused, so Task 6 was staged and Task 7 and the final fixes were unstaged. The first push passed CI (`CI` 47113674612, `Desktop` 47113674541, `kubernetes` 47113674416, at commit `aeacccf`).
2. **The closed-tab gap is narrowed, not closed** (item 6). The next unlock through the page replaces the key. A client that unlocks without the page, an attacker's own client, and an unlock with a recovery code do not. Until the real member next unlocks by passphrase through the page, the shares the custodians saw rebuild the key in use.
3. **No audit covers the secret-sharing library as published.** See the commits above. It is his to accept, or to have the library's arithmetic read by someone qualified. The final security review read `newCoefficients` and judged the uniform top coefficient to be the textbook scheme, by reasoning. The build went on with 0.0.4, and the guide says what is and is not covered.
4. **Call 27 against the audit log. Decided 2026-12-03: the names stay, call 27 is reworded, and the page tells the person.** Call 27 said administrators see counts only. That holds for the escrow tables and the Members page. Calls 8 and 10 put who joined, refused, asked and released in the audit log, which owners and administrators read. The other choice is audit rows with no subject for `escrow.joined` and `escrow.refused`.
5. **A share sealed to a lost key that the settings still name counts as usable.** A person left with exactly a threshold of shares, one of them to the lost key, can open a request that nobody can complete. One more custodian than the threshold covers it.
6. **Taking a custodian out of the settings deletes their key row,** as the plan's sweep says. Putting the entry back does not restore it: the person makes a new key. A person who only made a key and was never named keeps it.
7. **Under `escrow`, a start is refused while an entry names a user who does not exist,** a deleted account included. Whoever deploys takes a custodian's entry out before the account is deleted. Under `codes` the entry is only logged.
8. **The owner role reads four columns of `auth."user"`.** The final security review read the grant and judged it sound.
9. **A failing recovery-view route blocks every unlock on that browser,** under `codes` too.

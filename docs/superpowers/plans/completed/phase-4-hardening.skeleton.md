# Phase 4: Hardening (skeleton)

**Status:** Built. The phase was planned as four plans, all built and merged by 2026-12-03: Kubernetes (PRs 28 and 29), identity (PR 31), recovery (PR 32) and vault (PR 37). Each section below says what was built and what was not done. Every "Done when" line is met. The four plans are beside this file in `plans/completed/`.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, sections "Sign-in and membership", "Personal-space encryption" and "Deployment".
**Research so far:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Better Auth" and "Encrypting the personal space". The research for this phase, done on 2026-12-01, is under "Phase 4 research" in the same file and in `docs/superpowers/research/phase-4/`. It answers the list under "To research before planning" and leaves choices for the owner.
**Depends on:** Phase 1. The vault also needs phase 3, because its guarantee holds only in the signed desktop app.

## Goal

Make the product fit a real organization's deployment and identity setup, and add the strongest privacy option.

This phase is several independent pieces. The full plan may split it.

## What will be built

**Kubernetes** (built 2026-12-02, plan: `docs/superpowers/plans/completed/2026-12-02-phase-4-kubernetes.md`)
- A Helm chart for the server, with probes, secrets, an ingress and a migration job.
- Guidance for the database, backups and the personal-space pepper as a cluster secret.
- As built: the chart is `deploy/chart/` and the guidance is `deploy/KUBERNETES.md`. The migration is an init container, not a job, so the old pod is gone before a schema changes. The chart creates no Secret: the operator makes them and names them. What building changed is in the plan's "Revision after building".
- Not done: publishing. `.github/workflows/server-release.yml` is built and has never published. No tag `server-v0.1.0` exists, and the first release waits for the owner's tag.

**Identity** (built 2026-12-02, plan: `docs/superpowers/plans/completed/2026-12-02-phase-4-identity.md`)
- SAML single sign-on, through the same Better Auth plugin that provides OpenID Connect in phase 1.
- SCIM, so an identity provider creates and deactivates users automatically.
- An owner adding and editing identity providers in the UI. Phase 1 takes them from the deployment only.
- Passkey sign-in.
- As built: one pull request, number 31, not the four that were planned, by the owner's word. The guide is `deploy/IDENTITY.md`. An owner adds SAML providers only, and OpenID Connect providers stay in the deployment. SCIM tokens are deploy-time secrets. Passkeys are off by default. The directory never deactivates the last active owner. What building changed is in the plan's "Revision after building".
- Not done: no real directory and no identity provider but Keycloak 26.8.2 has been run. Entra is the owner's to run or to ask for, by the steps in the guide's last section. The plan's "For the owner, after building" holds two questions, two notes and one open item for him.

**Recovery** (built 2026-12-03, plan: `docs/superpowers/plans/completed/2026-12-03-phase-4-recovery.md`)
- The recovery mode as a per-deployment setting, shown to every user before they write anything.
- Organization escrow as the second mode: a recovery key split between two or more named custodians, with every use logged and visible to the affected user.
- As built: three deploy-time settings, `RECOVERY_MODE`, `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS`. The guide is `deploy/RECOVERY.md`. No recovery key exists: each person's own key is split in their browser, and each share is sealed to one custodian's key. A custodian is named by user id and key fingerprint, by whoever deploys, and a key counts only while the settings name it. A recovery ends in a new key for the person. What building changed is in the plan's "Revision after building".
- In CI at commit `aeacccf`, the pull request's first push: `CI` 47113674612, `Desktop` 47113674541 and `kubernetes` 47113674416 passed. The fixes from the pull request's review came after it. Not done: no browser but Chromium, no ceremony in the desktop window, and no real deployment has been run. One gap is narrowed and open in part: between a completed recovery and the new key, which the next unlock through the page now forces, but a client that unlocks without the page does not. The plan's "For the owner, after building" holds twelve lines of copy he did not approve and nine items for him.

**Vault** (built 2026-12-03, plan: `docs/superpowers/plans/completed/2026-12-03-phase-4-vault.md`)
- A third tier of personal notes, encrypted and decrypted only on the user's device. The server stores ciphertext and never receives the key.
- The assistant, server search and the connector cannot read vault notes.
- Search over vault notes on the device.
- As built: on branch `phase-4-vault`, with the recovery pages' copy (that plan's Task 8), merged as PR 37, `be85849`. The guide is `deploy/VAULT.md`. The key and every vault note's text exist only in the desktop app's main process and its vault window, `app://vault`, whose pages ship in the app and reach no network. The key rests on each computer wrapped under a vault passphrase. The vault recovery key is the key itself, with a four-bit check, and a second computer joins with it only. The server holds ciphertext and one check value per person. A setting, `VAULT`, on by default. What building changed is in the plan's "Revision after building".
- Not done: a person at a Windows computer, a second real computer, a pod and the vault window in a packaged build were never run. The desktop end-to-end suite, vault tests included, passed on `windows-latest` in CI run 47266938680. The owner answered the plan's "For the owner, after building" on 2026-12-04 (that plan's "Answered on 2026-12-04").

## Already decided

- Recovery defaults to user-held recovery codes. Escrow is an option an organization turns on.
- The vault's guarantee holds only in the signed desktop app. In a browser, the server could serve code that leaks the key, and the product says so. As built, it holds in the app's vault window only, whose pages ship in the app: the notes window shows the server's pages, as a browser does.
- The tier column already exists from phase 1.
- SCIM deactivation deletes sessions only, so our code revokes membership, OAuth grants and the personal-space key as well.
- Passkey unlock of the personal space is offered only where it is proven to work. The passphrase stays the dependable method.
- The eleven owner decisions of 2026-12-01, marked "phase 4" in the spec's "Owner decisions" table: who may change identity providers, SCIM and membership, the public server image, four on escrow and purge, and four on the vault.
- One server replica. The spec lists several replicas as later and not committed.
- The phase is planned as four plans, in this order: Kubernetes, identity, recovery, vault.

## Known from research

- The SSO plugin handles SAML, and SCIM plugs into its user-resolution hook (reported). SCIM needs native database transactions, and passed on the embedded database (ran it).
- Providers defined at deploy time cannot be edited through the runtime provider API (reported). Supporting both kinds means deciding which wins.
- Better Auth's audit log and self-service SSO onboarding belong to its paid service (reported). We write our own audit log.
- Bitwarden and 1Password give SSO users device keys with an organization recovery path (reported). That is the prior art for escrow.
- Synced passkeys have reported mismatches between devices in the feature that derives a key from a passkey (reported).
- Confidential computing needs specific hardware or clouds and does not fit ordinary Kubernetes (reported).

## Done when

- A Helm install passes its probes. **Met (2026-12-02)** by job `install` of workflow `kubernetes`, on a throwaway kind cluster: run 46951607268, on the branch head `9afc5b4`, in which `changes`, `render`, `install` and `cloudnative-pg` all passed and the `install` log holds `every check passed` (read with `gh run view` and in its log). What was not run is in the spec's "Open and unverified".
- A user deactivated in the identity provider loses access and their unlocked key within one request. **Met (2026-12-02)** by the test `one request ends everything` in `apps/server/src/auth/deprovision.test.ts`, on PGlite and PostgreSQL, in job `check` of workflow `CI`: run 47014324577, on commit `b194609`, and run 47030284250, on commit `680251e` (read with `gh run view`). The directory in that test is the test's own SCIM requests. No real directory has been run: see the spec's "Open and unverified".
- The server never receives a vault key, shown by inspecting every request the desktop app sends. **Met (2026-12-03), CI run id: 47266938680.** It passed locally and in CI on `macos-latest` and `windows-latest`, at `d5f1764`, the head that PR 37 merged as `be85849`. The test `the server never receives a vault key` in `apps/desktop/e2e/vault.spec.ts` runs the app in connect mode behind a recording proxy through a whole vault's life on two data folders: make, write, read, search, show the key again, delete and restore, a screen lock, export, a passphrase change, lock, unlock, quit, recover, delete. It searches every recorded request, the server's logs, two dumps of its database, both app logs and the addresses given to the system browser for the vault key, the vault recovery key, both passphrases and a canary, each in nine encodings. Nothing was found in 79 requests. With the key seeded into the request that makes the vault, the test failed by name (research record, "Vault plan, Task 7"). It samples plaintext through one canary: the argument for plaintext is that the vault window reaches no network. What was not run is in the spec's "Open and unverified".
- An escrow recovery cannot happen without two custodians, and the affected user can see that it happened. **Met (2026-12-03), CI run id: 47113674612.** One custodian is not enough: in the database, `closing completes with two stored answers and cancels with one, or with two releases and no answer` and `one share is refused` (`packages/core/src/keys/escrow.test.ts`, `apps/web/src/crypto/escrow.test.ts`); on the server, `an unlock after two stored answers completes the request` and `two releases with no answer stored do not complete it` (`apps/server/src/http/routes/escrow.test.ts`); in Chromium, `one custodian is not enough` (`apps/web/e2e/escrow.spec.ts`). The person sees it: `a release returns the share sealed to that custodian and records it`, `a person reads the releases about them and nobody else's` and `after a release, an unlocked seen leaves the notice on` in the same server and database files, and `two custodians bring a person back` in the browser, which reads the completed request with both custodians' names on the person's settings page and the notice still shown. The database, server and browser tests ran on PGlite and PostgreSQL, on one machine, and in CI run 47113674612. What was not run is in the spec's "Open and unverified".

## To research before planning

- Escrow: how the key is split, where shares live, the custodian ceremony, and what a user sees.
- Whether an organization can change recovery mode after people have written notes, and what that does to existing keys.
- Vault multi-device: how a second device gets the key without the server seeing it. Answered by the vault plan: the person types the vault recovery key. A transfer between devices is not built.
- Helm conventions for the migration job, and whether to support an operator-managed database.
- Running more than one server replica, which unlock state in memory prevents today. This may belong here.
- Which identity providers to test by hand, and their SAML and SCIM quirks.
- A legal-hold and data-retention position for departed members' encrypted notes.

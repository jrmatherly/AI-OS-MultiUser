# Phase 4 research: recovery and escrow

Date: 2026-12-01. Research for the "Recovery" list of `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`. It records findings and options. It is not a plan and nothing here is built.

Status words, as in `../2026-11-28-multi-user-aios-research.md`:

- **Ran it:** a script or command produced the result.
- **Checked at source:** the cited page or file was read directly for this claim.
- **Reported:** a researcher read the source and reported it. Nobody re-read it.
- **Not verified:** stated by a secondary source, or inferred.

The scripts are in `scripts/recovery/`, copied from the session's scratch folder. They ran on Node 24.22.3, not in a browser. Each script is under 60 lines and its behaviour is described where it is cited.

Settled by the owner and not reopened here: recovery is a per-deployment setting, the default is user-held recovery codes, an organization may turn on escrow, escrow is a key split between two or more named custodians with every use logged and visible to the affected user, and an administrator can never read a personal space through the app, an impersonated session, the database or a backup.

## The key hierarchy today

From the code. Paths are relative to the repository root.

**The data key**

- Each user has one random 32-byte data key. The browser makes it. `apps/web/src/crypto/keys.ts:27`, `apps/web/src/personal.ts:223-242`.
- It seals every revision of every personal note with AES-256-GCM. The associated data is owner, note and revision. `packages/core/src/crypto/aead.ts:68-78`, `:93-99`.
- A fixed check text sealed under the data key is stored as the verifier. The server uses it to tell a right key from a wrong one. `packages/core/src/keys/user-keys.ts:57`, `:111-116`, `:332-366`.

**The passphrase wrap**

- The browser derives a key from the passphrase with Argon2id, from `hash-wasm` 4.13.0. Default cost is 64 MiB and 3 passes. `apps/web/src/crypto/kdf.ts:2`, `:10-14`, `:40-72`.
- That key wraps the data key with AES-KW, 40 bytes. `apps/web/src/crypto/keys.ts:30-39`.
- The server wraps the 40 bytes again under the pepper with AES-256-GCM. The associated data is `user_keys` and the user id. `packages/core/src/keys/user-keys.ts:119`, `:159-171`, `packages/core/src/crypto/pepper.ts:9-20`.
- The result is stored in `app.user_keys.wrapped_dek`, beside the salt, the Argon2id settings and the verifier. `packages/core/src/db/migrations/0005_user_keys.ts:11-20`.
- The pepper is 32 bytes from `PERSONAL_KEY_PEPPER`, an environment variable or a mounted secret. It is never in the database. `packages/core/src/config/config.ts:55-58`, `deploy/compose.yaml:15`.

**The recovery codes**

- Eight codes per user, each 26 base32 characters, 130 bits. The browser makes them. `apps/web/src/crypto/keys.ts:77`, `:110-138`.
- HKDF-SHA-256 over a code, salted with the user id, gives two things: an AES-KW key that wraps the data key, and a 256-bit proof. `apps/web/src/crypto/keys.ts:80-104`.
- The server stores, per code: the AES-KW wrap, wrapped again under the pepper with the row as associated data, and the SHA-256 of the proof. `packages/core/src/keys/user-keys.ts:120-121`, `:172-178`, `packages/core/src/db/migrations/0005_user_keys.ts:22-29`.
- The codes are shown once and the user types one back. `apps/web/src/pages/PersonalSetup.tsx:9-72`.

**What a code proves and how it is spent**

- The client sends the proof to `POST /api/personal/recovery/:index`. It tries each of the 8 slots in turn. `apps/web/src/personal.ts:362-383`, `apps/server/src/http/routes/personal.ts:344-371`.
- The proof shows the sender holds the code. A session alone cannot spend a code, so an administrator who reset a password cannot burn them. `packages/core/src/keys/user-keys.ts:368-393`.
- A right proof marks the code used with a conditional update, and returns the AES-KW wrap. The `personal.recovery-used` audit row commits in the same transaction. `packages/core/src/keys/user-keys.ts:394-413`, `apps/server/src/http/routes/personal.ts:354-363`, `:214-240`.
- The browser unwraps the data key with the code's key, asks for a new passphrase, stores the new wrap and unlocks. `apps/web/src/pages/PersonalUnlock.tsx:162-226`, `apps/server/src/http/routes/personal.ts:296-306`.

**Where a data key exists in the clear**

- In the browser, during set-up, unlock, a passphrase change, a code replacement, a rotation and a recovery. Each function zero-fills it before returning. `apps/web/src/personal.ts:22-27`.
- In the server's memory while a session is unlocked, keyed by session, dropped after 900 idle seconds by default. `packages/core/src/keys/unlock-store.ts:37-102`, `packages/core/src/config/config.ts:59`.
- In the body of the requests that carry it: unlock, passphrase, rotate and code replacement. `apps/server/src/http/routes/personal.ts:130-132`, `:391-412`.
- Nowhere else. So a new wrap of an existing user's key can be made only at one of those moments. This is why "the next unlock" appears in every finding below.

**Rotation, purge and the database's own limits**

- Rotation makes a new data key, re-seals every revision, and replaces the wrap, the verifier and all 8 codes in one transaction. `packages/core/src/keys/user-keys.ts:245-299`.
- The application role may select, insert and update key rows, and only its own, by row-level security. It holds no DELETE. `packages/core/src/db/migrations/0005_user_keys.ts:7`, `:30-44`.
- The only delete is `app.purge_personal`, a security-definer function. It needs an owner or admin and a target who is no longer a member. `packages/core/src/db/migrations/0006_purge_personal.ts:10-31`, `apps/server/src/http/routes/admin.ts:140-169`.

**The audit log**

- Insert-only for the application role, hash-chained, and a trigger refuses a row that does not chain onto the head. `packages/core/src/db/migrations/0004_audit_log.ts:8-59`, `packages/core/src/audit/audit.ts:122-184`.
- Each row is also written as one log line after commit. `packages/core/src/audit/audit.ts:175-183`, `apps/server/src/http/routes/personal.ts:238`.
- Who may read: owners and admins read every row. Team members read rows that carry their team id. Nobody else reads anything. `packages/core/src/db/migrations/0004_audit_log.ts:23-26`.
- So today a plain member cannot read a row about themselves. `personal.*` rows carry no team id.
- The row types are a fixed list with no escrow or setting types. `packages/core/src/audit/audit.ts:5-28`.

**Settings**

- Every setting comes from the environment or a mounted secret. `packages/core/src/config/config.ts:35-64`.
- There is no settings table. The app tables are notes, note revisions, bootstrap state, audit log, user keys, recovery codes and attempt counts. Read from the `create table` statements under `packages/core/src/db/migrations/`.
- `GET /api/personal/status` answers configured, unlocked, codes left and idle seconds. It says nothing about a recovery mode. `apps/server/src/http/routes/personal.ts:267-279`.

**What the user is told today**

- The set-up page says: "If you lose both the passphrase and your recovery codes, nobody can open these notes, not even an administrator." `apps/web/src/pages/PersonalSetup.tsx:104-108`.
- The privacy sentence says administrators and anyone holding the database or a backup cannot read the notes. It shows on set-up, unlock and transfer. `apps/web/src/copy.ts:2-3`, `apps/web/src/pages/PersonalUnlock.tsx:304`, `apps/web/src/pages/Transfer.tsx:196`.
- With no codes left, a wrong passphrase is answered with a sentence that says the notes cannot be recovered. `apps/web/src/pages/PersonalUnlock.tsx:26-27`, `:308`.
- All three are false once escrow is on.

## Findings: escrow designs

Four designs are compared. Names used below:

- **A1.** One deployment key pair. Each user's data key is wrapped to the public key. The private key is split with Shamir among custodians and rebuilt for a recovery.
- **A2.** As A1, but the private key is never rebuilt. Each custodian does a partial decryption and the parts are combined (threshold ElGamal).
- **B.** No deployment key. Each user's data key is split with Shamir. Each share is sealed to one custodian's own public key.
- **C.** No Shamir and no library. For each pair of custodians the data key is split in two by XOR, and each half is sealed to one of the pair.

| Finding | Source | Status |
|---|---|---|
| A 2-of-3 Shamir split of a 32-byte key round-trips for every pair of shares. Each share is 33 bytes. | `shamir.mjs` in the scratch folder | Ran it |
| Combining a share with a share from another split gives a wrong key and no error. The caller needs its own check. The stored verifier is that check. | `shamir.mjs`; `packages/core/src/keys/user-keys.ts:332-366` | Ran it |
| Design B works end to end with WebCrypto and one small library: split, seal each share to an X25519 key, two custodians open their share and re-seal it to the recovering person's one-time key, that person combines. No custodian holds more than one share at any moment. | `flow.mjs` | Ran it |
| In design B a custodian can hand a stored share to a successor alone, by opening it and sealing it to the successor's key. No other custodian and no user is needed. | `flow.mjs` | Ran it |
| Design A2 works on P-256: two partial decryptions combine to the wrap's secret, and the private key is never rebuilt. It needs point addition and scalar arithmetic, which WebCrypto does not expose. | `threshold.mjs`, with `@noble/curves` 2.4.0 | Ran it |
| In A1 the rebuilt private key opens every user's wrap. Whoever's browser rebuilds it once can read every personal space from then on, given the database and the pepper. A recovery for one person exposes everyone. | Reasoning from the design | Not verified by a run. It follows from the construction. |
| In B and C a recovery rebuilds one user's data key and nothing else. | `flow.mjs`, and reasoning | Ran it for B |
| In B, C and A2 the data key can be rebuilt only in the recipient's browser. Custodians see one share or one partial result. The server relays ciphertext. | `flow.mjs`, `threshold.mjs` | Ran it |
| In every design, the threshold number of custodians who also hold the stored wraps can rebuild keys offline. No log is written, because no server is involved. This is true of any k-of-n scheme. It is a cryptographic fact, not a design flaw of one option. | Reasoning | Not verified by a run |
| If escrow wraps are wrapped again under the pepper, as every other wrap is, two custodians and a database copy are not enough. They also need the pepper. | `packages/core/src/crypto/pepper.ts:9-20`; reasoning | Checked at source for how the pepper wrap works. The escrow use of it is a proposal. |
| The deployment guide tells operators to restore the secrets with the database, always. So in practice a person who can restore a backup often holds both. | `deploy/README.md:313` | Checked at source |
| A custodian's private key can be derived from a typed code with HKDF and imported into WebCrypto. The public half comes back from the key's JWK. This is the same pattern as today's recovery codes. A 130-bit code cannot be guessed offline. | `wrap.mjs` | Ran it |
| A custodian key wrapped under a passphrase and stored on the server could be guessed offline by anyone with the database and the pepper. This is the "known weaker point" of the design, but for a key that opens every user's share. | `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md:212`; reasoning | Not verified by a run |
| A custodian key must not be wrapped under the custodian's own data key. The server holds that key in memory while the custodian is unlocked. | `packages/core/src/keys/unlock-store.ts:65-83` | Checked at source |
| Hardware keys as the protection would use the passkey PRF extension, which the spec lists as unproven in Electron and across synced devices. | `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md:49`, `:346` | Reported, by the earlier research |
| The audit row for a release can commit in the same transaction as the release, as `personal.recovery-used` does today. | `apps/server/src/http/routes/personal.ts:214-240`, `:354-363` | Checked at source |
| The database can enforce this, not only the route. Give the application role no SELECT on the escrow share table. Return a share only through a security-definer function that also records the release. `app.purge_personal` is the existing pattern. | `packages/core/src/db/migrations/0006_purge_personal.ts:10-31` | Checked at source for the pattern. The escrow function is not built or run. |
| The log makes tampering evident, not impossible, for someone who owns the database. The spec already says so. | `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md:194-195` | Checked at source |
| The affected user cannot read their own audit rows today. "Visible to the affected user" needs a new read policy, or a separate notice, or both. | `packages/core/src/db/migrations/0004_audit_log.ts:23-26` | Checked at source |
| The server cannot authenticate a custodian's public key to a user. A database owner could swap in their own. 1Password states the same limit of its own design. | 1Password Security Design, Appendix A.3, `agilebits.github.io/security-design/leopard.html` | Checked at source |
| Unlock already refuses an impersonated session. The same guard fits a recovery request and a custodian's release. | `apps/server/src/http/session.ts:66` | Checked at source |
| An administrator who resets a member's password can sign in as that member and start an escrow request. Nothing cryptographic stops this. The custodians checking who is asking, outside the app, is the control. | `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md:204`, `:212`; reasoning | Not verified by a run |

### Each design in detail

**Where keys live and what protects them**

| | A1 | A2 | B | C |
|---|---|---|---|---|
| Stored per user | One wrap to the deployment public key | One wrap to the deployment public key | n sealed shares, one per custodian | Two sealed halves per pair of custodians: 2 for n=2, 6 for n=3, 12 for n=4 |
| Stored per deployment | The public key | The public key | Each custodian's public key | Each custodian's public key |
| Each custodian keeps | One share of the private key | One share of the private key | Their own private key | Their own private key |
| Protection of what the custodian keeps | A code, a file or a passphrase, as chosen in "What the plan must decide" | Same | Same | Same |

**The ceremony to create it**

- A1 and A2: someone generates the key pair and deals the shares. That browser holds the whole private key for a moment. Avoiding a dealer needs distributed key generation, which is a protocol of several rounds between custodians. All custodians must take part before escrow can start.
- B and C: each custodian, alone and at any time, opens a page, is shown a code once, types it back, and the browser sends the public key. No custodian needs another. Escrow starts when enough have enrolled.

**A custodian leaves or loses their key**

- A1 and A2: the threshold number of remaining custodians re-split the private key. No user is needed, so users who never come back stay covered. In A1 this rebuilds the key in one place again. Old shares still fit the old key. To make them useless, a new key pair is needed, and then every user must unlock once to be wrapped to it.
- B and C, leaving in good order: the leaver hands each share to a successor, alone (ran it). Every user stays covered at full margin.
- B and C, key lost: the lost shares are gone. Each user is re-split to the current custodians at their next unlock. A user who never unlocks again keeps n minus 1 shares. With 2 of 3 that is still recoverable, with no margin left.
- C with two custodians has no margin at all. One lost key ends escrow for everyone until each person unlocks again.
- In every design a removed custodian still holds what they held. Deleting their rows from the database does not reach backups. Only rotating a user's data key makes old shares open nothing in the current database.

**One recovery, step by step (design B, the member has lost passphrase and codes)**

1. The member signs in and chooses "Ask the custodians". The browser makes a one-time key pair and sends the public half. The server stores a request and writes an audit row. The member sees a short fingerprint of the public key.
2. The member contacts two custodians outside the app and reads them the fingerprint.
3. Custodian one signs in, opens the request, checks the fingerprint with the member, and types their custodian code. Their browser fetches their sealed share for that member, opens it, seals it to the one-time key and sends it. The server writes an audit row naming the custodian and the member. Plaintext at this moment: one share, in that custodian's browser. One share says nothing about the key.
4. Custodian two does the same.
5. The member's browser fetches the two re-sealed shares, opens them and combines them. Plaintext at this moment: the data key, in the member's browser only.
6. The browser sends the key to the server, which checks it against the verifier, as on any unlock. The member chooses a new passphrase and gets new recovery codes, through the routes that exist today. The server writes a completion row.

The server sees the data key only at step 6, as it does on every unlock. The custodians never see it.

A1 differs at step 3 to 5: the shares of the private key are combined in someone's browser, and that browser then holds the key to every space. A2 has the same steps as B with partial decryptions in place of shares. C has the same steps as B with two halves.

**Can a use be hidden from the affected user?**

- Through the app, no, if the release function and the audit row commit together and the database refuses a read of the share table by any other path. This rests on the server and the database behaving. It is not cryptographic.
- From a database owner, a hidden release is evident later, not impossible. The chain breaks if a row is removed. The log line written to an external sink is the copy the database owner cannot edit.
- Outside the app, yes, always. Custodians at the threshold, holding the stored wraps and the pepper, need no server. Nothing can log that.
- So the honest statement to users is: "Every recovery made through this app is recorded and shown to you. Two custodians who also obtained the server's data and secrets could recover without the app, and that would leave no record."

**Could two colluding custodians and a database copy read every space silently?**

- With no pepper layer on the escrow wraps: yes, in every design.
- With the pepper layer: not with the database alone. With the database and the pepper: yes, in every design, for every user who has escrow wraps.
- A1 adds a worse case: after one legitimate recovery, a single person may hold the whole private key.
- The mitigations are policy: custodians should not be the people who can read the database and the secrets, and the product can say so when custodians are named. The product cannot enforce who has access to the cluster.

## Findings: libraries and WebCrypto

| Finding | Source | Status |
|---|---|---|
| The client uses `hash-wasm` 4.13.0 for Argon2id and WebCrypto for everything else: AES-KW, AES-GCM, HKDF, SHA-256, random bytes. | `apps/web/package.json:14`, `apps/web/src/crypto/kdf.ts:2`, `apps/web/src/crypto/keys.ts` | Checked at source |
| The server uses Node's WebCrypto for AES-256-GCM. | `packages/core/src/crypto/aead.ts:1`, `:21-42` | Checked at source |
| `@noble/hashes` 2.4.0 and `@noble/ciphers` 2.4.0 are in the lockfile as dependencies of other packages. Nothing in the product imports them. `@noble/curves` is not in the lockfile. | `pnpm-lock.yaml:667-675`; no `@noble` line in any `package.json` | Checked at source |
| WebCrypto alone can seal bytes to an X25519 or a P-256 public key: a one-time ECDH key, HKDF-SHA-256, AES-256-GCM. A wrong context string fails to open. A sealed 33-byte share is 93 bytes with X25519 and 126 with P-256. | `wrap.mjs` | Ran it, on Node 24.22.3 |
| WebCrypto alone can wrap an AES key with RSA-OAEP-3072, the shape Bitwarden uses. The wrap is 384 bytes. | `wrap.mjs` | Ran it, on Node 24.22.3 |
| WebCrypto has no Shamir sharing and no threshold decryption. Shamir needs a library or about 60 lines of field arithmetic written by hand. | The SubtleCrypto algorithm list, `developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveBits`; `threshold.mjs` needed a library | Checked at source |
| X25519 in WebCrypto: Chrome and Edge 133, Firefox 130, Safari 17, Node 16.17. | `mdn/browser-compat-data`, `api/SubtleCrypto.json`, `deriveBits.x25519` | Checked at source |
| The server's sealed-wrap length limit is 40 to 128 bytes, so a 93-byte sealed share fits the existing bound. | `apps/server/src/http/routes/personal.ts:86-97` | Checked at source |

Candidate libraries, read from the npm registry on 2026-12-01 with `npm view`:

| Library | Version | Registry entry last changed | Dependencies | Audit status | Note |
|---|---|---|---|---|---|
| `shamir-secret-sharing` (Privy) | 0.0.4 | 2025-01-10 | None | The README says it was audited by Cure53 and by Zellic. It gives no date, commit or version for either. | GF(2^8), works on `Uint8Array`, uses only `crypto.getRandomValues`. The README says true constant time is not realistic in JavaScript. No GitHub release is listed. Ran it. |
| `@noble/curves` | 2.4.0 | 2026-08-27 | `@noble/hashes` 2.4.0 | Trail of Bits audited 2.3.0 in August 2026, scope "everything". Earlier: Cure53 on 1.6.0, Kudelski on 1.2.0, Trail of Bits on 0.7.3. 2.4.0 is one release after the last audit. | Needed only for A2. It has FROST threshold signing. It has no threshold decryption, so A2's protocol would be ours and unaudited. Ran it. |
| `@hpke/core` | 1.10.1 | 2026-11-08 | `@hpke/common` | Not checked | The standard way (RFC 9180) to seal to a public key. An alternative to the hand-composed sealing in `wrap.mjs`. Not run. |
| `secrets.js-grempe` | 2.0.0 | 2022-06-26 | None | Not checked | Older, string based, 1.4 MB unpacked. Not run. |
| `shamirs-secret-sharing-ts` | 1.0.2 | 2022-05-17 | `randombytes` | Not checked | Not run. |
| `sss-wasm` | 0.4.0 | 2024-10-23 | None listed | Not checked | Not run. |

Statuses for this table: versions and dates are Ran it (`npm view`). The two audit statements are Checked at source (the README of `github.com/privy-io/shamir-secret-sharing`, and the Security section of `github.com/paulmillr/noble-curves`). Nobody here read an audit report itself.

## Findings: prior art

| Finding | Source | Status |
|---|---|---|
| Bitwarden account recovery stores each member's encryption key encrypted to the organization's public key. To recover, an administrator's client decrypts the organization private key, then the member's key, and wraps it under a new master password. | `bitwarden.com/help/account-recovery/` | Checked at source |
| One person is enough in Bitwarden: any owner, admin or custom role with "Manage account recovery". Only an owner can recover an owner. The page describes no second approver. | Same page | Checked at source |
| Bitwarden logs enrolment, withdrawal, the reset and the member's new password. The member receives an email. Enrolment can be automatic by policy, and a member can withdraw. | Same page | Checked at source |
| Bitwarden trusted devices: each device has its own key pair. An administrator approves a new device by encrypting the member's key to a one-time public key the device sent with its request. Requests expire after a week. It requires account recovery to be on. | `bitwarden.com/help/about-trusted-devices/` | Checked at source |
| That one-time request key is the same idea as step 1 of the design B recovery above. | Comparison | |
| 1Password stores a copy of every vault key encrypted to the recovery group's public key. The group's private key is encrypted to each member's own public key. Any one member can recover. | 1Password Security Design, "Restoring a user's access to a vault", `agilebits.github.io/security-design/restore.html` | Checked at source |
| 1Password states that recovery group members have, cryptographically, access to every vault key in the group, and that only server policy keeps them from the data. | Same document, Appendix A.2, `agilebits.github.io/security-design/leopard.html` | Checked at source |
| 1Password's server sends the group-encrypted key to the recovering member only after the person has re-created their account, emails the person when recovery starts, and cancels the recovery if the person signs in with their old credentials. | `agilebits.github.io/security-design/restore.html`; `support.1password.com/recovery/` | Checked at source |
| 1Password states a malicious server could hand users dishonest public keys and obtain vault keys with little chance of detection. | Appendix A.3 | Checked at source |
| HashiCorp Vault splits its unseal or recovery key with Shamir among key holders, and can encrypt each share to that holder's PGP public key. Changing holders or the threshold is a rekey, which needs the current threshold of shares. | `developer.hashicorp.com/vault/docs/concepts/seal` | Checked at source |
| Vault is the model for A1: one key, split, rebuilt on one machine. It guards a service's storage key, not one person's privacy from the operators. | Comparison | |
| PreVeil "approval groups" split a user's key with Shamir among named approvers. The organization picks the members and the threshold (the example is 3 of 5). Recovery: the employee starts it, approvers are notified, enough provide their pieces, the account is recovered with new keys. | `preveil.com/blog/understanding-preveils-approval-groups/` | Checked at source |
| Each PreVeil approver's piece is encrypted under that approver's public key. | A search summary of PreVeil's support pages | Reported |
| PreVeil is the closest product found to design B. What the user sees, and what happens when an approver leaves, are not described on the page read. | Same blog page | Checked at source |
| Neither Bitwarden nor 1Password needs two people. The owner's two-custodian requirement is stricter than both. | The pages above | Checked at source |

## Findings: the setting

| Finding | Source | Status |
|---|---|---|
| Every existing setting is deploy-time. The spec says sign-in methods are "all configurable at deploy time", and UI editing of identity providers arrives in phase 4. | `packages/core/src/config/config.ts:35-64`; spec lines 78, 183 | Checked at source |
| The spec calls recovery "a deployment setting, shown to each user before they write anything". | Spec line 216 | Checked at source |
| A personal note cannot be written before set-up, because the server needs a key in memory to seal it. So the set-up page is the one place that is always "before they write anything" for personal notes. | `apps/server/src/http/routes/personal.ts:59-78`, `:280-295` | Checked at source |
| The mode alone can live in the environment. The custodians' public keys cannot: they are made in a browser by named people. So escrow needs database state whichever way the mode is set. | Reasoning from design B and C | Not verified by a run |
| If the mode is in the environment, the server must remember the last mode it saw, or it cannot tell users that it changed. One row would do. `app.bootstrap_state` is the existing one-row pattern. | `packages/core/src/db/migrations/0003_bootstrap_state.ts:8-27` | Checked at source |
| A mode an administrator can flip in the UI lets one administrator turn escrow on and name custodians. A mode in the environment moves that power to whoever deploys. In a small organization that is the same person. Either way the control is that users are told. | Reasoning | Not verified |
| The desktop app in standalone mode has one user and no custodians. Escrow has no meaning there. | `apps/server/src/standalone.ts:23`, spec line 67 | Checked at source |
| Recovery requests and releases would be database rows. They add no in-memory state, so they do not make the single-replica limit worse. | Reasoning from the design; spec line 218 | Not verified |

What a user must be shown and acknowledge, by mode. These are the facts the copy must carry. The wording is the plan's.

| Mode | Before set-up | Acknowledge |
|---|---|---|
| Codes (default) | What is on the page today: lose the passphrase and the codes and nobody can open the notes. | Typing one code back, as today. |
| Escrow | That this organization has turned on escrow. The names of the custodians. How many must act together. That they can recover the space without the passphrase. That each recovery through the app is recorded and shown to the user. That custodians who also obtained the server's data and secrets could recover with no record. Whether custodians may recover the space of someone who has left (see "For the owner"). | An explicit step naming the custodians, stored with the version of the custodian list it was given for. |
| Escrow, when the custodian list changes | The old and new names, before the user's key is split to the new list. | Again, for the new version. |

## Findings: changing mode

| Finding | Source | Status |
|---|---|---|
| Turning escrow on cannot cover anyone at once. A wrap needs the data key, and the key exists only while its owner is unlocked or unlocking. | "Where a data key exists in the clear" above | Checked at source |
| Coverage is per user and starts at that user's first unlock, set-up, passphrase change or rotation after escrow is on and enough custodians have enrolled. | Same | Checked at source |
| Never covered: a person who has already lost their passphrase and codes, a person who never comes back, and a member who has already left. Escrow cannot rescue anyone who lost access before it was turned on. | Same | Checked at source |
| The server already knows who has a key row and when it last changed. A count of covered and uncovered people can be shown to administrators without exposing anything. | `packages/core/src/db/migrations/0005_user_keys.ts:11-20` | Checked at source |
| For people who wrote notes under the codes-only promise, turning escrow on changes that promise. They must be shown the change before their key is split. Whether they may refuse is an owner choice. | Spec line 216; "For the owner" | |
| Turning escrow off means deleting every escrow wrap. The application role holds no DELETE, so this needs a security-definer function, as purge does. | `packages/core/src/db/migrations/0005_user_keys.ts:44`, `0006_purge_personal.ts:10-31` | Checked at source |
| Deletion cannot be proven. Rows deleted today are still in every backup taken before, and the custodians still hold their keys. | Reasoning; `deploy/README.md:286-313` | Not verified by a run |
| The only cryptographic end to old escrow wraps is rotating each user's data key. After that the old wraps open nothing in the current database. Rotation exists today and needs the user's passphrase. | `packages/core/src/keys/user-keys.ts:245-299`, `apps/web/src/personal.ts:307-352` | Checked at source |
| Even after rotation, a backup from before holds old ciphertext and old escrow wraps together. Custodians with that backup and the pepper can still read what was written up to then. This ends only when those backups are destroyed. | Reasoning | Not verified |
| Rotation re-seals every revision in one transaction, and takes the personal lock. Its cost on a large space was not measured here. | `packages/core/src/keys/user-keys.ts:259-293` | Checked at source |
| What each user is told when escrow goes off: the date, that the stored escrow copies were deleted from the live database, that backups made before that date still contain them, and that rotating their key (offered on the spot) makes the deleted copies useless for anything written afterwards. | Proposal from the findings above | |
| Changing the custodian list is the same problem as turning escrow on: coverage under the new list arrives per user at next unlock. A handover by the leaving custodian avoids it (ran it in `flow.mjs`). | `flow.mjs` | Ran it |

## Findings: departed members

Neither the author of this file nor the owner is a lawyer. This section lists options and what each commits the product to. It is not legal advice.

| Finding | Source | Status |
|---|---|---|
| Today a departed member's ciphertext is kept until an administrator purges it. The administrator can delete and can never read. | Spec line 192; `packages/core/src/db/migrations/0006_purge_personal.ts:10-31` | Checked at source |
| Purge deletes the notes, the revisions, the key row and the codes from the live database. It does not touch backups. | `0006_purge_personal.ts:23-28`; `deploy/README.md:286-313` | Checked at source |
| Without escrow, the organization holds a departed member's notes and cannot read them. Only the former member can, with a passphrase or a code, and they can no longer sign in. In effect nobody can. | Spec lines 192, 211 | Checked at source |
| With escrow on, the escrow wraps of a departed member remain. Custodians could recover that space unless the wraps are deleted when the member is removed. This is the new fact escrow brings. | Reasoning from the designs | Not verified by a run |
| A departed member cannot sign in, so "visible to the affected user" cannot be met by a page in the app. Mail is the only route, and SMTP is optional. | Spec lines 182, 192 | Checked at source |
| Recovery for a departed member has no "member's own browser" to rebuild the key in. The recipient would be another named person. That is a different act from helping someone back into their own notes. | Reasoning from the recovery steps above | |
| GDPR Article 17(1)(a) gives a right to erasure when data are no longer needed for their purpose. Article 17(3)(b) and (e) lift it where processing is needed for a legal obligation or for legal claims. | `gdpr-info.eu/art-17-gdpr/` | Checked at source |
| Many places require employers to keep some employment records for fixed periods, and a party that expects litigation is generally expected to preserve relevant material. The periods and tests differ by country and by kind of record. Whether a person's private notes count is a legal question. | General knowledge | Not verified |
| Keeping ciphertext nobody can read preserves it but cannot produce it. With escrow the organization gains the ability to read, and may with it gain a duty to produce what it could not before. | Inference | Not verified |
| Purge alone may not satisfy an erasure request while backups hold the ciphertext. Without escrow those backups are unreadable to the organization. With escrow they are readable by the custodians until the backups expire. | Inference from the two rows above | Not verified |

What pulls each way:

- **Towards keeping and being able to read:** records retention, a litigation hold, an investigation, handing work over after someone leaves.
- **Towards deleting and not being able to read:** the right to erasure, data minimisation, and the anti-goal in the spec that the personal space is the member's own.

The options, and what each commits the product to:

| Option | What it means | Commits the product to |
|---|---|---|
| 1. Escrow serves the member only | Removing a member deletes their escrow wraps in the same step. Custodians can never recover a departed member's space. Retention means keeping ciphertext that nobody can read. | The simplest promise to users: escrow is for getting you back in, and nothing else. An organization with a duty to produce a leaver's notes cannot. The deletion does not reach backups. |
| 2. Custodians may recover a leaver's space, with a record | Wraps are kept after removal. A recovery names a recipient and a reason, needs the threshold of custodians, is logged, and a notice is mailed to the former member where mail is set up. | The set-up page must say this before anyone writes. The product becomes a tool for reading a former employee's private notes. With no SMTP the person is never told. |
| 3. A hold flag | Wraps are deleted at removal unless an administrator has placed a hold on that member first. A hold is logged, shown to the member while they are still a member, and blocks purge. | Two paths to build and explain. A hold must be placed before the member is removed, which matches how holds work in practice. |
| 4. A deployment sub-setting | The organization chooses between 1 and 2 at deploy time. Users are shown which. | Two behaviours to test and document. The choice is on the organization, where the legal duty lies. |

Purge also needs a decision under any option: whether a hold blocks it, and whether purge should be offered, or run on a timer, to answer erasure requests. The spec today has purge by hand only.

## Comparison of the escrow designs

| Requirement | A1: deployment key, rebuilt | A2: deployment key, threshold decryption | B: per-user Shamir to custodian keys | C: XOR halves per pair |
|---|---|---|---|---|
| Needs two custodians | Yes | Yes | Yes | Yes |
| One administrator cannot read, through the app, database or backup | Yes, until the first recovery. After it, whoever rebuilt the key can. | Yes | Yes | Yes |
| A recovery exposes only the affected user | No | Yes | Yes | Yes |
| Custodians never see a data key | No. The rebuilt key opens every one. | Yes | Yes | Yes |
| Every use through the app logged and shown to the user | Yes, by the server | Yes, by the server | Yes, by the server | Yes, by the server |
| Use outside the app can be made impossible to hide | No | No | No | No |
| Two custodians and a database copy, no pepper | Cannot read, if wraps are peppered | Same | Same | Same |
| Two custodians, database and pepper | Read everyone, silently | Read everyone, silently | Read everyone, silently | Read everyone, silently |
| Browser needs | WebCrypto and a Shamir library | `@noble/curves` and a protocol of our own | WebCrypto and a Shamir library | WebCrypto only |
| Audited building blocks | Shamir library audited per its README | Curve library audited. The threshold protocol would not be. | Shamir library audited per its README | Nothing beyond WebCrypto. The composition is ours. |
| Set-up ceremony | All custodians together, or a dealer who sees the key | A dealer who sees the key, or distributed key generation | Each custodian alone | Each custodian alone |
| Custodian replaced | Threshold re-split. No users needed. | Threshold re-share. No users needed. | Handover by the leaver, or per user at next unlock | Handover by the leaver, or per user at next unlock |
| Users who never return stay covered after a custodian's key is lost | Yes | Yes | With one less share | With one less pair. None, with two custodians. |
| Any threshold | Yes | Yes | Yes | Two only |
| Rows per user, 3 custodians | 1 | 1 | 3 | 6 |
| Fits today's hierarchy | Adds a new kind of key above all users | Same | One more wrap of the data key, beside the passphrase wrap and the codes | Same as B |
| Ran here | Shamir part only | Core arithmetic | End to end, in Node | Not run. It is B's sealing with XOR in place of Shamir. |

## What the plan must decide

Each has a recommendation. The builder can choose otherwise.

1. **Which design.** Recommend B. It is the only one that rebuilds nothing wider than one user's key, needs no ceremony with everyone present, and ran end to end with WebCrypto and one audited library with no dependencies. A1 fails the anti-goal after its first use. A2 needs an unaudited protocol of our own. C is B with a hand-made split, saves one small library, and is fixed at a threshold of two. C is the fallback if the Shamir library is refused in review.
2. **Sealing to a public key.** Recommend X25519 with HKDF-SHA-256 and AES-256-GCM through WebCrypto, as `wrap.mjs` does, with the row and purpose as associated data in the way `pepperWrap` binds its context. P-256 is the fallback if any target browser lacks X25519. `@hpke/core` is the alternative if the plan prefers a standard construction to a composed one.
3. **What protects a custodian's private key.** Recommend a custodian code: 26 base32 characters, shown once, typed back, with the key pair derived from it by HKDF. It reuses the recovery-code pattern and its input handling, stores nothing secret on the server, and cannot be guessed offline. A passphrase-wrapped key stored on the server is weaker. A hardware key is unproven here.
4. **Where the shares are made.** Recommend the browser, at set-up and at unlock, after the user has acknowledged the current custodian list. The server holds the key at unlock and could do it with less code, but then nothing the user saw stands between a changed custodian list and their key being split to it.
5. **Pepper the escrow shares.** Recommend yes, with table, user and custodian as context, as every other wrap has. It is what makes a database copy and two custodians not enough.
6. **Enforce the record in the database.** Recommend no SELECT on the share table for the application role, and a security-definer function that returns a share only to its custodian, only for an open request, and records the release in the same transaction. Then no code path in the server can release a share without a record.
7. **How the affected user sees it.** Recommend three things: a read policy that lets a user read audit rows whose subject is themselves, for the escrow types at least; a notice at next sign-in that stays until dismissed; and mail when SMTP is set. New audit types are needed for: mode changed, custodian enrolled, custodian removed, handover, request opened, share released, recovery completed, request expired, wraps deleted.
8. **Where the mode lives.** Recommend the environment for the mode and the threshold, as every other setting, default `codes`. Recommend the database for custodian public keys, the version of the custodian list, the last mode seen, and each user's acknowledgement. The server compares the environment to the last mode seen at start, records a change, and asks every user to acknowledge again.
9. **Who names custodians.** Recommend naming them in deploy-time configuration by email, with each named person enrolling their own key in the UI. A custodian list editable in the UI is a smaller build and lets one administrator replace it. See also "For the owner", item 3.
10. **Recovery codes in escrow mode.** Recommend keeping them. Set-up does not change, the member can recover alone without a ceremony, and the Automation folder's recovery (spec line 99) keeps one rule to follow. Escrow is then the path for someone who lost both.
11. **The recipient's one-time key.** Recommend a non-extractable key kept in the browser's IndexedDB, with a fingerprint the member reads to the custodians. If the browser's storage is cleared, the member opens a new request. A second typed code would work across devices and is one more thing to lose.
12. **Request lifetime and replay.** Recommend that a request expires after a week (Bitwarden's figure), that a custodian's re-sealed share is stored on the request so a lost answer can be fetched again, and that a successful unlock with the passphrase cancels an open request (1Password's rule). The phase 1 question about a code spent by a lost answer (spec line 370) does not arise.
13. **What the custodian is shown.** Recommend showing, on the request, the member's recent account events: an administrator's password reset, a new sign-in method, the request's age. An administrator who reset a password to pose as a member is the attack the custodian is there to stop.
14. **Guards on the routes.** Recommend the same as unlock: a session read fresh from the database, never an impersonated one, HTTPS only, and excluded from request logging.
15. **Turning escrow off.** Recommend deleting all shares through a security-definer function, one audit row with the count, a notice to every user that states what deletion does not reach, and an offer to rotate on the spot.
16. **Copy.** The three sentences listed under "What the user is told today" must depend on the mode. The privacy sentence is shared by three pages.
17. **Standalone.** Recommend that the desktop app's embedded server refuses escrow mode at start.
18. **A coverage view for administrators.** Recommend counts only: how many members have shares for the current custodian list and how many do not.

## For the owner

Choices the owner decisions do not already settle.

1. **Departed members.** With escrow on, may custodians recover the space of someone who has left? The options are in the table under "Findings: departed members".
   - Option 1 (never) costs the organization the ability to produce a leaver's notes, and is the easiest promise to keep to users.
   - Option 2 (yes, with a record) costs the plain meaning of "personal", and with no mail set up the person is never told.
   - Option 3 (only under a hold placed before removal) costs a second mechanism.
   - Option 4 (a setting) costs two behaviours to build, test and explain.
2. **People who wrote notes before escrow was turned on.** May they refuse?
   - Must accept to unlock again: simplest. A person who objects is locked out of their own notes until they accept.
   - May refuse and stay on codes only: the organization gets partial coverage and a per-user flag to build.
   - May refuse and export first: one unlock with no shares made, then the choice. More to build, and the fairest to someone who wrote under the earlier promise.
3. **May an administrator be a custodian?** Two administrators who are both custodians can together read any personal space, which sits close to the anti-goal.
   - Forbid it: the promise is cleanest. A small organization may not have two other people.
   - Allow it with a plain warning to users when custodians are shown: workable anywhere. The promise becomes "no one administrator".
4. **Purge and retention.** The spec has purge by hand, at an administrator's choice, with no time limit. Should the product add a retention period after which a leaver's space is purged automatically, or stay as it is? A period helps with erasure and works against a hold. Staying as it is leaves both to the organization.

## Spikes the plan should schedule

| Spike | What would settle it |
|---|---|
| The sealing and the Shamir split in real browsers | Run `shamir.mjs`, `wrap.mjs` and `flow.mjs` as a page in Chromium, Firefox and WebKit through the existing Playwright set-up, and in the desktop app's window on Electron 45. |
| A non-extractable X25519 key kept in IndexedDB | Store one, reload the page, and open something sealed to it, in the same four places. The desktop window loads from a custom scheme, so check that IndexedDB persists there. |
| The release function | Write the security-definer function on PostgreSQL and on PGlite. Show that the application role cannot select the share table, that a release with no open request fails, and that a release leaves a record in the same transaction. Check how that record joins the hash chain, which is computed in TypeScript today. |
| A user-readable audit policy | Add the policy and run the catalog suite on both engines. Check that a member sees only rows whose subject is themselves and that `verifyAuditChain` still refuses non-administrators. |
| Start-up with a changed mode | Start with `codes`, write notes as two users, restart with `escrow`, and confirm the change row, the acknowledgement prompt and per-user coverage on next unlock. Then the reverse. Run it on a database that already holds data, as the server rules ask. |
| Rotation on a large space | Time `rotateUserKey` on a space with a few thousand revisions on both engines, since "turn escrow off" may send many users through it. |
| The Shamir library's audits | Find the Cure53 and Zellic reports, and note which commit each covered against the 0.0.4 tarball. |
| Custodian handover in bulk | Time a handover of a few thousand shares in a browser, and decide whether it needs paging. |

## Not checked

- Nothing ran in a browser or in Electron. Every script ran on Node 24.22.3.
- No database was started. Every statement about a new table, policy or function is a proposal.
- The Chromium version inside Electron 45.5.0 was not read. X25519 needs Chromium 133 or later.
- No audit report was read, only each project's own statement that audits exist.
- Whether `hash-wasm` or `@hpke/core` has been audited.
- The npm "last changed" dates are the registry entry's, not necessarily the last publish.
- Bitwarden's security whitepaper, and its fingerprint-phrase check during approval. The two help pages were read.
- PreVeil's own architecture whitepaper. One blog page was read, and one claim is from a search summary.
- Other products that split recovery between named people. None beyond PreVeil and Vault were looked for in depth.
- Every legal statement beyond the text of GDPR Article 17. Retention periods and litigation-hold rules were not looked up for any country.
- How the Automation folder's key (spec lines 99, 287-288) should follow an escrow mode. That folder is not built yet.
- How SCIM deprovisioning, also phase 4, should trigger the deletion of escrow shares under option 1 or 3.
- Distributed key generation for A1 or A2. It was described, not run.
- Design C was not run on its own.
- Whether Windows or older Safari versions in use at a given organization fall below the X25519 versions listed.

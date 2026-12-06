# Phase 4 research: the vault

Date: 2026-12-01. Research for the Vault part of `../../plans/completed/phase-4-hardening.skeleton.md`. It designs nothing. The status words are those of `../2026-11-28-multi-user-aios-research.md`:

- **Ran it:** a script or command produced the result.
- **Checked at source:** the cited page or file was read directly for this claim.
- **Reported:** a researcher read the source and reported it. Nobody re-read it.
- **Not verified:** stated by a secondary source, or inferred.

Code lines are at commit `22d5d2d`. The scripts are in `scripts/vault/` (`enrol.mjs`, `search.mjs`), run on Node 24.22.3 on an Apple Silicon Mac, and run again by the controller with the same results. They were copied there from the session's scratch folder, in case the plan wants them kept. Nothing was run in Electron, and nothing on Windows.

## What the desktop window runs today

One notes window, one address, two upstreams.

- The notes window always loads `app://aios/personal` (`apps/desktop/src/main.ts:462`), on the session `aios` (`main.ts:291`, `:436`), sandboxed and context-isolated (`main.ts:437-439`).
- The `app` scheme on that session is served by one handler, which forwards every request to the current upstream (`apps/desktop/src/transport/handler.ts:104-122`). It serves no file of its own.
- **Standalone:** the upstream is the embedded server on a socket (`main.ts:497`). That server serves the web UI from `<app>/web` inside the signed package (`main.ts:486-488`; `apps/desktop/scripts/stage.mjs:23` copies `apps/web/dist` there; `electron-builder.yml` packs `web/**` into the asar, with asar integrity on). So in standalone every script the window runs ships inside the signed app.
- **Connect:** the upstream is `{ kind: "https", origin }`, the organization's server (`main.ts:601`). The same handler sends the page's request to `<server><path>` (`transport/forward.ts:45-49`) and hands the answer back (`forward.ts:56-83`). So in connect mode the window's HTML and JavaScript are whatever the organization's server answers for `/personal` and `/assets/*` (`apps/server/src/http/app.ts:135-158`). None of it comes from the signed app.
- The content security policy is a response header the server sets (`app.ts:41-46`, `:57-62`). `fromUpstream` copies every header except `set-cookie`, `location` and three hop-by-hop ones (`forward.ts:64-79`), so in connect mode the server chooses the policy the window runs under.
- The page's requests go out almost as written. The handler drops `cookie`, `origin`, `host`, `x-launch-token`, `x-real-ip` and `x-forwarded-*`, sets its own, and forwards the path, query, other headers and body (`forward.ts:15-49`, `handler.ts:107-113`).
- What the page cannot reach today: cookies (kept in the main process, `forward.ts:68`), and in connect mode any preload. The preload `window.aiosDesktop` is attached in standalone only (`main.ts:440-443`), and its two channels are refused unless the sender is `app://aios/` in standalone (`apps/desktop/src/ipc.ts:102-113`, enforced at `main.ts:959-966`).
- The only pages that ship in the app and never touch a server are the shell pages: `app://shell/` on the session `shell`, three files read from the package (`main.ts:129-133`, `:1185-1196`), with their own policy `default-src 'none'; script-src 'self'; style-src 'self'` (`apps/desktop/src/shell/index.html:5-8`) and their own preload (`apps/desktop/src/preload-shell.cts`). They are built by `tsc` alone, with no bundler (`apps/desktop/package.json:11`).
- Everything the app sends anywhere: the upstream session's `net.request` (`handler.ts:51`), the address check on the session `probe` (`main.ts:1003`), the sign-in code exchange (`apps/desktop/src/connect/client.ts:237`), the updater's requests to GitHub (`apps/desktop/src/update.ts`), and `shell.openExternal` through one gate (`apps/desktop/src/harden.ts:18-38`).

Consequence: in connect mode the notes window is a browser tab with the cookies moved out. A server operator can serve it code that reads anything the page can read and sends it back through the page's own requests. The spec's sentence "the vault's guarantee holds only in the signed desktop app" is not true of the app as built. It becomes true only if vault plaintext and the vault key stay out of that window.

## Where the crypto runs

| Finding | Source | Status |
|---|---|---|
| In connect mode the notes window runs server-served code, with a server-chosen content security policy | `main.ts:462`, `:601`; `forward.ts:45-49`, `:64-79`; `app.ts:41-46` | Checked at source |
| Option (a), crypto in the main process and plaintext handed to the server-served page: the key is safe, the plaintext is not. The page can put plaintext in the path, query, headers or body of any request, and the handler forwards it to the server. No policy the app sets can stop this, because the one place the page must be allowed to reach (`connect-src 'self'`, which is `app://aios`) is the server | `forward.ts:26-50`; `handler.ts:107-122` | Checked at source (the code path); the conclusion is reasoning |
| A request filter in the handler does not close it either. The page legitimately sends free text to the server (an organization note's body, a search query: `apps/server/src/http/routes/notes.ts:113-134`, `search.ts:20`), so a filter cannot tell a save from an exfiltration | same | Not verified (reasoning) |
| Option (b), a vault window whose code ships in the app, is the pattern the shell pages already use: own session, own files from the package, own preload, own policy | `main.ts:343-369`, `:1185-1196`; `shell/index.html` | Checked at source |
| The shell build has no bundler and no Markdown renderer. The web UI has both (`marked`, `dompurify`). A vault window built like the shell pages would need a renderer and an editor written again, or the web UI built with a second entry and shipped in `web/` | `apps/desktop/package.json:11`; `apps/web/package.json:13-15` | Checked at source |
| Option (c), the whole web UI from the app in connect mode, costs little to ship: the built web UI is already in every package for standalone. The handler would answer non-`/api/` paths from `<app>/web` and forward only `/api/*` | `stage.mjs:23`; `main.ts:486-488`; `app.ts:152-158` shows the same split on the server | Checked at source (the files are there); the handler change is not built |
| (c) ties the web UI's version to the app, not the server. The app updates from GitHub on its own clock. Nothing in the API states a version the UI could check | `apps/server/src/http/routes/health.ts`, `me.ts`: no version field found by `grep` | Checked at source |
| (c) alone leaves vault plaintext in the same origin as rendered shared notes. A script-injection bug in a shared note's Markdown would then run beside vault plaintext. (b) puts the vault on its own origin and session, where no shared note is ever rendered | `apps/web/src/markdown/render.ts`; spec, "Web UI" | Not verified (reasoning) |
| (c) also fixes something outside the vault: today a hostile server can capture the personal-space passphrase in the desktop app, exactly as in a browser. The spec says this about the browser only | spec, "What it does not stop"; `main.ts:601` | Checked at source |
| The main process can do the note crypto with the code the server uses: `sealNote` and `openNote` are plain `node:crypto` WebCrypto, and `@aios/core` is already a dependency of the desktop app | `packages/core/src/crypto/aead.ts:93-135`; `apps/desktop/package.json:25` | Ran it (`search.mjs` imports the built file and seals and opens notes in Node) |
| "The server never receives a vault key" can be tested with the recording server the connect tests already have: run the app against it, create a vault, write, read, search, add a second device, and assert that no request's URL, headers or body holds the key as raw bytes, hex, base64 or base64url, nor the vault passphrase | `apps/desktop/e2e/connect.spec.ts:51-52` (the recorder) | Checked at source (the recorder exists); the test is not written |
| That test does not show plaintext cannot leave. A recorder sees only encodings it looks for. A canary string in a vault note, searched for in every recorded request, catches a plain leak and nothing cleverer. The real argument for plaintext is structural: no server-served page ever holds it | reasoning | Not verified |
| The test must cover every way out, not only the notes window: the five listed under "What the desktop window runs today" | see above | Checked at source |

## The key at rest

| Finding | Source | Status |
|---|---|---|
| The app already seals its secrets with `safeStorage` behind a small interface (`Vault`: `available`, `seal`, `open`), writes them 0600 through a temporary file and a rename, and has a plain stand-in for tests | `apps/desktop/src/secrets.ts:6-10`, `:67-77`, `:80-90`; `main.ts:205-209` | Checked at source |
| That interface is named `Vault`. A vault tier needs another name for one of the two | `secrets.ts:6` | Checked at source |
| On macOS `safeStorage` content is protected from other users and other apps. On Windows it is protected from other users, "but not from other apps running in the same userspace" | electronjs.org/docs/latest/api/safe-storage | Checked at source |
| The synchronous `safeStorage` functions are deprecated and go in Electron 46. The app is pinned to 45 for Better Auth's plugin | same page; spec, "Calls made in this design" | Checked at source |
| So `safeStorage` alone is weak on Windows. Wrapping the vault key under a passphrase-derived key first, then sealing that wrap with `safeStorage`, covers both: malware of the same user needs the passphrase, and a copied file needs the keychain | reasoning from the row above | Not verified |
| Node 24.22 has `crypto.argon2` and `crypto.argon2Sync`. Whether Electron 45's Node has them is not checked. The web UI derives with `hash-wasm` and floors at 19 MiB and 2 passes | `node -e`; `apps/web/src/crypto/kdf.ts:6-7`; `apps/web/package.json:14` | Ran it (Node); Electron not checked |
| If the vault passphrase is the personal-space passphrase, a hostile server can already capture it: in connect mode the unlock page is server-served code. That is harmless while the wrapped vault key exists only on the device. It breaks the vault if the wrap is also stored on the server | `apps/web/src/pages/PersonalUnlock.tsx` runs in the server-served window; `main.ts:601` | Checked at source (where the page runs) |
| What the server stores for a personal note today, and would for a vault note: per note the id, owner, tier, head revision and three timestamps; per revision the number, author, time, size, a 12-byte nonce and the ciphertext. Path, title, tags and body are one JSON object inside the ciphertext | `packages/core/src/db/migrations/0002_notes.ts:34-55`, `:62-76`; `aead.ts:4-9`, `:93-99` | Checked at source |
| The tier column and its check exist. The database requires a tier on every personal note and forbids a clear path, title or search vector on one | `0002_notes.ts:39`, `:52-53` | Checked at source |
| The ciphertext is bound to owner, note id and revision number as associated data. The note id is made before sealing for that reason | `aead.ts:68-78`; `packages/core/src/notes/repo.ts:512`, `:543` | Checked at source |
| The server can never check a vault ciphertext. It can still withhold a revision or answer an older head. Associated data stops a swap between notes or revisions. It does not stop the server showing revision 3 as the head when 5 exists. Only a device-kept record of the last revision seen would | reasoning from `aead.ts:68-78` | Not verified |
| The owner may rewrite ciphertext and nonce of their own revisions, and nothing else. A re-seal under AES-GCM keeps the length, so the size check passes. A vault key rotation done on the device fits the database as it is | `0002_notes.ts:116-132`, `:182-189`; `aead.ts:101-118` | Checked at source |
| Path uniqueness for personal notes is enforced by the server opening every head under the key. It cannot do that for vault notes. The device must | `repo.ts:417-432` | Checked at source |
| One key per user or one per device: every product read below gives the user one data key and gives each device its own way to hold it. A key per device would need every note sealed once per device | Bitwarden, Signal, Apple, Matrix pages named below | Checked at source (the pages); the comparison is reasoning |

## A second device

Ran `enrol.mjs` on Node's WebCrypto: the new device makes a key pair with a non-extractable private key; the old device makes a one-time pair, derives a wrapping key with HKDF over the shared secret and both public keys, and wraps the 32-byte vault key with AES-KW; the new device unwraps the same 32 bytes. A relay that swaps the new device's public key produces a different comparison code.

| Finding | Source | Status |
|---|---|---|
| X25519: public key 32 bytes, wrap 40 bytes. P-256: public key 65 bytes, wrap 40 bytes. Both work in Node 24 WebCrypto with a non-extractable private key | `enrol.mjs` | Ran it |
| A 10-digit code from a hash of both public keys differs when the relay swaps a key. The code length and how a person compares it are not designed | `enrol.mjs` | Ran it |
| Signal links a device this way: the new device shows a QR code holding a locally made Curve25519 public key, the primary scans it and sends a message encrypted to that key, and history follows as an archive under a one-time 256-bit AES key. The server relays and cannot read | signal.org/blog/a-synchronized-start-for-linked-devices | Checked at source |
| Bitwarden "log in with device": the new device sends a per-request public key, the approving device shows a fingerprint phrase to compare, then "encrypts the account's User Encryption key using the Auth-request public key", and the new device decrypts locally | bitwarden.com/help/log-in-with-device | Checked at source |
| Bitwarden trusted devices: each device makes its own key pair, and the server stores the user key encrypted to each device's public key. New devices are approved from another device, by an administrator, or with the master password. Unapproved requests expire after a week | bitwarden.com/help/about-trusted-devices | Checked at source |
| 1Password: the Secret Key is "created on your own device", "We have no record of your Secret Key and can't recover it", and it is carried to a new device on the printed Emergency Kit, which also has a setup QR code | support.1password.com/secret-key-security, support.1password.com/emergency-kit | Checked at source |
| Apple: a new device joins iCloud Keychain by being sponsored by an existing device, which signs the new device's public key into the circle, or through recovery. Apple's servers store the signed circle and cannot decrypt the items | support.apple.com/guide/security/secure-keychain-syncing-sec0a319b35f/web | Checked at source |
| Matrix: secrets are encrypted under a key that is a recovery key or derived from a passphrase with PBKDF2, and stored in account data on the server. A device may also ask another for a secret; "clients should only share secrets with the user's own devices that are verified", and the answer is encrypted device to device | github.com/matrix-org/matrix-spec `content/client-server-api/modules/secrets.md` (the published page was too long to fetch) | Checked at source |
| Matrix and 1Password show both families: a server-stored wrap under a passphrase (Matrix secret storage) and a key that only the person carries (1Password, Signal's backup key). Bitwarden, Signal linking and Apple use device-to-device approval | the pages above | Checked at source |
| A passphrase-wrapped vault key stored on the server turns "the server never receives the key" into "the server can guess the passphrase offline, without limit". The pepper does not help here: the party the vault defends against holds the pepper. And see "The key at rest": if the passphrase is ever typed into a server-served page, no guessing is needed | spec, "Wrapping" and "A known weaker point"; reasoning | Not verified |
| The desktop app has no camera use and refuses every permission, so a QR code would be scanned by nothing. Two desktop apps would compare a typed or read code | `harden.ts:41-46` | Checked at source |
| The relay needs a new server route and table for pending enrolments (public key in, wrap out). Nothing like it exists | `apps/server/src/http/routes/` (file list) | Checked at source |
| Device-to-device transfer needs the old device online and at hand. A person replacing a lost laptop has no old device, so this method cannot be the only one | reasoning | Not verified |

## Losing every device

| Finding | Source | Status |
|---|---|---|
| Standard-tier recovery is eight one-time codes of 130 bits, each wrapping the data key, with the wraps stored on the server under the pepper | `apps/web/src/crypto/keys.ts:74-135`; `packages/core/src/keys/user-keys.ts:208`, `:374` | Checked at source |
| Those codes are made, shown and typed in the web UI, which in connect mode is server-served. A vault recovery key handled by that page would be exposed to the server | `apps/web/src/pages/PersonalSetup.tsx`, `PersonalUnlock.tsx`; `main.ts:601` | Checked at source |
| A carried key works with nothing new on the server if the vault key itself is what the person writes down, or if a wrap under a 256-bit random recovery key is stored on the server. A wrap under 256 random bits cannot be guessed, so storing it does not weaken the guarantee the way a passphrase wrap does. The wrap is 40 bytes | `enrol.mjs` | Ran it (the wrap); the security claim is reasoning |
| Signal: a 64-character recovery key made on the device, "never shared with Signal's servers", and "Losing it means losing access to your backup permanently" | signal.org/blog/introducing-secure-backups | Checked at source |
| Apple: Advanced Data Protection will not turn on without a recovery contact or a recovery key, and "Apple will not have the encryption keys to help you recover it" | support.apple.com/en-us/102651 | Checked at source |
| Escrow, as the skeleton describes it, is a recovery key split between custodians. Shares that let two custodians rebuild a vault key are something server-side that can read the vault, which the owner decision rules out. So by that decision escrow does not cover the vault, and an organization in escrow mode still has vault notes nobody can recover | spec, "Owner decisions", Personal space row; skeleton, "Recovery" | Checked at source (the documents); the reading is mine |
| A departed member's vault ciphertext is kept and purged like other personal notes: the purge deletes every personal note of the user whatever its tier | `packages/core/src/db/migrations/0006_purge_personal.ts:25` | Checked at source |

## Standalone

| Finding | Source | Status |
|---|---|---|
| In standalone the server is a child process of the same signed app, and the window's code ships in the package. There is no separate operator, so the vault's main threat does not exist there | `apps/desktop/src/standalone/server-process.ts`; `main.ts:486-488` | Checked at source |
| A vault still means something in standalone: the embedded server process holds the Standard key while unlocked and serves the local connector port from that same process. A vault key kept in the main process is out of reach of the connector, and later of the assistant and scheduled runs | `packages/core/src/keys/unlock-store.ts:37-50`; `deploy/DESKTOP.md` section 6; spec, tier table | Checked at source |
| A backup is the whole database plus `pepper`, `authSecret` and `password`, sealed under the backup key. Vault ciphertext is in the database, so it is in every backup. The vault key is not, unless the plan adds it | `apps/desktop/src/standalone/backup.ts:11-16`, `:50-52` | Checked at source |
| So a restore on a new computer brings back vault notes that nothing can open, unless the vault key travels in the backup or the person holds a vault recovery key. Putting the vault key in the backup makes the backup key open the vault. The backup key already opens everything else the computer holds except the passphrase-wrapped Standard key | same; `DESKTOP.md` section 5 | Checked at source (what a backup holds); the consequence is reasoning |
| A restore replaces `secrets.bin` and keeps the replaced one beside the replaced data. A vault key stored in a separate file would need the same treatment, or a restore would pair one install's vault key with another's notes | `DESKTOP.md` section 5, "Where a replaced data folder is kept" | Checked at source (the document); not checked in `first-run.ts` |

## Search on the device

| Finding | Source | Status |
|---|---|---|
| The server searches unlocked personal notes by opening the owner's 2,000 newest heads in pages of 20 and testing title, path and body against one escaped, case-insensitive regular expression, stopping at 20 hits. There is no index | `packages/core/src/notes/search.ts:86-136`; `repo.ts:346-402` | Checked at source |
| That function reads rows through a database transaction, so it cannot run on the device as it is. The matching and snippet part (`queryOf`, `plain`, `snippetOf`, about 30 lines) has no database in it and could be exported and reused. None of it is exported today | `search.ts:21-26`, `:92-100`, `:116` | Checked at source |
| Opening notes with core's `openNote` in Node: 2,000 notes of 4,000 characters in 43 ms; 10,000 in 203 ms; 50,000 notes of 2,000 characters in 915 ms; 2,000 notes of 50,000 characters in 117 ms | `search.mjs` | Ran it |
| A full scan with no hit over the opened notes: 0.9 ms for 8 MiB of text, 4.9 ms for 38 MiB, 8 to 12 ms for 95 MiB | `search.mjs` | Ran it |
| So an in-memory search needs no index at these sizes. The cost is fetching the ciphertext, not opening or scanning it. At the product's own export limit of 5,000 notes and 50 MiB per scope, the whole vault is about 50 MiB of text held in the main process. A rough ceiling of 100 MiB of text keeps the scan near 10 ms and the memory near twice the text | `search.mjs`; `packages/core/src/transfer/import.ts:13-14` | Ran it (the times); the ceiling is a judgment |
| The heap figures the script printed are not reliable (the sealed copies were still held). Memory was not measured properly | `search.mjs` | Not verified |
| No route returns personal ciphertext to a client today: every read opens it on the server. The device needs a new route that lists a user's vault revisions as ciphertext, ideally with "changed since" so a relaunch does not download everything | `apps/server/src/http/routes/notes.ts:97-154`; `personal.ts` route list | Checked at source |
| An encrypted on-disk index would save the download at each unlock and adds a second copy of derived plaintext to protect, rotate and delete. A plain encrypted cache of the ciphertext rows (which are already encrypted) gives most of the saving with no new secret | reasoning | Not verified |

## Server-side refusals

No code on the server reads `tier` today. The only mention outside the migration and the schema type is the literal `"standard"` on insert (`repo.ts:546`). A vault note would not leak through the places below, because the server has no vault key. It would break them: each opens every personal head under the Standard key, and a head that does not open throws `DecryptError` and fails the whole call.

| Place | What it does today | File and line | Status |
|---|---|---|---|
| Note row loader | `NOTE_COLUMNS` and `load` do not select `tier`, so no caller can tell a vault note from a Standard one | `repo.ts:93-102`, `:130-137` | Checked at source |
| `personalHeads` | Selects every live personal note of the owner and opens each. One query to filter by tier would fix list, search, export and the path check together | `repo.ts:353-373`, `:399` | Checked at source |
| List personal notes | Through `personalHeads` | `repo.ts:441-448`; route `notes.ts:98-112` | Checked at source |
| Read, update, delete, revisions by id | `requireKey` then `readText` under the Standard key. A vault id would answer 500 on read, and an update would write a Standard-sealed revision onto a vault note | `repo.ts:158-166`, `:465-477`, `:560-621`, `:777-843`; routes `notes.ts:121-154` | Checked at source |
| Create | Hard-codes `tier: "standard"`. No input carries a tier | `repo.ts:533-553`; `notes.ts:27-44` | Checked at source |
| Path check | `claimPath` opens every head | `repo.ts:422-432` | Checked at source |
| Server search | `searchPersonal` through `personalHeads`. Shared search reads `app.notes.search`, which the database forces to null for personal notes | `search.ts:108-136`; route `search.ts:22-28`; `0002_notes.ts:53` | Checked at source |
| Export | `exportScope` through `personalHeads` | `packages/core/src/transfer/export.ts:51-56`; route `transfer.ts:121-142` | Checked at source |
| Import | `saveByPath` calls `refreshPaths`, whose query takes every live personal note and opens the ones it does not hold, then `insertPersonal` | `repo.ts:656-681`, `:703-710`, `:746-754`; `packages/core/src/transfer/import.ts:348-357`; route `transfer.ts:51-120` | Checked at source |
| Key rotation | Re-seals every revision of every personal note of the user. A vault revision would throw and roll the rotation back, so a user with one vault note could never rotate | `packages/core/src/keys/user-keys.ts:245-299`, query at `:268-272` | Checked at source |
| Connector `read_note`, `update_note` | Safe today by a different rule: the connector passes no key, so any personal id answers "Not found" before any open | `apps/server/src/connector/tools.ts:278-284`, `:343-345`; `repo.ts:162-165` | Checked at source |
| Connector `list_notes`, `create_note`, `search_notes` | Take only `org` or `team`, and `canRead` refuses a personal target | `tools.ts:58-65`, `:160`, `:175`, `:246-255`, `:309-317` | Checked at source |
| The planned personal connector scope | The unlock store maps a caller to the Standard key so a linked connection can be added later. When it is, the tier check is what keeps vault notes out, since "no key" will no longer be the guard | `packages/core/src/keys/unlock-store.ts:2-14`; spec, "Connector" | Checked at source |
| Assistant and scheduled runs | Not built. They will read notes through the same repository functions, so a tier filter in `personalHeads` and `load` covers them if it is there first | spec, "Assistant", "Scheduled and background runs" | Checked at source (the spec) |
| The database | Row-level security lets the owner read and write any of their personal rows whatever the tier. Nothing in the database stops a Standard-sealed revision on a vault note. A trigger could not check it either: both are opaque bytes | `0002_notes.ts:160-167`, `:80-95` | Checked at source |
| Purge | Deletes all tiers alike, which is right | `0006_purge_personal.ts:25` | Checked at source |

The catalog test and the denial tests are in `packages/core/src/testing/suites.ts`. It inserts personal rows with a tier at lines 59, 231 and 427, and is where a "vault note is refused to every server reader" suite would sit.

## The browser

| Finding | Source | Status |
|---|---|---|
| The owner decision: the guarantee holds only in the signed desktop app, and "the product says so" about the browser. It does not say whether a browser may open a vault note | spec, "Personal-space encryption", Vault bullet; skeleton, "Already decided" | Checked at source |
| Opening a vault note in a browser needs the vault key in a server-served page. One such use gives a hostile server the key, and with it every vault note the user has and will write until they rotate. The exposure is not limited to the note opened | reasoning from "What the desktop window runs today" | Not verified |
| Apple's answer for the same problem: web access is off by default under Advanced Data Protection; when turned on, each visit is authorized on a trusted device, which for one hour uploads individual service keys for that web session | support.apple.com/guide/security/advanced-data-protection-for-icloud-sec973254c5f/web | Checked at source |
| The desktop app in connect mode shows the same web UI as a browser today. If vault notes open only in an app-shipped window, the web UI needs one behaviour for both: list that vault notes exist (count, sizes, dates are all the server knows, since titles are encrypted) and say where they open | `main.ts:462`; `0002_notes.ts:52-53` | Checked at source |
| The web UI cannot show a vault note's title in either place. Only the device can | `aead.ts:4-9` | Checked at source |

## What the plan must decide

1. **Where vault notes are shown and edited.** Recommend (b) with (a): the key and all vault crypto in the main process, and vault notes listed, read, edited and searched only in a window whose code ships in the app, on its own session and origin (`app://vault`), with a narrow preload. It is the only option where a server-served page never holds vault plaintext, and it keeps shared notes' Markdown out of the vault's origin. Build that window from `apps/web` as a second Vite entry shipped in `web/`, so the renderer and editor are not written twice. Do not hand plaintext to `app://aios` in connect mode under any policy.
2. **Whether to also do (c) for the whole web UI in connect mode.** Recommend a separate decision after the vault, not part of it. It would make the desktop app protect the Standard passphrase from a hostile server too, which the spec does not promise. Its cost is a version contract between an app that updates itself and a server the organization upgrades, and none exists.
3. **Key at rest.** Recommend both: wrap the vault key under an Argon2id key from a passphrase typed only in the app-shipped window, then seal the wrap with `safeStorage`, reusing the `Vault` interface and the write-then-rename of `secrets.ts`. `safeStorage` alone does not protect from other programs of the same user on Windows.
4. **One key per user.** Recommend one vault key per user, held per device. Rename either the tier's key or the `Vault` type in `secrets.ts` so the code has one meaning for the word.
5. **Payload and binding.** Recommend the same payload and associated data as Standard (`sealNote`, `openNote`), so title, path and tags stay inside the ciphertext and the main process reuses core's code. The device then owns path uniqueness.
6. **Server routes.** Recommend new routes that carry ciphertext only (create with a device-made id, append a revision on a base revision, list heads as ciphertext, changed since), and a tier filter in `personalHeads`, `load`, `refreshPaths` and the rotation query before any vault row can exist. Add a suite that puts a vault row in the database and runs list, read, search, export, import, rotate and each connector tool against it.
7. **Second device.** Recommend two methods: a carried recovery key (always works, needs no old device) and device-to-device transfer through a server relay with a compared code (convenient when the old device is at hand). X25519 with HKDF and AES-KW ran in Node. Build the carried key first: it is also the answer to losing every device.
8. **Search.** Recommend in memory in the main process, rebuilt at unlock, reusing the matching and snippet code exported from `search.ts`, with no on-disk index. State a limit near the export limit (5,000 notes, 50 MiB) and measure memory before raising it.
9. **Standalone.** Recommend the vault tier exists there, described honestly: it keeps notes from the local connector, and later from the assistant and scheduled runs, not from an operator. Decide whether the backup carries the vault key. Recommend it does not, and that the vault recovery key is what restores a vault, so a backup file plus its key never opens vault notes. Keep the vault key file with `secrets.bin` through a restore.
10. **Rollback.** Decide whether the device remembers the highest revision it has seen per vault note, to notice a server answering an old head. Recommend yes if the encrypted local cache in item 8's alternative is built, otherwise state it as a known limit.
11. **The done-when test.** Recommend a desktop browser test against the recording server that covers all five ways out of the app and searches every request for the key in four encodings, the passphrase, the recovery key and a canary note body. Say in the plan that it shows the key does not leave and only samples for plaintext.
12. **Rotation.** The personal-space rotate action must skip vault rows. A vault key rotation is a device action that rewrites ciphertext through the existing owner-update policy. Decide whether phase 4 builds it or only leaves room.

## For the owner

1. **May a wrap of the vault key under a passphrase be stored on the server?**
   - No (recommended). A second device needs the old device or the carried recovery key. "The server never receives the key" stays literally true.
   - Yes. A new device needs only the passphrase. The server operator can then guess the passphrase offline without limit, and gets it outright if the person ever types it into a page the server serves.
2. **What may a browser do with vault notes?**
   - Show that they exist and say they open in the desktop app (recommended). The guarantee has no exception to explain.
   - Open them after a plain warning. People without the app can read their vault notes. One use on a hostile server exposes the key and every vault note, not only the one opened, and the same page is what the desktop app shows in connect mode today.
3. **Recovery for the vault, and escrow.** The owner decision already means escrow cannot cover the vault. What is left to choose:
   - A recovery key the person keeps, required before the first vault note (recommended). Losing it and every device loses the vault notes for good, including in an organization that chose escrow.
   - No recovery at all. Simpler, and one broken laptop loses the notes.
4. **May an organization turn the vault tier off?** With it on, members can keep notes the organization can never recover or produce, whatever its recovery mode. An organization with retention or legal-hold duties may not accept that. Options: always available; a per-deployment switch (recommended, default on); off unless turned on.

## Spikes the plan should schedule

- **A vault window on its own session in Electron 45.** Show that `app://vault` served from the package, with a preload, cannot be reached from `app://aios` (no shared storage, no `postMessage`, no navigation), and that the server-served page cannot open or script it. The phase 3 transport prototype in `../phase-3-scripts/` is the starting point.
- **Argon2id in the main process.** Check whether Electron 45's Node has `crypto.argon2`. If not, time `hash-wasm` in the main process or a utility process at the web UI's settings.
- **The async `safeStorage` functions**, since the synchronous ones go in Electron 46 and a new key file should not be written with an interface about to be removed.
- **`safeStorage` on Windows.** Nothing in this app has run on Windows by a person. Confirm what another program of the same user can read.
- **The relay under attack.** With the enrolment route built, swap the new device's public key at the server and confirm the codes differ on screen and the transfer is refused.
- **Memory of an unlocked vault** at 5,000 notes and 50 MiB in the main process, measured with a heap snapshot, and time to fetch that much ciphertext from a server over a real network.
- **The recording test's reach.** Seed a deliberate leak (the key in a header, base64url) and confirm the test fails, once, as `server.md` asks for any new behaviour.

## Not checked

- Anything in Electron: every statement about the app is from reading the code. The app was not started.
- Windows, for every row.
- `apps/desktop/src/standalone/first-run.ts` and the restore code, for where a vault key file would have to be handled. The backup statements come from `backup.ts` and `deploy/DESKTOP.md`.
- The Matrix specification's published page. The secrets module was read from the specification's repository. Its sections on SAS verification, QR codes and server-side key backup were not read.
- Signal's support page on backups answered 403. Signal's two blog posts were read instead.
- 1Password's security design white paper and Bitwarden's security white paper. Only the help pages named above were read.
- How Bitwarden derives its fingerprint phrase, and how long Signal keeps a transfer archive. The pages do not say.
- Whether a content security policy set by the app on `app://vault` behaves in Electron as it does for the shell pages. The shell's policy is a `meta` tag and was only read.
- The assistant and scheduled-run designs beyond the spec's tier table. Neither is built.
- Legal hold and retention for vault notes. It is on the skeleton's research list and belongs to another researcher.

## Research round for the owner's decisions (2026-12-03)

The owner asked for this before answering the plan's "For the owner". Four delegates each tried to break one set of the plan's recommendations, and a fifth and sixth reviewed the revised plan. Labels: "read" means read at the source that day by a delegate, "ran" means run here, "inferred" means reasoned from what was read. The author re-ran or re-read the lines marked "author". What the owner decided is in the plan, `../../plans/completed/2026-12-03-phase-4-vault.md`, "For the owner".

### The check value on the server

- Storing nothing derived from the key is stricter only while a vault is empty. One note's AES-GCM ciphertext lets its holder test a guessed key as the check value does (inferred).
- The construction has precedent: age derives its header MAC key with HKDF-SHA-256, empty salt, then HMAC-SHA-256 (read, C2SP `age.md`); Signal derives a backup id from a device-only key with HKDF-SHA-256 and the account id (read, libsignal `rust/account-keys/src/backup.rs`); the AWS Encryption SDK stores a 32-byte HKDF-derived commitment string in clear (read, its algorithms reference); Cryptomator signs its vault file with the raw masterkey (read, docs.cryptomator.org/security/architecture).
- The X9.24 key check value's weakness (eprint.iacr.org/2014/183, abstract read) comes from encrypting a zero block under the working key itself. The plan derives a separate key first (inferred that it does not apply).
- A server that kept a deleted vault's check value can put it back, and a device then accepts the old key. No value bound into the check stops that. Only state the device keeps would (inferred).
- AES-GCM not being key-committing does not matter here: the attacks need the attacker to know candidate keys (USENIX Security 2021, Len et al., abstract read; the link to this design inferred).
- NIST IR 8547 section 4.1.3 expects no move away from symmetric primitives of 128 bits or more (read).
- Not read: NIST SP 800-56A section 5.9, the X9.24 and TR-31 texts, the security white papers of Bitwarden, 1Password, Proton, Standard Notes, Tresorit and Keybase.

### The vault recovery key's form

- With four zero spare bits, 63,280 of 64,480 single-character substitutions of a 52-character key are still well formed, 98.1% (ran, author re-ran).
- With the high four bits of the first byte of SHA-256 over the key in those bits, 1,507 of 1,612 substitutions of the fixed vector are refused, 93.5% (ran by a reviewer). The vector, for the bytes `00` to `1f`: `000G-40R4-0M30-E209-185G-R38E-1W81-24GK-2GAH-C5RR-34D1-P70X-3RFP`, and for user `u1` the check value `d1e3fd7662b1094e83d8e28934a18bf2d4964d4228522c696a3e31e138ea9ed3` (ran by a reviewer and by the author, same values).
- A Crockford mod-37 check symbol catches every single substitution and adjacent transposition, at the cost of a 53rd character from a wider alphabet (ran). Not chosen: the server's check value catches what four bits miss.
- Standalone's backup key is also 52 characters in groups of 4, in RFC base32 (`apps/desktop/src/standalone/backup.ts:136`, author read).
- Matrix writes a raw 32-byte key with a parity byte in groups of four (read, spec.matrix.org appendices). No usability study of transcribing 52 characters was found.

### The key's life

- Cryptomator gates "Display Recovery Key" behind the vault password, and its recovery key stays valid after a password reset with no revoke (read, docs.cryptomator.org). Apple offers "Replace Recovery Key" (read, support.apple.com/en-us/109345).
- 1Password locks when the display sleeps or the user switches, and Bitwarden on idle, sleep, lock and restart (read, their support pages). This product's own Standard tier drops its key after 900 idle seconds (`packages/core/src/config/config.ts:79`, author read).
- Electron documents `lock-screen` and `unlock-screen` (macOS, Windows), `suspend` and `resume`, and `user-did-resign-active` (macOS) on `powerMonitor` (read, latest docs, not run).
- Electron's clipboard page documents no way to keep a copy out of clipboard history, and Windows needs registered formats for that (read, electronjs.org and learn.microsoft.com).
- Bitwarden keeps deleted items 30 days (read). Google Workspace's client-side encryption has an administrator switch that leaves existing content encrypted and reachable (read, its admin help).
- Microsoft says eDiscovery, content search and data loss prevention cannot be used with Double Key Encryption content (read, learn.microsoft.com/purview/double-key-encryption).
- Found in the plan and fixed: the server never removes a deleted note (`packages/core/src/db/migrations/0002_notes.ts:107`, `:138`, author read), and the device as first drafted refused a vault past 5,000 deleted heads.

### The desktop app

- `webRequest` lists no hook for WebRTC, a DNS prefetch or a preconnect (read, electronjs.org web-request page). Whether a data channel or a hint gets out of the vault window is not run: Task 5's spike runs it.
- `safeStorage` on Windows does not protect from other programs of the same user (read, its page). The install is per user (`apps/desktop/electron-builder.yml`, read).
- `app.isPackaged` is false only when the executable is named `electron` (read, Electron's source). Not run.
- `setContentProtection` does not hide a window from ScreenCaptureKit on current macOS (read, the BrowserWindow page).
- Fuses set here: no run-as-Node, no `NODE_OPTIONS`, no `--inspect`, asar integrity, load only from asar (`apps/desktop/electron-builder.yml:19-25`, author read). No fuse turns remote debugging off (read, the fuses page).
- Electron 45 is supported to April 2027 and 46 is in alpha (read, the release schedule, both dates tentative). The asynchronous `safeStorage` read can ask for a re-seal (read).
- OWASP's Argon2id minimum is 19,456 KiB, 2 passes, 1 lane, the plan's floor, and RFC 9106's second option is 64 MiB, 3 passes, 4 lanes (read).
- `hash-wasm` 4.13.0 and `fflate` 0.8.3 are the latest releases (author ran `npm view`). No open advisory was found for either, and `fflate` had one, an unzip loop, fixed in 0.8.3 (read by a delegate in the advisory database). `hash-wasm` makes a new WASM instance per call and does not zero its memory (read, its `dist`).
- `window.aiosDesktop` exists in standalone only (`apps/desktop/src/main.ts:440-443`, author read), so a page tells the desktop window by `location.protocol`.

### The recovery pages' copy

- Eleven of the sixteen rows first proposed were untrue or unclear in some state, each traced in the code. The rows, with the file and line behind each, are in the plan's Task 8.
- Six states show the server's own text or nothing, rows d to i there.
- Guidance read: GOV.UK's error-message component, WCAG 2.2 understanding 4.1.3, MDN's live-regions guide, Nielsen Norman Group's error-message guidelines, Apple's account recovery contact page and Proton's recovery phrase page.
- Nothing was rendered in a browser, and no screen reader was run.

### The copy the owner approved (2026-12-03, a last round before approval)

Three delegates read the mail, the vault window's sentences and Task 8's rows, and the author opened each finding below again in the code or the plan. The owner approved the plan with these changes.

- **The mail.** A member has no page to change a password or to sign out everywhere (`apps/web/src/pages/Shell.tsx:45`, `Members.tsx:264`, author read), and has no password when `AUTH_PASSWORD_LOGIN=false`. The mail now says to tell an owner. It gives the time as the escrow mails do, and says the recently deleted notes went too. NCSC's guidance on business messages says to avoid links (read by a delegate, not opened again). OWASP ASVS 5.0 has no rule for a mail on deleted data (read by a delegate).
- **The vault window.** The standalone backup key is also 52 characters in groups of 4 (`apps/desktop/src/standalone/backup.ts:137`, `:160`, author read), so the old hint described a pasted backup key. A user switch also locks. A restore that fails was not "deleted on another computer". "Remove the old key" moved it aside. A lost race at "Make the vault" said nothing.
- **Task 8.** A typed request code is held in a ref and is lost on leaving the page (`AskCustodians.tsx:76`). The form's button said "Use the code" (`:211`). `ESCROW_REQUIRED` is also answered for a stale view, and `ESCROW_NOT_JOINED` showed the server's text (`routes/personal.ts:298-309`). Row h was refused.
- **Left as they were, on purpose:** the delegates' longer rewrites of `NOTE_EXISTS`, `TOO_LARGE`, `INVALID_PATH`, `behind` and `KEY_NOT_THIS_VAULT`, a delete item in the unlocked menu, and "administrator" for "owner".
- **A review of the approved plan, the same day.** Two delegates read it as its builders would, and the author opened each finding again. Fixed: `restore` and `confirm` named no error for a note gone from the list and for `VAULT_EXISTS`. A vault write can be answered 409 `PERSONAL_BUSY` (`apps/server/src/http/errors.ts:146`), which had no code or sentence. `count` writes a number up to ten as a word (`apps/web/src/copy.ts:44`). `copy.ts`, `escrow.ts` and `personal.ts` import each other, so `TOO_FEW` is read in a branch (read, not run). `dumpSql` takes a `Db`. `titleOf` moves with four helpers. The recovery form had no way to "Delete this vault" from the locked page.
- **Not checked:** a key file the keychain can no longer open, standalone's text for `UNREACHABLE`, whether an owner can sign out a member who has no password without removing them, and anything a screen reader says.

### Left out, for a later decision

Import into the vault. A signing key derived from the vault key, so the server refuses writes and deletes without it. The unlocked vault in its own process. The passphrase passed as bytes. A higher Argon2id cost for the key file. The fuse `grantFileProtocolExtraPrivileges`. A delay on deleting a vault.

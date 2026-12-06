# Recovery through custodians

This page is for whoever deploys the server and decides how a person gets back into their personal space after losing both their passphrase and their recovery codes. It covers the setting, naming custodians, a recovery from both sides, and what this does not protect against. Read the whole page before you set `RECOVERY_MODE=escrow`.

Each statement says how it is known:

- **checked by** a named test: a test in this repository that fails when the statement stops being true. The test files are named below.
- **read in** a file: read in the code, not run.
- **inferred from** a named page or file: reasoned from it, not run.
- **run locally**: run on one machine, at the working tree of 2026-12-03. A **CI run id** beside it names the run that ran it too, at commit `aeacccf`, the pull request's first push: workflow `CI` 47113674612 (jobs `check` and `browser`), `Desktop` 47113674541 and `kubernetes` 47113674416. The fixes from the pull request's review came after that commit.
- **not run**: nobody has checked it.

The test files:

- `core escrow.test.ts` is `packages/core/src/keys/escrow.test.ts`. It calls the database functions on PGlite and PostgreSQL.
- `core user-keys.test.ts` is `packages/core/src/keys/user-keys.test.ts`, on the same two engines.
- `server escrow.test.ts` is `apps/server/src/http/routes/escrow.test.ts`. It sends requests through the app on PGlite and PostgreSQL.
- `config.test.ts` is `packages/core/src/config/config.test.ts`.
- `escrow.spec.ts` is `apps/web/e2e/escrow.spec.ts`. It drives the pages in Chromium against a server started with `RECOVERY_MODE=escrow`, a threshold of 2 and three custodians.
- `web escrow.test.ts` is `apps/web/src/escrow.test.ts`, and `crypto escrow.test.ts` is `apps/web/src/crypto/escrow.test.ts`. Both run in Node.

Every one of them was run locally, and in CI run 47113674612. "What was run, and what was not" has the detail.

## The two modes

`RECOVERY_MODE` is `codes` or `escrow`. The default is `codes` (checked by `config.test.ts`: `recovery defaults to codes with a threshold of 2`).

- **`codes`.** Only a person's passphrase and their recovery codes open their personal space. A person who loses both has lost their notes. Nobody can help, an administrator included.
- **`escrow`.** Each person who joins also splits their key between the custodians. A set number of custodians, the threshold, acting together can let that person back in. Recovery codes stay, and set-up still makes them (read in `apps/server/src/http/routes/personal.ts`, `POST /api/personal/setup`).

How escrow works, in five facts:

1. A person's browser splits their key into one share for each custodian, and seals each share to that custodian's public key. Any threshold of the shares rebuild the key, and fewer do not (checked by `crypto escrow.test.ts`: `any two of three shares rebuild the key`, `one share is refused`, `a sealed share does not open with another custodian's key`).
2. A custodian's private key is derived from a custodian code that only the custodian holds. The server stores the public half only (read in `apps/web/src/crypto/escrow.ts`, `custodianKey`, and `apps/server/src/http/routes/escrow.ts`, `POST /api/custodian/key`).
3. The server wraps each sealed share again under `PERSONAL_KEY_PEPPER` and keeps it in a table the application's database role cannot read (checked by `core escrow.test.ts`: `shares are stored under the pepper`, `the application role cannot read a share`).
4. A share leaves that table only through one database function, which writes the record of the release in the same statement. The application role can change no escrow table directly (checked by `core escrow.test.ts`: `a release returns the sealed share and leaves a record`, `the application role cannot write the record`).
5. No key exists that opens more than one person's space. A recovery rebuilds one person's key, in that person's browser (read in `apps/web/src/escrow.ts`, `rebuildKey`).

Escrow never covers the vault. The standalone desktop app refuses to start with `RECOVERY_MODE=escrow` (checked by `apps/server/src/standalone.test.ts`: `standalone refuses escrow`).

## The three settings

| Setting               | Default | Meaning                                                                                         |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `RECOVERY_MODE`       | `codes` | `codes` or `escrow`.                                                                            |
| `RECOVERY_THRESHOLD`  | `2`     | How many custodians a recovery takes. 2 to 10.                                                  |
| `RECOVERY_CUSTODIANS` | none    | The custodians. Each entry is `<userId>:<fingerprint>`. Separate entries with commas or spaces. |

None of the three is a secret. A fingerprint is 26 characters from the alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, and it names one key of one person. An example with three custodians, whose user ids and fingerprints are made up:

```
RECOVERY_MODE=escrow
RECOVERY_THRESHOLD=2
RECOVERY_CUSTODIANS=userIdOfTheFirst:AAAAAAAAAAAAAAAAAAAAAAAAAA userIdOfTheSecond:BBBBBBBBBBBBBBBBBBBBBBBBBB userIdOfTheThird:CCCCCCCCCCCCCCCCCCCCCCCCCC
```

The parser accepts that value (run locally: `loadConfig` from `packages/core` with these three variables returned the three entries).

With Compose, set the three in `deploy/.env`. `compose.yaml` passes them to `migrate` and `app` (read in `deploy/compose.yaml`; the stack was not started with them). On Kubernetes, set `env.RECOVERY_MODE`, `env.RECOVERY_THRESHOLD` and `env.RECOVERY_CUSTODIANS` (checked by `deploy/chart/check.mjs`: `the recovery settings reach both containers`; not run on a cluster). [`KUBERNETES.md`](KUBERNETES.md), "4. Install", says how to write the custodians in a values file.

With `RECOVERY_MODE=escrow` the server refuses to start in each of these cases, and the message names the variable and never a value:

- Fewer custodians than the threshold, or more than 10 (checked by `config.test.ts`: `escrow needs as many custodians as the threshold`).
- One user id named twice (checked by `config.test.ts`: `a custodian named twice is refused`).
- An entry that is not one user id, one colon and 26 characters of the alphabet (checked by `config.test.ts`: `a fingerprint of the wrong length is refused`).
- A threshold of 1 (checked by `config.test.ts`: `a threshold of 1 is refused`).

With `RECOVERY_MODE=escrow` the server also refuses to start when an entry names a user id that is no user's. The message names the entry by its place in the list, never its value: `RECOVERY_CUSTODIANS entry <n> names no user. Correct its user id, or take the entry out if that person's account was deleted.` Nothing is deleted by such a start (checked by `server escrow.test.ts`: `a start with a custodian's user id mistyped is refused, and deletes nothing`). With `codes` such an entry does not stop the start, because no share exists to lose. The log names the entry by its place, `escrow: RECOVERY_CUSTODIANS entry <n> names no user. Correct or remove it before you turn escrow on.` (checked by `server escrow.test.ts`: `a start under codes with an unknown user id runs, and logs the entry by its place`).

With `codes`, the shape of the other two settings is still checked, and their content is not used to split keys (checked by `config.test.ts`: `a fingerprint of the wrong length is refused`, its last case).

The server reads the settings only when it starts. Every change here is a restart, and a restart locks every personal space ([`README.md`](README.md), "Locking").

**Set `RECOVERY_MODE` explicitly once anyone has joined.** A start with the variable absent, while the database holds custodians' shares, is refused with `RECOVERY_MODE is not set, and this database holds custodians' shares. Set it to escrow, or to codes to delete them.` (checked by `server escrow.test.ts`: `a restart with the mode unset is refused while shares exist`). An absent variable would otherwise read as `codes`, and a start under `codes` deletes every share. The refusal is why a lost variable cannot end escrow.

## Turning escrow on

Do these steps in this order. Each warning stands before the step it is about.

1. **Set up mail** ([`README.md`](README.md), "Mail"). Without mail, the notice in the app is the only thing that tells a person a recovery of their space was asked for. "Set up mail first" below says why that is not enough.
2. **Choose the custodians:** one more than the threshold, for a threshold of 2 three people. "Who should be a custodian" says who. "When escrow is active" says why one more.
3. **Each custodian makes a key** on their Custodian page. They can do so while the server still runs under `codes`. A restart before you name them keeps the key as pending, so nobody has to make it again (checked by `core escrow.test.ts`: `a sweep keeps a row that holds only a pending key, and names it nowhere as removed`). "Naming a custodian", steps 1 to 3, has the detail.
4. **Each custodian reads you their user id and their key's fingerprint,** by voice or in person. Read the audit log for each, as "Naming a custodian", step 3, says.
5. **Collect every entry before you change the settings.** Under `escrow`, a list with fewer entries than the threshold stops the server from starting, and so does an entry whose user id is no user's.
6. **Set `RECOVERY_MODE=escrow`, `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS` in one change, and restart.**
7. **Read the start-up log,** as "Read the start-up log after every change" says.
8. **Tell the members.** Each is asked at their next unlock. See "Turning it on for an organization that has notes".

## When escrow is active

A **current custodian** is a person named in `RECOVERY_CUSTODIANS` whose stored key has the fingerprint the settings name, who is a member, is not banned, and is neither an owner nor an administrator (read in `apps/server/src/escrow/state.ts`, `currentCustodians`).

Escrow is active for a person only when at least `RECOVERY_THRESHOLD` current custodians other than that person exist (checked by `server escrow.test.ts`: `escrow is active for a member once two named keys match`).

A custodian's own key is split between the other custodians only. A custodian never holds a share of their own space (checked by `core escrow.test.ts`: `a person cannot seal a share to themselves`). So with exactly as many custodians as the threshold, escrow is active for everyone but the custodians, who set up with codes only (checked by `server escrow.test.ts`: `with exactly threshold custodians, a custodian sets up with codes only and is not prompted`).

**Name one more custodian than the threshold.** Then the custodians are covered too, and one custodian can be away without stopping every recovery.

Until enough custodians are in place, the set-up page says that recovery through custodians is on and too few custodians are in place, and set-up makes codes only (checked by `server escrow.test.ts`: `set-up before escrow is active makes codes only`; the paragraph checked by `web escrow.test.ts`: `set-up under escrow with too few custodians in place reads the not-yet-active paragraph`, since no browser test reaches that state).

## Who should be a custodian

- **Neither an owner nor an administrator.** The app refuses such a person a key, and a custodian raised to administrator stops being one at once (checked by `server escrow.test.ts`: `an administrator cannot make a key`, `a custodian raised to administrator leaves the list`).
- **Nobody who can read the database or the server's secrets.** See "What escrow does not protect against".
- **People the members can reach by voice.** A recovery depends on each custodian speaking to the person who asks.
- **People who will keep a 26-character code** for as long as they are custodians. Nobody can reset it.

A custodian must be a member who can use a current browser. A browser older than Chrome 133, Firefox 130 or Safari 17 cannot make a custodian key or join escrow, and the page says so (the versions inferred from the plan's call 2, `docs/superpowers/plans/completed/2026-12-03-phase-4-recovery.md`; the error checked by `crypto escrow.test.ts`: `a browser without X25519 gets EscrowUnsupportedError`; the sentence read in `apps/web/src/pages/Custodian.tsx`; only Chromium was run).

Take a custodian who leaves the organization out of the settings. A custodian who left keeps their key row while the settings name them. They cannot release a share, because a release needs a current member. If they return while still named, they are a custodian again (read in `packages/core/src/db/migrations/0009_escrow.ts`, the `current` test; not run). Take a custodian's entry out of the settings before their account is deleted. Under `escrow`, an entry for a user id that is no user's stops the server from starting.

## Naming a custodian

You, whoever deploys, decide who the custodians are. Nobody edits the list in the app. Do the steps in this order.

1. **The person makes a key.** Signed in as themselves, they open `<PUBLIC_URL>/custodian` and press "Make a key". The page shows a custodian code once. They store it and type it back. The page then shows their user id and their key's fingerprint, and says the key is not in use yet (read in `apps/web/src/pages/Custodian.tsx`; a first key, and a first key under `codes`, not run in a browser, because the browser tests' seed makes custodian keys through the API; "Make a new key" for a named custodian run locally in Chromium by `escrow.spec.ts`: `a key made in a custodian's session after a password reset changes nothing`; CI run id: 47113674612, job `browser`). Where mail is set up, the person is mailed that a custodian key was made for their account (checked by `server escrow.test.ts`: `making a key mails the person`).
2. **The person reads you both values themselves,** by voice or in person. Never accept them through the app, by mail or chat, or relayed by anyone else.
3. **Read the audit log for that user id before you go on.** Look for "Reset a password" (`admin.password-reset`) about that person, and for an earlier "Made a custodian key" (`escrow.custodian-enrolled`) you did not expect. Either one means the key may not be the person's own. Ask them. The audit page is for owners and administrators. If you are neither, read the rows of `app.audit_log` for that `subject_id` in the database, or read the page together with an owner (the labels read in `apps/web/src/pages/Audit.tsx`; the steps not run as a whole).
4. **Add the entry** `<userId>:<fingerprint>` to `RECOVERY_CUSTODIANS` **and restart.**
5. **Read the start-up log.** See "Read the start-up log after every change".

At that start the server puts the pending key into use and writes "Made a custodian key" with `promoted` to the audit log (checked by `server escrow.test.ts`: `a pending key comes into use when the settings name it`).

### Why it is done this way

An administrator can reset the password of any custodian, since no custodian is an owner or an administrator, and then sign in as them. If a session were enough to be a custodian, one administrator could reset two custodians, make keys of their own in those sessions and recover anyone.

So a key counts only while the settings hold its fingerprint. The guide calls that the pin: the fingerprint in `RECOVERY_CUSTODIANS` that a stored key must match before anyone seals a share to it.

- A key made in a session is pending. It changes nothing in use: the custodian's present key keeps working and nobody's shares change (checked by `server escrow.test.ts`: `an administrator who signs in as a custodian changes nothing`, and by `core escrow.test.ts`: `a new key is pending and changes nothing in use`).
- The server compares each stored key with the fingerprint in the settings on every use, not only at start: when it lists custodians, takes shares at a join, a set-up or a rotation, and releases a share. A rotation is a person replacing their key with "Replace your key" (checked by `server escrow.test.ts`: `a key changed in the database while pinned is not offered and releases nothing`, `a custodian whose stored key no longer matches the settings releases nothing`).
- A person may make at most three keys in 24 hours (checked by `server escrow.test.ts`: `a fourth key in a day is refused`).

What the pin protects against, and what it does not:

- **It protects against an administrator who uses only the app,** and against someone who can write the database and swaps a stored key. The swapped key's fingerprint is not the one in the settings, so the server offers it to nobody and releases nothing for it.
- **Someone who can run statements as the database's application role can store a key and mark it as in use,** by calling the start-up sweep themselves. They still read no share: that role holds no privilege on the share table. And the server offers a browser only keys whose fingerprint the settings name, so nobody seals a share to such a key (checked by `server escrow.test.ts`: `the application role cannot pin anyone by calling the sweep`).
- **It does not protect against you.** Whoever sets `RECOVERY_CUSTODIANS` can name keys of their own. Where whoever deploys is also an owner or an administrator, the pin adds nothing against that person. See "What escrow does not protect against".
- **It rests on step 2.** A fingerprint that reached you through someone else is only as good as that someone.

## Read the start-up log after every change

After every change to the three settings, read the `app` container's log from that start:

- With Compose: `podman compose -f deploy/compose.yaml logs app`.
- On Kubernetes: `kubectl -n aios logs deploy/aios -c app`. After a refused start the pod restarts, so add `--previous` to read the start that was refused.

What the lines mean (read in `apps/server/src/escrow/startup.ts`, and in `packages/core/src/audit/audit.ts`, `appendAudit`, which logs each audit row as one line of JSON):

- **A start that changes nothing writes no line about escrow.**
- **A pending key that came into use** writes one JSON line with `"type":"escrow.custodian-enrolled"` and `"data":{"promoted":true}` (checked by `server escrow.test.ts`: `a pending key comes into use when the settings name it`, which reads the stored row).
- `escrow: RECOVERY_CUSTODIANS entry <n> matches no key. Correct its fingerprint, or have that person make a key, then restart.` means entry number `<n>`, counted from 1, names a user whose pending key and key in use both have another fingerprint, or who has no key. It is a typing mistake in the fingerprint, or a key the person has not made yet (checked by `server escrow.test.ts`: `a start under escrow with a fingerprint that matches no key logs the entry and what to do`).
- **Nothing is deleted for such an entry.** The custodian is left out of every list and can release nothing, and the shares people sealed to their earlier key stay (checked by `server escrow.test.ts`: `a named key with the wrong fingerprint is not used, and deletes nothing`). Correct the entry and restart.
- **A start under `escrow` refused with `RECOVERY_CUSTODIANS entry <n> names no user`** means that entry's user id is no user's: a typing mistake in the id, or a person whose account was deleted. The server stops before it changes anything, so no key and no share is deleted (checked by `server escrow.test.ts`: `a start with a custodian's user id mistyped is refused, and deletes nothing`). Correct the id, or take the entry out, and restart.
- `escrow: RECOVERY_CUSTODIANS entry <n> names no user. Correct or remove it before you turn escrow on.`, under `codes`, means the same of entry `<n>`. The start goes on. Correct or remove the entry before you turn escrow on again (checked by `server escrow.test.ts`: `a start under codes with an unknown user id runs, and logs the entry by its place`).
- **A custodian you take out of the settings loses their shares at that start.** Their key row is deleted, every share sealed to them is deleted, and the log and the audit log get "Stopped being a custodian" (`"type":"escrow.custodian-removed"`) (checked by `server escrow.test.ts`: `a restart without a custodian removes them, deletes their shares, and asks everyone again`). Putting the entry back does not undo it. The key row is gone, so the person makes a new key, you name its new fingerprint, and each person makes that custodian a new share only at their next unlock (the deleted row read in `packages/core/src/db/migrations/0009_escrow.ts`, `escrow_sweep`). A person who only made a key and was never named loses nothing: a row with a pending key and no key in use is kept (checked by `core escrow.test.ts`: `a sweep keeps a row that holds only a pending key, and names it nowhere as removed`).
- A start with `RECOVERY_MODE` absent is refused while shares exist, as above.

A refused start does not catch its error, so the process prints the message and exits (inferred from `apps/server/src/main.ts`; not run as a container).

Each start makes the database match the settings, and running it twice changes nothing the second time (checked by `core escrow.test.ts`: `the sweep run twice changes nothing the second time`).

## Set up mail first

Where mail is set up ([`README.md`](README.md), "Mail"), the person is mailed when a recovery of their space is requested, and each time a custodian first releases a share under a request (checked by `server escrow.test.ts`: `the person is mailed when asked about and when a share leaves`). The mail says to tell the custodians and an owner if it was not them, and that opening the space with the passphrase cancels the request (read in `apps/server/src/http/routes/escrow.ts`). A mail that fails does not stop a release (checked by `server escrow.test.ts`: `a failed mail does not stop a release`).

Without mail, the notice in the app is the only thing that reaches a person, and they see it only when they next open the app. A person whose password an administrator reset cannot sign in to see it, because the reset replaced the password they know (inferred from the notice showing only to a signed-in person, read in `apps/web/src/pages/Shell.tsx`; not run). Delivery was run against the test suite's own mail kit only.

Custodians are not mailed about a request. They learn of it from the person, who speaks to them (read in `apps/server/src/http/routes/escrow.ts`: no mail goes to a custodian).

## Turning it on for an organization that has notes

- **Nobody is covered until they next unlock.** Shares are made in the person's browser, with their key, so the server cannot make them for anyone. Each person is asked the next time they open their personal space with their passphrase (read in `apps/web/src/pages/EscrowPrompt.tsx`, `asksToJoin`; run locally in Chromium by `escrow.spec.ts`: `set-up cannot continue until the box is ticked, and the prompt offers Refuse only to a person who holds no shares`; CI run id: 47113674612, job `browser`).
- **A person who has already lost both their passphrase and their codes is not rescued.** They cannot open their key, so they cannot make shares (inferred from `apps/web/src/escrow.ts`, `makeShares`, which splits the opened key).
- **Each person who holds no shares may refuse, or put the question off.** The prompt has "Join", "Refuse" and "Not now", and says "Owners and administrators can see whether you joined or refused." (run locally by `escrow.spec.ts`: `set-up cannot continue until the box is ticked, and the prompt offers Refuse only to a person who holds no shares`). That is so because the audit log names both (see "What the administrator sees"). "Not now" opens the notes with no share made, so the person can export first, and they are asked again at the next unlock (the same test). A person who refused is not asked again, and can join later from their personal settings (run locally in Chromium by `escrow.spec.ts`: `a person who refused is not prompted, and can join from their settings`). Refusing needs the key the passphrase opened, as joining does, so a session alone cannot record a refusal (checked by `server escrow.test.ts`: `refusing needs the right key, and a wrong one records nothing`).
- **A person who joined cannot withdraw** (checked by `server escrow.test.ts`: `a person who holds no shares may refuse, and one who holds shares may not`).
- **A person who sets up while escrow is active joins at set-up.** The set-up page names the custodians and will not continue until the person ticks "I have read who the custodians are". They are not offered a refusal, because they were told before they wrote anything (checked by `server escrow.test.ts`: `set-up while escrow is active needs shares`; the box by the `escrow.spec.ts` test above).

So coverage is partial, and it stays partial while people refuse or stay away. The Members page shows the counts. See "What the administrator sees".

## What each person is told

- **On set-up and on the join prompt:** who the custodians are, how many it takes, that they can do it without the passphrase, that every recovery through the app is recorded and shown, that custodians who also obtained the server's data and its secrets could recover the notes with no record, and that custodians cannot use the app to recover someone who has left (read in `apps/web/src/copy.ts`, `escrowParagraph`; checked by `web escrow.test.ts`: `escrowParagraph is the brief's text with N and the names`).
- **The names shown are the custodians that person's shares go to.** A custodian therefore does not see their own name in that paragraph (checked by `web escrow.test.ts`: `a reader who is a custodian is named in the paragraph only through the others`). The Recovery section of the personal settings lists every custodian with their address and key fingerprint (read in `apps/web/src/pages/PersonalSettings.tsx`).
- **The sentences turn on the shares the person holds, not on the mode.** A person with too few usable shares reads: "Too few of your custodians remain. Until you open your notes and make new shares, only your passphrase and your recovery codes open them." (checked by `web escrow.test.ts`: `a person with one usable share of two reads the too-few sentence`).
- **In the personal settings, "Recovery":** the mode, the custodians, whether the custodians hold shares of their key, and "Recovery activity", the list of every recovery asked for, with its date, its state and who released a share and when (read in `apps/web/src/pages/PersonalSettings.tsx`). A request that had a release never drops off that list (checked by `core escrow.test.ts`: `twenty-one later requests do not drop a request that had a release from the list`).
- **A notice on every page,** "A recovery of your personal space was asked for, or the recovery setting changed.", with a link to that section. See "The notice" below.
- **Mail,** where it is set up.

A person reads their own escrow record on their settings page. A plain member reads nothing in the audit log, as before (inferred from the plan's call 8: this work changed no audit read policy, and `0009_escrow.ts` creates none).

## A recovery, step by step

### The member

The member is signed in and cannot open their personal space.

1. On the unlock page, under "Forgot your passphrase?", they press "Ask the custodians". The button is there only for a person who holds shares (read in `apps/web/src/pages/PersonalUnlock.tsx`).
2. The page names the custodians and shows two codes:
   - A code of 16 characters, shown as `XXXX-XXXX-XXXX-XXXX`. The member reads it to each custodian, so the custodian knows which request they are answering.
   - A request code, 26 characters in groups of four, shown once. The member keeps it. It is never sent to the server (run locally in Chromium by `escrow.spec.ts`: `two custodians bring a person back`, which reads every request the page sends; CI run id: 47113674612, job `browser`).
3. The member speaks to as many custodians as their split needs, by voice or in person, and reads each of them the 16-character code.
4. The page checks for answers every 15 seconds and shows "X of N custodians have answered." (read in `apps/web/src/pages/AskCustodians.tsx`).
5. With enough answers the page asks for a new passphrase, saves it and opens the personal space.
6. The page then replaces the member's key, under the heading "Replace your key". It says: "Making a new key for your notes, so the shares the custodians used stop working." It re-encrypts every personal note under a new key, makes new shares for the custodians named on the page in step 2, and shows new recovery codes to save (run locally by `escrow.spec.ts`: `two custodians bring a person back`, `the shares the custodians used open nothing afterwards`). If the custodians changed while the request was open, the server refuses those shares. The page then says "The custodians changed, so your key has not been replaced yet. Read who they are now, then continue.", names the custodians now, says "Continue replaces your key and makes new shares for these custodians. The old shares and your old recovery codes stop working.", and replaces the key when the member presses "Continue" (run locally by `escrow.spec.ts`: `after a recovery the new shares go to the custodians the person was shown`, with the server's refusal routed). If recovery through custodians is no longer active for the member, the page names nobody and says "Recovery through custodians is not active for you right now. Continue replaces your key and deletes the shares the custodians hold. Your old recovery codes stop working." (run locally by `escrow.spec.ts`: `after a recovery, a list that changed to one that is not active shows no custodians and says the shares are deleted`, with the refusal and the view routed).

What the member needs to know:

- **The request lasts 7 days.** After that it takes no further answer and serves none, and the member asks again (checked by `core escrow.test.ts`: `an answer is not stored once the request has expired`; by `server escrow.test.ts`: `an expired request is not served as open`; the page with a routed answer by `escrow.spec.ts`: `an expired request leaves the page offering to ask again`).
- **Keep the browser, or keep the request code.** The request's key lives in the browser that started it. A browser that lost its storage, another browser on the same address, or the desktop app after a quit can still finish the request when the member types the request code. With neither, the member starts a new request. The waiting page says "Keep using this browser, and keep the request code below. Either one is enough to finish the request. With neither, you have to start a new request.", or, after a reload, "Keep using this browser, or keep the request code you were shown when you started." with the same two sentences after it. In the desktop window, and after a typed request code, it says to keep the request code instead (checked by `apps/web/src/escrow.test.ts`: `keepAdvice gives each of its states its own sentence`; run locally by `escrow.spec.ts`: `after a reload the waiting page says the request code was shown when the request started`). A browser that does not hold the request offers the request code first, then a new request (run locally by `escrow.spec.ts`: `a cleared browser cannot finish the request`, `a browser that holds no request offers the request code before a new request, and a mistyped one is named as a request code`; the code path checked by `apps/web/src/crypto/request-key.test.ts`: `a share sealed to a new request key opens with the key derived from its code`). The desktop window loses that storage whenever the app quits (run locally by `apps/desktop/e2e/escrow-crypto.spec.ts`: `after a quit and a restart the store is empty, and the key derived again from the code opens it`).
- **One open request at a time, and three in 24 hours.** A new request cancels the open one and clears its answers (checked by `server escrow.test.ts`: `a second request cancels the first, and a release under the first is refused`, `a fourth request in a day is refused`).
- **Opening the space with the passphrase cancels an open request** (checked by `server escrow.test.ts`: `opening with the passphrase cancels an open request`).
- **The 16-character code always comes from the key the member's own browser made,** never from the server's copy of it. If the server's key for the request differs, the page shows no code and says: "This request does not match this browser's copy of it, so the code you read to the custodians is not shown. Start a new request, which cancels this one. If you already spoke to the custodians, tell them not to answer the old one. Tell an owner." This protects against someone who can write the database swapping the request's key for one of their own: the custodians would otherwise seal their shares to the attacker's key while both sides read the same code (run locally by `escrow.spec.ts`: `the code read to the custodians comes from this browser's key`, with the server's answer replaced in the test).
- **If the answers do not open the notes,** the page says "The custodians' answers did not open your notes. Ask again." (run locally by `escrow.spec.ts`: `a cleared browser cannot finish the request`).
- **If replacing the key fails,** the page reads whether the space is open, since a rotation whose answer was lost may have committed and locked every session. Open: "Your personal space is open with your new passphrase, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock with your passphrase. You can also replace it in your personal settings, so the shares the custodians used stop working." Locked: "Your new passphrase is saved, but your personal space is locked and your key may not have been replaced. Unlock again. If your key was not replaced, you will be asked then." with a button "Unlock". When the read fails: "Your key may not have been replaced, and this page could not check whether your personal space is open. Continue, and unlock again if you are asked." (run locally by `escrow.spec.ts`: `a rotation that fails after the custodians answered says the shares still work`, `a rotation whose answer is lost after it committed says the space is locked`; the failed read is not run).
- **Until the key is replaced, each unlock with the passphrase replaces it first.** The server records that a request of the member completed after their key last changed. A new passphrase does not clear that, and a new key does (checked by `server escrow.test.ts`: `a completed recovery makes a rotation due until the key is replaced, and a cancelled one does not`; by `core user-keys.test.ts`: `a rotation marks the data key changed, and a passphrase change does not`). While it stands, the unlock page, once the passphrase opens the key, shows "Replace your key" in place of the usual prompt and does not open the space until the replacement has run. It offers no "Not now". The page says: "Enough custodians answered a recovery request for your personal space, and your key has not been replaced since. It has to be replaced now, so the shares the custodians used stop working." (run locally by `escrow.spec.ts`: `a person who unlocked with their own passphrase after two answers is not told a recovery was completed`). When the replacement makes new shares, the page first names the custodians, with "Continue replaces your key and makes new shares for these custodians. The old shares and your old recovery codes stop working." and "Continue" (run locally by `escrow.spec.ts`: `a rotation's confirm step says the old recovery codes stop working`, with the due flag routed). If the replacement fails, the page opens the space with the old key, says "Your personal space is open, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock with your passphrase. You can also replace it in your personal settings, so the shares the custodians used stop working.", and asks again at the next unlock (run locally by `escrow.spec.ts`: `a recovery whose tab closed before the rotation demands it at the next unlock`, with the first replacement refused in the test). If opening with the old key fails too, it says "Your personal space is locked, and your key may not have been replaced. Unlock again. If your key was not replaced, you will be asked then." with a button "Unlock" (run locally by `escrow.spec.ts`: `when the due rotation and the unlock both fail the page says the space is locked`, both refused in the test). "What escrow does not protect against" says what this does not cover.

### The custodian

1. The person who asks speaks to the custodian. The app sends a custodian nothing.
2. The custodian signs in and opens "Custodian" in the navigation. The page lists the open requests of people they hold a share of, and of nobody else (checked by `server escrow.test.ts`: `a request is listed to the custodians who hold a share, with the recipient's key`).
3. **Before answering, the custodian speaks to the person,** by voice or in person, on a number they already had. The page says: "Before you answer, speak to the person, by voice or in person, on a number you already had. Check that the code they read you matches the one shown here. If you cannot reach them, do not answer. A password reset or a directory change shortly before a request is what an attack looks like. A sign-in through your organization's identity provider leaves no event here."
4. The custodian checks that the code the person reads is the code on the page. The custodian's browser computes that code from the request's key, and seals the share to that same key. The server sends no code (read in `apps/web/src/escrow.ts`, `requestCode` and `answerRequest`).
5. The custodian types their custodian code and presses "Release my share". A code that is not theirs is refused in the browser, and nothing is sent (run locally by `escrow.spec.ts`: `one custodian is not enough`).
6. The browser fetches the share, opens it with the key the code gives, seals it to the request's key and stores the answer on the request (checked by `server escrow.test.ts`: `a release returns the share sealed to that custodian and records it`, `the answer is stored on the request and can be fetched again`).

What a custodian is shown about the person who asks: their name and address, when the request was made, and the newest date of each of these account events, whatever its age (checked by `server escrow.test.ts`: `the custodian sees an administrator's reset from 40 days ago on the request`, and by `core escrow.test.ts`: `the context shows a reset 40 days old and the last unlock to a current custodian who holds a share, and nothing to anyone else or once the request is closed`):

- an administrator's password reset
- a passkey removal
- the directory linking, adding or removing the person
- when the account was made
- when the notes were last opened

So a custodian learns those dates about each person who asks. An administrator who resets a person's password to pose as them is the attack a custodian is there to stop, and the reset shows on the request.

A share is released only when all of this holds at that moment (checked by `core escrow.test.ts`: `a release needs an open request`, `a custodian cannot release under their own request`, `a custodian who became an administrator cannot release, and can again when lowered`, `no share is released for a person who has left`, `a current custodian who holds no share of the person is refused a release`):

- The caller is a current custodian, with the key the settings name.
- The request is open and under 7 days old, and is not the custodian's own.
- The person who asked is still a member.
- The custodian holds a share of that person.

A session of a custodian that an administrator took over after a reset can ask for a release. It gets a sealed share it cannot open without the custodian code, and it leaves a release record, an audit row, a mail and a notice that cannot be dismissed (read in `apps/server/src/http/routes/escrow.ts`, `POST /api/custodian/requests/:id/release`; not run with a taken-over session).

### The record

- Opening a request writes "Asked the custodians for a recovery" to the audit log. A custodian's first release under a request writes "Released a share for a recovery", in the same transaction as the release, and fetching the share again writes nothing more (checked by `server escrow.test.ts`: `a release returns the share sealed to that custodian and records it`, `a release fetched twice is audited once`).
- The request closes at the person's next unlock, or when they make new shares first (a join, or a new key): as completed when as many answers were stored as their split needs, otherwise as cancelled, with "Completed a recovery" or "Cancelled a recovery" (checked by `server escrow.test.ts`: `an unlock after two stored answers completes the request`, `two releases with no answer stored do not complete it`; by `core escrow.test.ts`: `new shares close the open request: cancelled with too few answers, completed with enough`). The stored answers are deleted when it closes. A passphrase unlock that completes a request replaces the key in that same visit (run locally by `escrow.spec.ts`: `a passphrase unlock that completes an answered request replaces the key in the same visit`).
- A custodian stores an answer only while they are a current custodian with the key the settings name (checked by `server escrow.test.ts` and `core escrow.test.ts`: `a custodian no longer current cannot store an answer`).
- **Each of those four rows carries the request's id,** so a release can be tied to its request (checked by `server escrow.test.ts`: `a request is listed to the custodians who hold a share, with the recipient's key`, `a release returns the share sealed to that custodian and records it`, `opening with the passphrase cancels an open request`, `an unlock after two stored answers completes the request`). A request's id is not a secret. A request cancelled by a newer request, by turning escrow off or by the person leaving writes no "Cancelled a recovery" row (read in `0009_escrow.ts`).
- No row is written when a request expires. Nothing runs on a timer (read in `0009_escrow.ts`: no function runs on a schedule, and the server starts no timer for escrow).
- **A released share is replaced.** A custodian who answered has seen one share in the clear. The first release under a request marks the person, so their next unlock with the passphrase asks them to make new shares, however the request ended (checked by `core escrow.test.ts`: `a first release marks the person for a fresh split, whatever happens to the request`). A completed request goes further and asks for a new key, as above.

### The notice

- A new request raises the notice. The person dismisses it by opening the Recovery section of their settings with their personal space unlocked. A locked session cannot dismiss it (checked by `server escrow.test.ts`: `a locked session cannot dismiss the notice`, `an unlocked seen dismisses the notice of a request nobody answered`; the page by `escrow.spec.ts`: `opening the settings while locked does not dismiss the notice`).
- **After a release the notice stays for 30 days after the last release, whatever is clicked** (checked by `server escrow.test.ts`: `after a release, an unlocked seen leaves the notice on`, and by `core escrow.test.ts`: `31 days after the last release the notice is off`). Whoever completes a recovery holds the key, so an unlocked session proves nothing about who is looking. A person who was properly recovered sees the notice for a month.

## Before you take a custodian out or turn escrow off

Taking a custodian out deletes every share sealed to them. Turning escrow off deletes every share and cancels every open request. A member who is locked out at that moment, and is asking the custodians or about to, then has no other way in, and loses their notes for good.

1. **Read the audit log for the last 7 days,** which is how long a request lasts. Look for "Asked the custodians for a recovery" (`escrow.requested`). Take only each person's newest such row, because a newer request cancels the older one without a row.
2. **Check whether that request closed.** A "Completed a recovery" (`escrow.completed`) or "Cancelled a recovery" (`escrow.cancelled`) row with the same request id means it did.
3. **If one did not close, wait for it, or speak to that person first.** They may be locked out, and their recovery may need the custodian or the shares you are about to remove.

(The rows and their request id are checked as in "The record"; the steps not run as a whole.)

## Changing a custodian

Adding, replacing or removing a custodian is a change to `RECOVERY_CUSTODIANS` and a restart, which locks every personal space. Before you remove one, do the check above.

- **Take a custodian's entry out before their account is deleted.** Under `escrow`, an entry for a deleted account stops the server from starting (checked by `server escrow.test.ts`: `a start with a custodian's user id mistyped is refused, and deletes nothing`).
- **Under `escrow`, the list cannot drop below the threshold.** With as many entries as the threshold, taking one out stops the server from starting (checked by `config.test.ts`: `escrow needs as many custodians as the threshold`). Add the successor in the same change, or lower `RECOVERY_THRESHOLD`, whose minimum is 2.
- **Each person who joined is asked again at their next unlock.** The prompt says "The custodians have changed, or a custodian has seen one share of your key", names the custodians now, and offers "Continue" and "Not now". "Continue" makes new shares for the present custodians and deletes the old ones (read in `apps/web/src/pages/EscrowPrompt.tsx`; the server side checked by `server escrow.test.ts`: `a restart without a custodian removes them, deletes their shares, and asks everyone again`).
- **A person who does not come back keeps their old shares** with the custodians who are still named. If that leaves them fewer usable shares than their threshold, they cannot ask for a recovery (checked by `server escrow.test.ts`: `a person with too few usable shares cannot ask`). Nothing moves a share from one custodian to another.
- **A change to `RECOVERY_THRESHOLD` asks everyone again too,** because the list a person agreed to is a hash of the threshold and the custodians' ids and keys (read in `apps/server/src/escrow/state.ts`, `listHashOf`; not run).

If custodians change often, people who rarely unlock fall behind. A handover of shares from a custodian to a successor is not built.

### A custodian who lost their code

1. They make a new key on their Custodian page, with "Make a new key".
2. They read you their user id and the new fingerprint, as in "Naming a custodian". Read the audit log first, as there.
3. You replace the fingerprint in their entry and restart.

Until that restart the lost key stays named, and it cannot answer any request, because nobody holds its code. People stay recoverable through the other custodians when enough remain, which is the second reason to name one more than the threshold. A share sealed to the lost key still counts as usable, so a person left with exactly a threshold of shares, one of them to the lost key, can open a request that nobody can complete (read in `0009_escrow.ts`, `escrow_open_request`; not run). At the restart every share sealed to the old key is deleted, and each person makes that custodian a new one at their next unlock (checked by `core escrow.test.ts`: `a sweep that names the pending key puts it into use and deletes the old shares`).

## When someone leaves, is deactivated or changes role

- **A person who has left cannot be recovered through the app.** The release refuses unless the person is a member at that moment. Removing a member also deletes their shares and cancels their open request (checked by `server escrow.test.ts`: `a removed member's shares are deleted and their request is cancelled`, `no share is released once the person has left`). If that deletion fails it is logged, and the next start does it (read in `apps/server/src/auth/scim.ts`, `clearLeaver`, and `0009_escrow.ts`, `escrow_sweep`). The deletion does not reach backups.
- **A directory deactivation does the same** (checked by `server escrow.test.ts`: `a person the directory deactivates loses their shares`). So a deactivation followed by a reactivation ends escrow for that person until they next unlock and join again. For a person who had already lost their passphrase and their codes, it ends it for good. A short block in the directory costs that ([`IDENTITY.md`](IDENTITY.md), "When the directory deactivates someone").
- **Raising a custodian to administrator stops them being a custodian at once.** They resume with the same key if lowered again (checked by `core escrow.test.ts`: `a custodian who became an administrator cannot release, and can again when lowered`). An administrator can therefore stop recoveries by raising custodians, until an owner lowers them.
- **Deleting a removed member's personal space deletes their escrow rows with it** (checked by `core escrow.test.ts`: `a purge takes the escrow rows with it`).
- **A leaver's vault notes are not covered and are kept like their other notes.** Recovery through custodians never reaches vault notes, which only the person's own desktop app can open. Their vault ciphertext stays until an administrator purges the person, and the purge deletes it with the vault's row (checked by `packages/core/src/notes/vault-refusal.test.ts`: `a purge deletes the vault note too`, and `packages/core/src/notes/vault.test.ts`: `a purge deletes the vault_keys row`). See [`VAULT.md`](VAULT.md).

## A person who replaces their key

"Replace your key" in the personal settings re-encrypts every note under a new key. For a person who joined, the new shares are stored in the same transaction, and the old shares would rebuild a key that opens nothing (checked by `server escrow.test.ts`: `a rotation carries new shares`; in Chromium by `escrow.spec.ts`: `a recovery after a rotation still opens the notes`). It also ends the "Replace your key" step that a completed recovery asks for at unlock (checked by `server escrow.test.ts`: `a completed recovery makes a rotation due until the key is replaced, and a cancelled one does not`).

- A person who joined cannot replace their key without new shares while escrow is active for them. That would be a withdrawal by another name (checked by `server escrow.test.ts`: `a person who joined cannot rotate without shares while escrow is active`).
- A rotation never joins anyone (checked by `server escrow.test.ts`: `a rotation by a person who refused takes no shares`, `a rotation by a person who has not decided takes no shares`).
- When escrow is not active for the person, the rotation deletes their shares (checked by `server escrow.test.ts`: `a rotation while escrow is not active for the person deletes their shares`).

## Turning it off

Before you change anything:

- **Do the check in "Before you take a custodian out or turn escrow off".**
- **Leave `RECOVERY_CUSTODIANS` as it is.** Under `codes` a named custodian keeps their key row. If you clear the list as well, every custodian's key row is deleted, and turning escrow on again then needs each custodian to make a new key and read you its fingerprint again (read in `apps/server/src/escrow/startup.ts` and `0009_escrow.ts`, `escrow_sweep`; not run).

Then set `RECOVERY_MODE=codes`, explicitly, and restart. At that start (checked by `server escrow.test.ts`: `a restart with codes ends escrow, says so to each person who had joined, and lets them refuse when it returns`, and by `core escrow.test.ts`: `the sweep with codes ends every share and marks who had joined as ended`, `the sweep with codes cancels every open request and clears its answers`):

- Every share is deleted from the database.
- Every open request is cancelled and its stored answers are deleted.
- The audit log gets one row, "Ended recovery through custodians", with the count of shares.
- Each person who had joined gets the notice, and their settings say: "Recovery through custodians was turned off on DATE. The copies of your key that custodians could open were deleted from this server. Backups made before that date still hold them. Rotating your key makes those copies useless for anything you write from now on."

What deletion does not reach:

- **Backups made before that start still hold the shares.** With such a backup, the pepper of that time and a threshold of custodians' codes, a person's key of that time can still be rebuilt. This lasts until those backups are destroyed (inferred from how shares are stored; not run).
- **Replacing the key is the remedy,** and it is each person's own act. A key replaced after the turn-off is in no share, because under `codes` the server takes no share and a rotation deletes any left (inferred from `server escrow.test.ts`: `joining is refused while escrow is not active`, `a rotation while escrow is not active for the person deletes their shares`). Notes written before the replacement are in the old backups under the old key either way.
- How long a replacement takes on a large space was not measured. Turning escrow off may send many people through one.

If you turn escrow on again later, every person holds no shares and may join or refuse afresh (the server test above).

## What the administrator sees

- **On the Members page, one line of counts:** "Recovery through custodians: X of Y members have joined under the current custodians, Z under earlier ones, W refused." The counts come from a database function, and an owner or administrator can read no other person's row in `app.escrow_members`; the custodian rows the settings name, with their public keys, are readable by every member (read in `0009_escrow.ts`, policy `escrow_custodians_read`; the first part checked by `server escrow.test.ts`: `the administrators' counts name nobody`; by `core escrow.test.ts`: `an administrator reads nobody else's escrow row`; the page by `escrow.spec.ts`: `the administrator sees counts and no names`). In a small organization a count can identify a person.
- **In the audit log, nine kinds of row,** which owners and administrators read as they read the rest of the log (labels read in `apps/web/src/pages/Audit.tsx`): "Made a custodian key", "Stopped being a custodian", "Joined recovery through custodians", "Refused recovery through custodians", "Asked the custodians for a recovery", "Released a share for a recovery", "Completed a recovery", "Cancelled a recovery" and "Ended recovery through custodians". Each row about a person names that person. So an owner or administrator can read in the audit log who joined, who refused, who asked and which custodian released (read in `apps/server/src/http/routes/personal.ts`, `audited`, and `routes/escrow.ts`). The four rows about a request carry its id. No row carries a share or a key.
- An owner or an administrator sees no share, no custodian code and no request's answers. The application role cannot read the share table, and only the custodian who wrote an answer and the person who asked can read it (checked by `core escrow.test.ts`: `the application role cannot read a share`, `a person reads the releases about them and nobody else's`; the answer's read policy read in `0009_escrow.ts`).

## What escrow does not protect against

- **A threshold of custodians who also hold the database and the pepper.** They can unwrap the stored shares, open them with their codes and rebuild a person's key without the app. That leaves no record and no notice (inferred from how shares are stored: `packages/core/src/keys/escrow.ts`, `setShares`). The set-up page tells each person this.
- **Whoever restores a backup.** The restore steps keep the database and the secrets together ([`README.md`](README.md), "Restore"), so that person holds both of the things the custodians lack. Choose custodians who are not that person, and count that person as part of the threshold's trust.
- **Whoever deploys.** You name the custodians, so you can name keys you hold. You also hold the pepper and the database. Escrow asks every member to trust you with all of it.
- **Someone who can run statements as the database's application role.** One call of the start-up sweep function with `codes` deletes every share and every custodian with a key in use, and cancels every open request. The same role can store a custodian key and mark it as in use. It still reads no share, and the server seals nothing to a key the settings do not name (read in `0009_escrow.ts`, `escrow_sweep`, which any transaction with no user id may call; the pin half checked by `server escrow.test.ts`: `the application role cannot pin anyone by calling the sweep`; the deletion not run). That role can already destroy notes, so the harm is not new. A person already locked out loses their way back.
- **Whoever controls the server or the code it serves.** A changed page could capture a passphrase, a custodian code or a rebuilt key. This is the standing limit of the personal space, and escrow adds a custodian's code to what such a page could take (inferred from the design, `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, "Personal-space encryption").
- **Custodians who answer without speaking to the person.** An administrator can reset a member's password, sign in as them and ask the custodians. The request shows the reset, the real person is mailed, and the notice cannot be dismissed. A person whose only way in was that password is locked out by the reset and cannot cancel the request themselves. The custodians' call to the person is what stops it (the reset on the request and the mail are checked as above; the rest is inferred).
- **The time between a completed recovery and the new key.** The custodians who answered have each seen a share of the key in use, and together those shares rebuild it with no request and no record, until the key is replaced. What the code guarantees: the server records that a request completed after the key last changed, from the database's own times, and the unlock page will not open the space by passphrase until a replacement has run or failed (checked and run as in "The member"). What it does not guarantee:
  - The page enforces the replacement, not the server. A client that sends the key to `/api/personal/unlock` itself opens the space without one. So does the client of someone who completed a recovery through a member's session. The real member's next unlock through the page replaces the key. Until then, the gap stays open (read in `apps/server/src/http/routes/personal.ts`, `POST /api/personal/unlock`).
  - Someone who can run statements as the database's application role can clear the mark. That role may update `app.user_keys`, so it can set the time the key last changed to now, and the page then asks for no replacement (read in `packages/core/src/db/migrations/0005_user_keys.ts`, the grant on `app.user_keys`; not run).
  - An unlock with a recovery code does not replace the key. The next unlock with the passphrase does, because the code's new passphrase changes no key and leaves the mark (read in `apps/web/src/pages/PersonalUnlock.tsx`; the mark surviving a passphrase change checked by `server escrow.test.ts`: `a completed recovery makes a rotation due until the key is replaced, and a cancelled one does not`; a code unlock followed by a passphrase unlock not run in a browser).
  - Only a completed request asks for a new key. Releases under requests that closed as cancelled ask only for new shares of the same key, though a threshold of custodians may have released under two such requests (read in `packages/core/src/keys/escrow.ts`, `rotationDue`).
  - A person who leaves before the key is replaced keeps that exposure: their shares are deleted, but each custodian who answered may have kept the share they saw.
- **A custodian lowered from administrator.** They resume as a custodian with the same key.
- **A share nobody can check.** The server cannot open a share, so it cannot tell a good one from junk. A person's browser could store junk and be counted as joined. A recovery is the first time anyone learns (inferred from the design; not run).
- **Backups,** which keep the shares of a person who left, of a custodian you removed and of an escrow you turned off, until the backups are destroyed.
- **A wrong pepper.** Every release fails to unwrap, as every unlock fails ([`README.md`](README.md), "Backups"; not run for a release).

## The secret-sharing library

The split is made by `shamir-secret-sharing` 0.0.4, pinned exactly, in the web app only (read in `apps/web/package.json`).

**No audit covers the published 0.0.4.** The library's README names two audits. Both are of earlier commits:

| What                          | Commit                                     |
| ----------------------------- | ------------------------------------------ |
| Cure53's audit, February 2023 | `3383ad927211615f3d70b5ceb5489f8a149be191` |
| Zellic's audit, June 2023     | `cd8422d`                                  |
| The published 0.0.4           | `ab8673658aeece52b6961d4aade2b0a62f7e1299` |

The published code is 23 commits after Cure53's and 11 after Zellic's, and the file that does the arithmetic changed in both ranges. One of those commits matters by name: 0.0.4 does not force a non-zero top coefficient, which reverts the change made for Cure53's finding PVY-01-002. The reason upstream gave for the revert was not checked. The reports were read, not checked against the code (all from the research record, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Recovery plan, Task 1", which ran `npm view shamir-secret-sharing@0.0.4 gitHead` and compared the commits on GitHub).

What was checked here is behaviour, not the mathematics: any two of three shares rebuild a key, one share is refused, and a share from another split rebuilds a wrong key with no error (`crypto escrow.test.ts`). The server's own check of the rebuilt key is what catches a wrong one.

## What was run, and what was not

"Run locally" means on one Apple Silicon Mac, at the working tree of 2026-12-03 after the final fixes and before the final commits, against the test PostgreSQL container. The counts are from the build's own reports (`.superpowers/sdd/2026-12-03-phase-4-recovery/`, not committed). The CI runs named below are those of commit `aeacccf`, the pull request's first push, read on 2026-12-03. The fixes from the pull request's review came after it.

### Run

- **The database functions and the server routes,** on PGlite and PostgreSQL: the whole core suite and the whole server suite, with `core escrow.test.ts`, `server escrow.test.ts`, `config.test.ts` and `apps/server/src/standalone.test.ts` in them. Run locally. One test, `a release that waited for the person's lock tests the custodian again`, runs on PostgreSQL only, because PGlite has one connection. CI run id: 47113674612, job `check` (core 592 passed, server 1532 passed).
- **The crypto and the page functions in Node:** the whole web unit suite, with `crypto escrow.test.ts`, `apps/web/src/crypto/request-key.test.ts` and `web escrow.test.ts` in it. Run locally. CI run id: 47113674612, job `check` (141 passed).
- **The whole ceremony in Chromium:** `escrow.spec.ts`, 17 tests, on PGlite and on PostgreSQL, with three custodians and a threshold of 2. The pages it visits pass axe (`the pages pass axe`). Run locally. CI run id: 47113674612, job `browser`, on both engines (144 passed on each, the whole browser suite with the Keycloak specs).
- **The crypto steps alone in Chromium:** `apps/web/e2e/escrow-crypto.spec.ts`. It stays in the `main` browser project, so each whole browser-suite run ran it, after its one-line change too. Run locally. CI run id: 47113674612, job `browser`.
- **The crypto steps alone in the desktop window:** `apps/desktop/e2e/escrow-crypto.spec.ts`. Run locally during Task 1, and not run locally again after a one-line change to how it deletes its test database. CI run id: 47113674541, jobs `test (macos-latest)` and `test (windows-latest)` (73 passed on each).
- **The migration on a database that already holds notes and keys:** `core escrow.test.ts`: `the migration runs on a database that already holds notes and keys`, which migrates to `0008`, sets up two people, migrates again and unlocks both. Run locally. CI run id: 47113674612, job `check`.
- **The chart's three settings,** by `deploy/chart/check.mjs`: `the recovery settings reach both containers`. Run locally with the output `chart ok`. With `RECOVERY_THRESHOLD` taken out of the `migrate` container alone, the check failed by name. The change was put back. CI run id: 47113674416, job `render`.
- **Each behaviour's test was shown to fail with the behaviour removed,** locally, one at a time, and each was put back. The build's task reports list them (`.superpowers/sdd/2026-12-03-phase-4-recovery/`, not committed). The research record lists those of Tasks 1, 6 and 7 and of the final fixes.

An upgrade from an unreleased version of migration `0009_escrow` was not run. None was deployed.

### Not run

Nobody has run any of these. Each says what to do to run it.

- **Any CI run.** Push the branch and read jobs `check` and `browser` of workflow `CI`, and job `render` of workflow `kubernetes`.
- **Any browser but Chromium.** Firefox and Safari are stated to have what the crypto needs, from the plan's call 2, and neither was run. To run it: make a custodian key, join, and do one recovery in each.
- **A first custodian key made on the Custodian page,** under `codes` or `escrow`. The browser tests' seed makes keys through the API. To run it: as a member with no key, press "Make a key", type the code back, and read the user id and fingerprint the page shows.
- **The ceremony in the desktop app's own window.** Only the crypto steps ran there. To run it: connect the desktop app to a server with escrow on, ask the custodians, quit the app, start it again, type the request code, and finish.
- **A custodian on a phone.** To run it: make a key and release a share from a phone's browser.
- **More than three custodians, and a threshold above 2.** To run it: a server with five custodians and a threshold of 3, one join and one recovery.
- **A large space through a key replacement.** A recovery and "Turning it off" both lead to one. To run it: a space with thousands of note revisions, timed through "Replace your key".
- **The Keycloak-backed browser tests, locally, with this work in place.** They skip without Keycloak. CI runs them.
- **Mail delivery beyond the test suite's kit.** To run it: a compose stack with a real relay, one key made, one request and one release, and the three mails read.
- **An upgrade of a real deployment to this version.** The migration test above stands in for it. To run it: restore a copy of a production database, run the migration, and unlock one space.
- **The compose stack and a cluster with the three settings.** `compose.yaml` was read, and the chart was rendered. Neither was started with escrow on.
- **A start-up log read by a test.** The log lines are read in the code only. The start refused for an unknown user id is checked by its error message, not by a log.
- **The Automation folder.** It is not built. Its recovery follows this setting when it is.

### Known limits

- **The time between a completed recovery and the new key,** under "What escrow does not protect against".
- **The unlock page waits for the recovery view before it shows a form, under `codes` too.** If `GET /api/personal/escrow` fails, the page shows the error and "Try again", and nobody on that browser can unlock by passphrase or by code until it answers (read in `apps/web/src/pages/PersonalUnlock.tsx`; not run with a failing route).
- **The custodian's page says how many custodians must answer from the organization's threshold,** not from the threshold the person's shares were made with. After a change of `RECOVERY_THRESHOLD` the two can differ (read in `apps/web/src/pages/Custodian.tsx`).
- **A stored request key whose request expired is never deleted from the browser.** It is not extractable and opens only answers to a closed request (read in `apps/web/src/pages/AskCustodians.tsx`).
- **A person who typed a request code, and then opens a new request from another browser, is shown the "does not match" sentence in the first.** It is a false alarm, and it fails safe. No code is shown and nothing is accepted (from the build's review of the page, by reading; not run).
- **The count of usable shares follows the database's own mark of a custodian,** not the fingerprint comparison. After a key is changed in the database, a person can be allowed to open a request that a custodian then cannot answer (read in `apps/server/src/http/routes/escrow.ts`; the release itself is refused, checked as above).
- **One bad answer spoils a rebuild when more custodians answered than the threshold.** The page combines every answer it received, so one that opens but is not the share gives a wrong key, and the page says "The custodians' answers did not open your notes. Ask again." (read in `apps/web/src/escrow.ts`, `rebuildKey`; not run).

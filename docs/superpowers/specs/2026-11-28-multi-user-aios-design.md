# Multi-user AIOS: design

Date: 2026-11-28. Status: draft for owner approval.

## Intent

Turn the AIS-OS kit from a folder of Markdown that one person's coding agent reads into a product an organization can deploy. Everyone draws on company-wide knowledge (policies, HR, branding). Each team adds its own. Each person keeps a private space. Sign-in decides who gets what.

The kit's own test still applies: while you are away from your desk, the system observes a real event and produces an output that is faster and more accurate than you would produce yourself.

Why now: the kit has no place to enforce any of this. Whoever holds the files can read all of them.

## Goals

- Three knowledge scopes with enforced access: organization, team, personal.
- Sign-in and membership through Better Auth.
- One server that ships as a container (Docker, Kubernetes) and runs embedded in a desktop app.
- Three ways in: a web UI, a desktop app for macOS and Windows, and a connector for a person's own AI client.
- A standalone desktop mode with no server deployment, for one user on one machine.
- A built-in assistant that needs no setup from staff, running the kit's skills.
- Onboarding that installs and configures dependencies for the user wherever it can, and walks them through what it cannot.

## Non-goals

- Several organizations in one deployment. One deployment serves one organization.
- A fully offline assistant. The assistant needs a Claude model through a key or an organization's server.
- A mobile app.
- Real-time collaborative editing.
- The standalone assistant on Windows or on Intel Macs in the first releases.
- Rebuilding the 3D brain as a product view. It stays a kit skill for now.

## Anti-goals

These would make the product a failure even if it works.

- A setup so involved that staff do not adopt it.
- A personal space that an administrator can read through the app, an impersonated session, the database or a backup.
- An assistant that a planted instruction in a shared note can use to move one person's private notes somewhere others can read.
- Two codebases, one for the server and one for standalone, that drift apart.

## Constraints

Each is verified at the source named, unless marked.

- Users may not sign in with their own Claude account inside a third-party product without Anthropic's approval (Agent SDK overview). The organization holds the model key, or a user brings their own.
- The Claude Agent SDK cannot route to non-Claude models (Claude Code gateway page).
- Skill steps that run shell commands are safe only inside an isolation boundary, with the model key held outside it (Agent SDK secure-deployment guide, as reported by research).
- Better Auth authenticates and stores membership. It does not guard application data. Our code checks scope on every read and write (Better Auth organization docs, as reported).
- Electron's built-in passkey support does not provide the PRF extension that turns a passkey into an encryption key, and synced passkeys have reported PRF mismatches between devices (Electron docs and an Apple developer forum thread, as reported). A passphrase is the dependable unlock method.
- OpenShell supports Kubernetes and Apple Silicon. It refuses Intel Macs, and it has no supported route on Windows today (its installer and support matrix, checked directly).
- Hosted AI clients such as claude.ai and ChatGPT call from the vendor's cloud and cannot reach a private-network server without a public endpoint or a tunnel (as reported).

## Approaches considered

**A. Assistant first.** The server runs the assistant per signed-in user. Staff open the app and chat. This is the zero-setup experience, and the largest build. Nothing ships until sandboxing, key handling and the chat UI all work.

**B. Connector only.** The server holds knowledge and permissions and exposes them to people's own AI clients. Small build. It fails the main goal, because a person without a coding agent has nothing to open.

**C. Layered. Chosen by the owner.** Build the knowledge and permission core first, then the connector, the desktop app and the assistant on top of the same permission layer. It reaches the same product as A, proves the shared hard part first, and gives engineers something usable early.

## Owner decisions

| Topic | Decision |
|---|---|
| Sign-in | Better Auth |
| Deployment | Container for Docker and Kubernetes, plus packaged macOS and Windows apps |
| Standalone | The desktop app runs the same server embedded, for one user |
| Container runtime | Podman, never Docker Desktop, to avoid licence concerns |
| Intel Macs | Unsupported for the standalone assistant, stated as a known caveat |
| Windows | Virtualization, with its admin step and restart, is a stated requirement where a sandbox is needed |
| Standalone model access | Both: the user's own key, or connect to the organization's server |
| First administrator | A one-time token, or bootstrap from environment variables or secrets at deploy |
| Personal space | Encrypted so administrators cannot read it. Unlockable by the user, plus an optional vault that nothing server-side can read |
| Recovery | A per-deployment setting. Default is user-held recovery codes. An organization may turn on escrow |
| Background access | An opt-in Automation folder per user. Other personal notes are read only while the user is unlocked |
| Background runs | Finish on next unlock. "Keep unlocked" and "approve from phone" are named later options |
| Desktop assistant | Mac first, using OpenShell. Windows later |
| Sign-in methods | Flexible: any OpenID Connect provider, several at once, plus email and password with invite links. SMTP for mail. All configurable at deploy time through environment variables or secrets |
| Connector and personal notes | Not at first, yes long-term. Build so it can be added after its own design round |
| Skills through the connector (2026-11-30) | A Claude Code plugin and the MCP skills extension. No MCP prompts, which only Claude Code shows and which cannot carry a skill's files |
| Clients without a metadata document (2026-11-30) | Pre-registered public clients from deploy-time configuration. Dynamic registration stays off |
| Hosted AI clients (2026-11-30) | Documented only. They call from the vendor's cloud and need a public endpoint. No tunnel is built or tested |
| Windows signing (2026-12-01) | Phase 3 ships Windows builds unsigned, with written steps for testers. Signing is a later task. Every signing route warns about a new publisher at first, so no route meets "no warning" on day one |
| macOS signing (2026-12-01) | Signed and notarized from the first build, with the owner's existing Apple Developer account |
| Standalone backup (2026-12-01) | A backup carries the pepper, encrypted under a random backup key shown once with the recovery codes |
| Standalone sign-in (2026-12-01) | No sign-in screen. The app creates the account at first run, keeps a generated password in the operating system's secure storage and signs in itself. The person types only the passphrase |
| Identity providers in the UI (phase 4, 2026-12-01) | Only an owner may add or change an identity provider. Whoever adds a trusted provider for a domain can sign in as anyone in it |
| SCIM and membership (phase 4, 2026-12-01) | A person the directory pushes becomes a member at once, with the default role, whatever the provider's join rule says. One exception, proposed in the identity plan (call 33) and approved with it, 2026-12-02: a person an administrator removed stays out when the directory pushes them |
| Server image (phase 4, 2026-12-01) | Published publicly on the repository's GitHub Container Registry, beside the desktop releases |
| Escrow and departed members (phase 4, 2026-12-01) | Custodians may never recover the space of someone who has left |
| Escrow turned on later (phase 4, 2026-12-01) | A person who wrote notes before escrow was turned on may refuse it, and may export first |
| Custodians (phase 4, 2026-12-01) | An administrator may not be a custodian |
| Purge (phase 4, 2026-12-01) | Stays by hand, at an administrator's choice. No automatic retention period |
| Vault key and the server (phase 4, 2026-12-01) | No wrap of the vault key is stored on the server, under a passphrase or anything else |
| Vault notes in a browser (phase 4, 2026-12-01) | The web UI shows that they exist and says they open in the desktop app. It never opens them |
| Vault recovery (phase 4, 2026-12-01) | A recovery key the person keeps, required before the first vault note. Escrow never covers the vault |
| Turning the vault off (phase 4, 2026-12-01) | A per-deployment switch, on by default |
| What the server holds about the vault key (phase 4, 2026-12-03) | A one-way check value derived from the key, so a device can tell a right key from a wrong one. It is not a wrap and nothing opens from it |
| The vault recovery key (phase 4, 2026-12-03) | The vault key itself, written out with a four-bit check. A person with the vault open may see it again after the vault passphrase |
| Deleting a vault (phase 4, 2026-12-03) | A person may delete their own vault and start again, and is mailed where mail is set up. A deleted note can be restored for 30 days. A deleted vault cannot |
| Locking the vault (phase 4, 2026-12-03) | It locks when the operating system locks the screen, sleeps or switches user, and keeps unsaved text. No idle timer |
| With the vault off (phase 4, 2026-12-03) | People keep unlock, read, export and delete of the vault notes they have, and cannot create or write |
| Server image and chart names (phase 4, 2026-12-01) | The image is `ghcr.io/jrmatherly/ai-os-multiuser/server` and the chart is `aios` under `ghcr.io/jrmatherly/ai-os-multiuser/charts`. Each carries the server's version and no `latest` |
| Server releases (phase 4, 2026-12-01) | A signed tag `server-v<version>`, pushed on the owner's word, as desktop releases are. The first is 0.1.0. The owner makes the two packages public |
| Server image architectures (phase 4, 2026-12-01) | `linux/amd64` and `linux/arm64` |
| Proof of a Helm install (phase 4, 2026-12-01) | A CI job on a throwaway kind cluster. No cluster on the owner's Mac and no install on his home cluster. Traefik is the ingress controller the test uses |
| Network policy in the chart (phase 4, 2026-12-01) | On by default. It admits the app's port only from the ingress controller, which the operator must name |
| The directory and existing people (phase 4, 2026-12-02) | Lifecycle only. The directory can deactivate and reactivate anyone, but never changes an existing person's email or name, and owners and administrators are linked by the directory's stable id, never by email. Deactivating the last active owner is refused |
| Returning after a directory deactivation (phase 4, 2026-12-02) | Any directory deactivation or delete removes the person's password, passkeys and provider accounts. A push with a different directory id for a deactivated account's address is refused until an administrator purges or releases the old account |
| SCIM and the paired provider (phase 4, 2026-12-02) | With SCIM on, a sign-in through the paired provider needs a directory record. Others see a page saying the directory has not sent them yet. People who sign in another way are labelled as not managed |
| Removing another person's passkeys (phase 4, 2026-12-02) | An administrator may remove a member's or an editor's, and only an owner an owner's or an administrator's. Each removal is in the audit log, and the person is told in the app and by mail where mail is set up |
| Phase 5 as six plans (2026-12-04) | Session core, leak-prevention rules, chat, skills, budgets, deployment, in that order. One pull request each. Each later plan is written when its turn comes |
| The assistant's model source (phase 5, 2026-12-04) | The organization's credential is held by the sandbox's key proxy, with an optional base URL for an organization's own Anthropic-compatible gateway. The credential must be a Console API key or a cloud provider's. A proxy backed by subscription-plan logins may not serve a deployment's users, by Anthropic's terms. Note, 2026-12-06: the owner's decision of 2026-12-05 moved the credential from the sandbox's key proxy to the server's meter (`decisions/log.md`, "Plan 5: spend is counted and refused by a meter of our own"). The server holds the organization's credential now, the key proxy holds the meter's access key, and the base URL names the meter's upstream. The rule on which credential may be used is unchanged |
| Approving a shared write (phase 5, 2026-12-04) | Every write to an organization or team note asks, each time. There is no "always allow" |
| The assistant and personal notes (phase 5, 2026-12-04) | Off unless a deployment turns it on. A person is told where their text goes before the assistant first reads a personal note: to the model's endpoint, which may keep it, and to a gateway the organization runs if one is set |
| How long an approval waits (phase 5, 2026-12-04) | Its own limit of five minutes. No answer is a refusal |
| What an approval shows (phase 5, 2026-12-04) | The change as a diff, with every link's full address and any character that does not print made visible |
| A record of a run's network requests (phase 5, 2026-12-04) | Built in plan 4, with skills. Until then a run can make no request beyond the model |
| A run when its person's access changes (phase 5, 2026-12-04) | A removal from a team or a changed organization role stops that person's run at once |
| The assistant switched off (phase 5, 2026-12-04) | A signed-out request gets 401 and a non-member 403, as built. A member gets 404 |
| A person stopping their own run (phase 5, 2026-12-04) | Not logged as a failure |
| A shared write and its approval (phase 5, 2026-12-04) | The server writes an organization or team note for the assistant only against a one-time ticket, made when the person approved that exact change. It does not rely on the assistant's process asking first |
| The assistant writing personal notes (phase 5, 2026-12-04) | A new personal note needs no approval. A change to an existing one asks, as a shared write does. A personal note the assistant wrote is recorded as written by it |
| Lock and a running turn (phase 5, 2026-12-04) | Locking the personal space stops a run that has read personal notes, at once. The key's idle expiry and the end of that session stop it within 30 seconds. A run that has read only shared notes goes on |
| Turning the assistant's personal notes on (phase 5, 2026-12-04) | The server refuses to start with the switch on until the chat plan ships. From then the server keeps a record that each person was told where their text goes, and reads no personal note for the assistant without it. A changed model endpoint or gateway asks the person again |
| How long a conversation is kept (phase 5, 2026-12-04) | In the server's memory only, while the person's sandbox lives. Nothing is written to the database or a backup. The screen says when a conversation will be forgotten, a person can save an answer as a personal note of their own, and a person can end one conversation |
| Spaces and tabs in an approval (phase 5, 2026-12-04) | The approval screen draws them: each tab and each run of two or more spaces in an added line is marked with a count, and one sentence totals them. The server sends the text as it is. Lookalike letters are not marked, and are written down as not closed |
| A hidden character and its mark written out (phase 5, 2026-12-04) | The server's `showHidden` also marks a literal `⟦`, so the two never look the same in an approval. Found by the chat plan's review, and built in that plan |
| What the notice names (phase 5, 2026-12-04) | The host the server sends text to, and one line the administrator writes naming who operates the model (`ASSISTANT_MODEL_OPERATOR`, required with personal notes on). The notice always says the receiver may keep the text. The server keeps what each person was shown, and agreeing is in the audit log |
| How an answer is drawn (phase 5, 2026-12-04) | Built as elements from the Markdown parser's tokens, with no HTML injected and no library, behind a guard that turns an answer that is too long, too deep or too indented into plain text. No address in an answer can be clicked |
| A link to a note, in an answer (phase 5, 2026-12-04) | The one address that can be clicked: exactly `/notes/<id>`, at most ten in an answer. The page fetches the note itself and labels the link with the note's real title |
| Where an approval is drawn (phase 5, 2026-12-04) | Outside the transcript, in a region of its own, so text in an answer cannot stand where the real buttons stand. Each turn has a heading the page writes that says who is speaking |
| More time for an approval (phase 5, 2026-12-04) | A person can extend an approval's time once, for another full limit |
| Who approves a shared skill (phase 5, 2026-12-05) | The owner only, through a permission statement on the owner role. Owners, administrators and editors may submit a version. An owner's own skill needs no second person, and the audit row names the author and the approver |
| The first kit skills in the assistant (phase 5, 2026-12-05) | grill-me and onboard. grill-me saves one personal note per answer. onboard's own half writes the person's notes, and its organization half runs only for those who may write organization notes, each write approved. level-up and audit later. link and 3d-brain are not shipped |
| Shell commands in skills (phase 5, 2026-12-05) | None in plan 4. When a shell arrives it runs in a second sandbox with no network, because a command `claude` starts inherits its network rule and its credential (`../research/phase-5/skills.md`) |
| Personal skills (phase 5, 2026-12-05) | Not in plan 4. Only skills the server put in place, approved and pinned, load, and nothing the sandbox writes loads as a skill |

## Calls made in this design

The owner did not decide these. Each is open to correction.

- **Stack:** TypeScript throughout. pnpm workspaces with turbo. Hono on Node for the server. Kysely for queries and migrations. A Vite single-page app for the web UI. Electron for the desktop shell.
- **Database:** PostgreSQL in the container and PGlite, an embedded Postgres, in standalone. One SQL dialect and one migration path. Research ran Better Auth with organizations, teams, SSO, SCIM and passkeys on PGlite, including three forced kills mid-write. The MCP plugin first ran on 2026-11-30, in phase 2's Task 1, which migrated it on PGlite and PostgreSQL.
- **Where knowledge lives:** rows in the database, with Markdown import and export. Files on disk cannot enforce per-user scope for a multi-user server.
- **One organization per deployment:** organization creation is closed after bootstrap.
- **Unlock method:** a passphrase is primary. Passkey unlock is offered only where it is proven to work.
- **Tool versions for developers and CI:** pinned with mise. End users never install mise. The desktop app downloads release files itself and verifies checksums.
- **"Keep unlocked" window, if built later:** capped at 24 hours, and administrators can lower it.
- **Automation folder recovery:** follows the deployment's recovery setting.
- **Connector, from the phase 2 plan (2026-11-30):**
  - Every connection asks for approval. No consent is kept, because a kept one would let any program on the person's computer reconnect an approved client with no page shown.
  - Only client hosts an administrator lists may identify a client by metadata document. The default list is `claude.ai`.
  - A password change or reset ends that person's connections, as removal does.
  - The audit log records consent, the first token of each connection and a disconnect by the person, by the app, by removal and by a password change or reset. A token refresh is not recorded: with five-minute tokens it would add a row per client every five minutes. Two kinds of disconnect write no row: a connection the provider ends because a refresh token was used again (run in the branch review, on PGlite), and a connection ended at start-up because its client or its client's host left the configuration (read in `apps/server/src/connector/clients.ts`).
  - A person may approve a connection with fewer permissions than the client asked for.
- **Desktop app, from the phase 3 research (2026-12-01):**
  - electron-builder with electron-updater, and updates from this repository's public GitHub Releases.
  - Electron 45, until Better Auth's Electron plugin stops calling the secure-storage functions Electron 46 removes.
  - The window loads from a custom scheme whose handler forwards to the socket, keeps cookies in the main process and adds the `Origin` header. The handler sits on a session that loads nothing else.
  - Every desktop sign-in shows an approval page in the browser, as a connector connection does. A session is never handed to the app silently.
  - On PGlite the connection drops to a restricted role once after migrating, so a query outside a transaction sees no rows.
  - PGlite takes no lock on its folder, so the app allows one instance.
  - No tray or login item in phase 3. Phase 6 adds them.
- **Recovery, from the phase 4 recovery plan (2026-12-03).** The numbers are that plan's calls:
  - Call 1. Each person's data key is split with Shamir's scheme, and each share is sealed to one custodian's own public key. No key opens more than one person's space.
  - Call 3. A custodian's private key is derived from a custodian code shown once. Nothing secret of a custodian is stored on the server.
  - Call 6. A custodian's own key is split among the other custodians only, so full coverage needs one more custodian than the threshold.
  - Call 7. The application role reads four escrow tables and writes none. Every write is a database function, and a share leaves only through the one that writes the release record in the same statement.
  - Call 11. Three deploy-time settings. Each custodian is named by user id and key fingerprint, a new key is pending until the settings name it, and the server compares the fingerprint on every use.
  - Call 14. A custodian is current while their key is pinned and they are a member who is neither owner nor administrator. The rule holds per instant, so a custodian raised to administrator stops being one and resumes if lowered.
  - Call 16. A person who holds no shares may refuse escrow or put the question off. A person who joined has no way to withdraw.
- **Assistant, from the phase 5 session-core plan (2026-12-04).** The numbers are that plan's calls, each as built:
  - Call 1. The server never holds the model credential. An operator creates the provider and its profile in OpenShell with OpenShell's own tool, and the server's configuration names that provider.
  - Call 2. The assistant is off unless `ASSISTANT_OPENSHELL_URL` is set. Off, each assistant route answers 404 to a member.
  - Call 3. One sandbox per person and one run at a time per person. A second request while one runs answers 409.
  - Call 4. A sandbox is tied to the organization role and the team ids it started under. A turn whose actor differs stops that sandbox and starts a fresh one. This is what ends a conversation when a person leaves a team, which locks nothing else.
  - Call 5. A conversation exists only in the sandbox that made it. A request that names one its sandbox does not hold answers 410.
  - Call 6. Locking a person stops their sandbox. One wrapper around the key bus is built before Better Auth and handed to both, so a removal, a ban, a password reset, a deleted user and a directory deactivation all end the run. The end of a session ends a run that session started and leaves the sandbox. Purge and key rotation do not pass through the wrapper: they concern the personal space, which this plan cannot read. As built, a start never begins while a stop of that person's earlier sandbox is pending, because both carry one name.
  - Call 7. A sandbox stops after 600 seconds idle, at most 4 run at once, and a turn ends after 300 seconds. All three are settings. A turn also ends after 20 steps of the model, which is not a setting. As built, a turn that nobody reads is ended by its request closing, its session ending or the deadline. The chat plan's call 1 reversed the first of these: since that plan a turn goes on when its reader leaves.
  - Call 8. The tools are an allowlist at both ends. `tools: []` removes the built-in tools, a test pins the exact set the model is offered, and a `canUseTool` callback on the server refuses every tool but the three note tools. `allowedTools` is not set: the SDK never calls `canUseTool` for a tool that `allowedTools` names, so with it the callback was not in the path of the three.
  - Call 9. The sandboxed process gets three variables and nothing from the server's environment: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and, when set, `ANTHROPIC_BASE_URL`.
  - Call 10. The model endpoint is a setting with a default. `ASSISTANT_MODEL_BASE_URL` is optional, takes an `https` address with no path, and defaults to Anthropic's API.
  - Call 11. Tests use a fake model server in the repo's test folder, never a real one. Anthropic promises no stable contract for a fake. Two guards: the Claude Code version is the one the pinned SDK bundles, and the fake reads only the fields it needs. As built, the SDK reports a failed upstream call as a success result with an error flag, and quotes the upstream body in an assistant message. A turn treats the first as a failure and drops the second.
  - Call 12. Most tests run the SDK's bundled `claude` as a child process of the test, through the same sandbox interface. Only `openshell.sandbox.ts` uses OpenShell.
  - Call 13. A sandbox's name mixes in the deployment's public URL, so two deployments that share a gateway never touch each other's sandboxes. As built, the name is `aios-` and the first 14 hex characters of a SHA-256 of the URL and the user id, because OpenShell refuses a name over 19 characters.
- **Assistant, from the phase 5 leak-rules plan (2026-12-04).** The numbers are that plan's calls, each as built. Calls 1 to 20 were in the plan the owner approved. Calls 21 to 30 were made during the build, and the plan gives each one's reason:
  - Call 1. Ten tools, each of one kind: three read shared notes, three read personal notes, two write shared notes and two write personal notes. A tool's name alone says its kind and whether it asks.
  - Call 2. The personal tools are separate tools, not a `personal` scope on the shared ones. The connector's rule that a personal target never passes is untouched.
  - Call 3. A run is offered the personal tools only when the deployment turned them on, the request asked for them, and the request came over HTTPS or to a localhost deployment.
  - Call 4. The mark is set when any personal tool returns without an error, a write included. Text a person types is not marked, so `personal: false` on an approval means no personal tool was used, not that the run holds no private text.
  - Call 5. The mark lives on the sandbox, with every session whose key a personal tool used, and ends when the sandbox does.
  - Call 6. A marked sandbox is stopped, and its run with it, when any of those keys is gone. The pool checks at the start of a turn and at each 30-second sweep, and the lock route asks it to check at once.
  - Call 7. An assistant's personal read counts as use of the key. A wait for an approval does not.
  - Call 8. An approval sends both sides of the change, and the screen is to draw the diff. No diff library is added.
  - Call 9. An approval's id is the SDK's own id for the tool call.
  - Call 10. The wait is a setting, `ASSISTANT_APPROVAL_SECONDS`, 30 to 3,600, default 300. While a turn waits its own clock is paused and the person's slot stays busy.
  - Call 11. A refused or expired approval is an answer to the model, not the end of the turn.
  - Call 12. An approval is refused before it is shown when its note cannot be read at that moment or the update's base is not the note's current revision. A change made during the wait is caught by the write's own revision check.
  - Call 13. One audit row per approval, written when it is settled, with the tool, the scope, the outcome and whether the run was marked. It holds no team id. An approval cut off by a lock, a stop, a server stop or a dropped connection is settled as `refused` and its row is written, so those are recorded with the same word as the person saying no (read in `apps/server/src/assistant/turn.ts`; on a server stop, only if the write finishes before the database closes, read in `main.ts`, not run).
  - Call 14. A team removal or a role change aborts the run and leaves the sandbox, through a callback handed to `createAuth`, not the key bus, which would also lock the person's space.
  - Call 15. A turn logs no `STOPPED` ending.
  - Call 16. A ticket is keyed by the tool's name and a SHA-256 of its parsed input as JSON with sorted keys, lives in the turn, and is used once.
  - Call 17. The two shared-write tools and `update_personal_note` are declared `always_ask` on the SDK server. No test can fail without the declaration.
  - Call 18. An approval names the team, not only its id.
  - Call 19. The turn's stream sends a comment line every 15 seconds. Since the chat plan the line is sent on the conversation's stream, `GET /api/assistant/chats/<id>/events`.
  - Call 20. `runTurn`'s and `pool.turn`'s new inputs are optional.
  - Call 21. The list of links on an approval is read with `marked`, the parser the web page renders with, and lists every link and image address and every raw HTML tag whole. The server depends on `marked` 18.3.0 for it, against the approved plan's "adds no dependency". Decided 2026-12-06: the server keeps it, bounded by a size check and a parse in a worker with a deadline (`decisions/log.md`; `../research/phase-5/marked.md`). Built 2026-12-06: a body over 1 MiB is refused before the approval, and the parse runs in a worker stopped after 1 second, which refuses the write.
  - Call 22. A session with no key of its own does not continue a marked sandbox. It gets 409 while a run is active, and otherwise a fresh sandbox.
  - Call 23. A session with its own key that continues a marked sandbox joins the mark.
  - Call 24. The key check comes before the busy check, so a turn after the key is gone stops the marked run it would otherwise wait behind.
  - Call 25. The turn's clock counts its pauses, so two approvals waiting at once keep it stopped.
  - Call 26. An unexpected error while the gate reads a note is logged by its class name and denied as "Not found.".
  - Call 27. `createAuth` cannot be built without the access-change callback, and the callback runs even when the audit write fails.
  - Call 28. An approval names a team only when the person is in it.
  - Call 29. The stale-save answer is one helper, shared by the connector and the assistant.
  - Call 30. A raw character that does not print in one of the assistant's test files fails a test.
  - Call 31. A turn that ends in an error, a stop or a timeout, or that its caller leaves, kills its `claude` process at once. A `done` turn is left to save its conversation. Given the SDK's 2-second grace, a stopped run's process sent the conversation to the model once more. The chat plan's call 1 reversed "or that its caller leaves": a caller that leaves no longer ends the turn.
  - Call 32. An approval's links are read from the title and the body apart, so a title cannot hide the body's links.
  - Call 33. The gate checks that the person may make a shared write before it shows an approval, and denies one the handler would refuse with the handler's own sentence.
- **Assistant, from the phase 5 skills plan (2026-12-05).** The plan is `../plans/completed/2026-12-05-phase-5-skills.md`. Its calls 1 to 36 were in the plan the owner approved, and are listed there under "Calls made in this plan". Calls 37 to 55 were made during the build and are under "Calls the build made". The owner decided call 37. He has not decided the others. The ones a person or an operator can see:
  - One store a deployment can change, in the database. The kit's six skills stay as files in the release, for a person's own AI client, and the assistant does not load them (call 1).
  - A version is a name, a one-line description, one text and two flags. No other file (call 5).
  - Skills reach a sandbox as a plugin folder the server composes and writes again at every turn (calls 7 and 24).
  - A stop or a new version ends the conversations that loaded the old text, and each answer being written that could use it (calls 22 and 29). No sentence tells the person why (call 35).
  - One author may have five versions waiting, a server has at most 50 skills in use, and an owner can turn a version down (calls 25, 32 and 36).
  - The network record is `assistant.network` audit rows, one at a turn's end and one at a stop, and a stop waits up to five seconds for the log (calls 16, 17 and 33).
  - Made during the build: a skill counts as loaded when it is called. A run that was cut short, a call the server cannot read, and a question typed with a leading `/` count as having loaded every skill the run was given (calls 41 and 42).
  - Made during the build: approving the version already in use ends nothing (call 47).
  - Made during the build: names in a sentence are joined as English joins a list, "a, b, and c" (call 51).
  - Made during the build: the review of the shipped version reads "Version 0 of {name}" and has one button to bring it back (call 50).
- **Assistant, from the phase 5 chat plan (2026-12-05).** The numbers are that plan's calls, each as built. Calls 1 to 20 were in the plan the owner approved. The calls made during the build are listed in the plan, `../plans/completed/2026-12-04-phase-5-chat.md`, under "Calls the build made", and the ones a person or an operator can see are at the end of this list.
  - **What this plan reversed in plans 1 and 2.** Three of its calls undo parts of the two plans before it:
    - Call 1 reverses, in plan 1, "when the request's connection closes, the turn's signal is aborted" and its test `a dropped connection ends the run`. In plan 2 it reverses the part of call 31 where a caller that leaves ends the turn, that plan's Review Focus 1, and the test `a dropped connection refuses a waiting approval`. The tests that replace them are `a reader that drops does not end the run` in `apps/server/src/http/routes/assistant.test.ts` and `a follower that leaves does not end the run` in `apps/server/src/assistant/chats.test.ts`.
    - Call 3 reverses plan 1's turn route, which answered a question with the event stream itself, and plan 2's "the turn's stream carries an approval event". The request field `conversation` is now `chat`.
    - Call 4 reverses plan 1's `503 ASSISTANT_SANDBOX` for a sandbox that cannot start, and removes its test `a sandbox that cannot start answers 503`.
  - Call 1. A run is detached from the request that started it. It ends at its time limit, at 20 steps of the model, on a stop, on a lock when marked, and on a change of access.
  - Call 2. The page names a conversation by an id the server makes, not the SDK's session id.
  - Call 3. Starting a turn answers with JSON, `{ chat }`. Reading is a separate request that serves a first view and a reload alike.
  - Call 4. A failed sandbox start is an `error` event with code `SANDBOX`. `503 ASSISTANT_SANDBOX` remains for one case, a turn posted while the server is stopping.
  - Call 5. The log is capped at the start of a turn. A conversation whose log holds 2 MiB takes no further turn, and a person has at most 20 conversations. One turn can still add more than that.
  - Call 6. A settled approval keeps no body in the log. Its path and title stay.
  - Call 7. A team removal or a role change removes the person's conversations as well as stopping their run. The log is readable only by a session whose role and teams are the ones the sandbox was started for.
  - Call 8. The notice's version is a SHA-256 of a template number, the host and the operator's line. The OpenShell gateway's address and the model's name are in neither the version nor the notice. A purge deletes the row.
  - Call 9. Agreeing writes one audit row, `assistant.notice`. There is no route to withdraw: the switch is off at every page load.
  - Call 10. Saving an answer uses the notes route the page already has.
  - Call 11. Each answer is in an error boundary of its own.
  - Call 12. The Assistant entry is gated by a hook that reads `GET /api/assistant` once and hides the entry on a 404.
  - Call 13. Browser tests run against a second entry point of the server, in `src/testing/`, that swaps in the local sandbox and a scripted model. The container image deletes it, and a repo rule keeps `main.ts` from importing it.
  - Call 14. A person sees one waiting line until the first event, and a second sentence after five seconds.
  - Call 15. Ending a conversation removes it from the log and the pool's set. Its session file stays in the sandbox until the sandbox stops.
  - Call 16. An address with an HTML entity in it is shown as listed, and no decoded form is shown beside it.
  - Call 17. A conversation whose first answer failed starts afresh on its next turn.
  - Call 18. A sandbox that fails takes the person's conversations with it, whether it fails to start or fails inside a turn.
  - Call 19. The stream says when it has caught up, with one `ready` event.
  - Call 20. The pool owns the log. A person's conversations are a field of their record in the pool.
  - Made during the build, and visible to a person or an operator. The owner has not decided these:
    - The notice's host carries its port when the base URL has one.
    - The sentence that tells the model how to link a note is in the assistant's own tool descriptions only, not the connector's.
    - A character that does not print is marked in an answer as it is in an approval. A zero-width joiner or non-joiner is left unmarked in an answer's running text, where emoji and several scripts need it, and marked inside an address.
    - An answer decodes six named HTML entities and numeric ones. Any other named entity is shown as typed.
    - An image in an answer is drawn as the word "image: ", its alt text and its address. That word is new and was not in the owner's table of sentences.
    - A press on **Allow**, **Don't allow** or **More time** is ignored for half a second after the set of waiting approvals changes, so a press aimed at one approval cannot land on the one that took its place.
    - "Where my personal notes go" is a button that opens the notice in place, not a link.
    - The page is one route, `/assistant/:chat?`, so the text a person has typed survives a forgotten conversation.
    - A code block in an answer has no `dir="ltr"`, so one inside a right-to-left list reads right to left.
- **Assistant, from the phase 5 budgets plan (2026-12-05).** The plan is `../plans/completed/2026-12-05-phase-5-budgets.md`. The owner decided two things, listed there under "Decided by the owner", and answered three questions, under "Answered by the owner". Its calls 1 to 27 were in the plan the owner read and are under "Calls made in this plan", each as built but for calls 6 and 10, which carry a "Corrected after the build" note. Calls 28 to 45 were made during the build and are under "Calls the build made". The owner has not decided them. The ones a person or an operator can see:
  - Call 28, changed on 2026-12-25. An administrator's own price for a model reaches its prompts over 100,000 tokens too, in the shipped proportion of long to short. Only Claude Haiku 5.5 has such rates. The plan had an own row lose them.
  - Call 29. A 2xx JSON answer with no output count is charged by its size, as an estimate.
  - Call 34. The Usage page's total is the sum in micro-dollars, rounded up to the cent once. It can be less than the sum of the rows shown.
  - Call 36. A refusal for the limit that arrives before the page has read the assistant says "You have reached your spending limit for this month.", with no day.
  - Call 37. An amount on the Usage page is plain digits with an optional decimal part. `1e3`, `.5` and `5.` are refused.
  - Call 38. Words the owner has not read: "unknown user", a spoken label for each price field, dates and month names in the browser's locale, and a row in the price table for a model with no price of its own.
  - Call 40. A key that holds a control character, or white space at either end, stops the server at start.

## Architecture

### Repository layout

The kit's existing files stay where they are. New code sits beside them.

```
apps/server      the server: HTTP API, auth, MCP endpoint, scheduler
apps/web         the web UI, a single-page app the server serves
apps/desktop     the Electron shell (phase 3)
packages/core    scopes, policy, encryption, data access, shared types
packages/skills  the kit's six skills, packaged for seeding (phase 2)
deploy/          container image, compose file, Helm chart
```

`.claude/skills/` remains the authoring source for the kit's six skills. `packages/skills` is built from it. The skills the built-in assistant ships with are a second set, written by hand in `packages/skills/assistant/` for the assistant's note tools and not copied from `.claude/skills/`, because a folder there becomes a skill of the kit's own coding agent. Each records the SHA-256 of the kit file it was adapted from, and `packages/skills/src/assistant.test.ts` fails when that file changes (phase 5, plan 4, call 2).

The workspace lists its packages by name, not by an `apps/*` pattern. The kit's `/3d-brain` skill scaffolds its own app into `apps/3d-brain/`, and a pattern would sweep that in.

### Scopes and who may do what

| Scope | Read | Write |
|---|---|---|
| Organization | Every member | Members holding the organization editor permission |
| Team | Members of that team | Members of that team |
| Personal | The owner, subject to the tier below | The owner, subject to the tier below |

**Team scope is not private from administrators.** Administrators create teams and assign members, so an administrator can join a team and read it. Every membership change is written to the audit log and shown to that team's members. Only the personal space is protected from administrators.

**Note shape.** A note is a path within its scope, a title, and a Markdown body. Text only, no attachments in the first releases. Every scope keeps revisions. A save carries the revision it was based on and is refused if that revision is stale.

Personal notes carry a tier. The column exists from phase 1. Only Standard is built in phase 1. Vault is built in phase 4 (see "Personal-space encryption"). Automation is not built.

| Tier | Who can decrypt |
|---|---|
| Standard | The server, only while the owner is unlocked |
| Automation | The server at any time, for that owner's scheduled runs |
| Vault | Only the owner's desktop app, in its vault window |

### Enforcement

Two layers, so a bug in one does not leak data.

1. **Policy in code.** One function in `packages/core` decides every read and write from the verified user id and current membership. Nothing reads notes except through it. Membership is checked per request and never cached in a long-lived claim.
2. **Row-level security in the database.** The application connects as a role that does not own the tables. Each transaction sets the user id with a transaction-local setting, and policies filter rows by scope and membership. Research confirmed this works in PGlite.

Every note id lookup goes through both layers. Tests include denial cases for each scope.

Rules that make the second layer real:

- Row-level security is forced on every application table. The application role is not the owner and cannot bypass it. The owner role, used only for migrations and one purge function, is the single role that can.
- Policies fail closed when the user id is unset or empty.
- Every query runs inside a transaction, because a transaction-local setting has no effect outside one.
- New tables are denied to the application role by default. A catalog test fails the build if any table lacks a forced policy.
- No `SECURITY DEFINER` functions outside a short allowlist. Views run with the caller's rights.
- PGlite runs as a superuser, which bypasses row-level security. Standalone mode switches to the restricted role before every transaction. Without that, tests would pass while testing nothing.

**What the second layer does not cover.** Better Auth's tables hold membership, and the policies trust them. They live in a separate schema under a separate role, so the application role that reads notes cannot write membership. Row-level security guards reads against bugs in the policy code. It does not guard against a bug in the code that manages membership.

### Sign-in and membership

Better Auth, with plugins added as each phase needs them: organization with teams, admin and single sign-on in phase 1, the MCP plugin in phase 2, the Electron integration in phase 3, SAML, SCIM and passkeys in phase 4.

Sign-in is flexible so that organizations of different kinds can adopt the product. A deployment turns on any mix of the methods below.

- **Single sign-on.** Any OpenID Connect or SAML identity provider, and several at once. Nothing is specific to one vendor. Each provider has a setting for how its users join: everyone who signs in through it joins with a default role, or they still need an invitation. The invitation must be at an address in the provider's domains, or one the provider verified, so a trusted provider cannot claim an invitation sent elsewhere. A SAML provider must be marked trusted, because SAML has no claim that an address is verified. A SAML answer is accepted only from the browser that started the sign-in: a cookie set at the start holds the sign-in's RelayState, and the answer must carry the same one. So SAML needs an `https` public address, or `localhost` for development (`deploy/IDENTITY.md`, "What to give the provider").
- **A directory.** One directory may push people over SCIM, paired with one deploy-time provider. A person it pushes is a member at once with that provider's default role, whatever its join rule says. One exception is built: a person an administrator removed stays out when the directory pushes them. With SCIM on, the paired provider admits only people the directory has sent, and others see a page that says so. An owner or an administrator the directory has not linked still signs in there, so that switching SCIM on cannot lock the only owner out. The directory holds a person's lifecycle only: it never changes anyone's email or name.
- **Passkeys.** A deployment may let people sign in with a passkey. It is off by default, because a passkey signs in without the identity provider. A passkey never unlocks a personal space.
- **Email and password.** For organizations with no identity provider. Joining is by invitation. An administrator creates an invitation and gets a link to copy and send.
- **Mail.** SMTP, optional. When configured, invitations, password resets and email verification are sent by mail. Without it, invitation links are copied by hand and a fresh install still works.
- **Configured at deploy time.** Sign-in methods, identity providers and SMTP are all set through environment variables or mounted secrets, so a deployment comes up fully configured with no manual steps in the UI. A deployment sets: password sign-in, OpenID Connect providers, SAML providers, the SCIM tokens and the provider they are paired with, passkeys, and SMTP. Since phase 4 an owner, and only an owner, can also add, change and remove SAML providers in the UI. An owner cannot add an OpenID Connect provider, whose client secret would be stored as plain text, and cannot make a SCIM token or switch passkeys on. Where a stored provider and a deployment's share an id, the deployment's wins and the server refuses to start.
- **Account linking.** A person who has both a password account and a single sign-on account with the same email is one user only when the provider is marked trusted and the email is verified. A trusted SAML provider counts as vouching for every address in its domains. Otherwise the accounts stay separate. A person with no account of any kind, such as one the directory made, is linked the same way. An owner or an administrator is the exception: every link added in phase 4 matches them by the id they sign in with, never by address, and the directory links them only when its `externalId` equals that id. One limit remains. An owner made at setup has only a password, and their first sign-in through a trusted provider is still matched by address, because nothing else can give them a provider account.
- **Bootstrap.** The first administrator comes from a one-time token printed at first start, or from environment variables or mounted secrets. There is no "first to sign up becomes admin", which caused a security bug in a comparable product.
  - Completion is a persistent flag set atomically under a lock. It never reopens, even if every user is later deleted or the database is restored empty of users.
  - The token is stored hashed and expires within an hour.
  - A password supplied at deploy time must be changed at first sign-in. The server warns at every start while bootstrap variables are still set.
- **Administrator powers.** Better Auth's default admin role can impersonate, set passwords and emails, and update arbitrary user fields. The design uses custom access control with no blanket admin list, and leaves out impersonation. Key material sits in our own table, out of reach of the admin plugin's user-update call.
- **Impersonation.** Independently of the above, the personal-space unlock refuses any session marked as impersonated.
- **Session checks.** Routes that touch personal space revalidate the session against the database on every request. Better Auth's cookie cache would otherwise keep a revoked session valid until the cache expires.
- **Leaving.** Removing a member or deprovisioning revokes sessions, OAuth grants and any live assistant sandbox. SCIM deactivation alone deletes sessions only, so our code revokes the rest: a directory's deactivation or delete runs the same revocation as a removal, inside the same request, and drops the person's unlocked key. It also deletes the person's password, passkeys and provider accounts, which a removal keeps. A person the directory reactivates returns as a member with the default role and no teams. The directory never deactivates the last active owner: that request is refused and recorded, because nothing can restore an owner afterwards. An address a deactivated person held is refused to a push with another directory id until an administrator releases it. The account is disabled, which also stops a removed member rejoining through an identity provider set to admit everyone. Its personal ciphertext is kept until an administrator explicitly purges it. An administrator can delete a departed member's notes and can never read them.
- **Audit log.** The application writes its own. Phase 1 records sign-in, unlock, membership changes, invitations, import and export, and recovery use. Later phases add consent, token issue and revoke, skill publication and assistant tool calls. Better Auth's own audit log is part of a paid service.
  - The application role may only insert. Entries are hash-chained. Each entry is also written as one structured log line, which is the phase 1 route to an external sink.
  - This makes tampering evident. It does not make it impossible for someone who owns the database.

### Personal-space encryption

- Each user has a random data key. It encrypts their Standard-tier notes with AES-256-GCM, one random nonce per stored revision.
- **What is encrypted.** The title, path, tags, links and body are all inside the ciphertext. The size, timestamps and number of revisions are visible to anyone with the database.
- **Binding.** Each ciphertext is bound to its owner, note and revision as associated data, so swapping one note's ciphertext for another's, or putting one revision's ciphertext in another revision's row, fails to decrypt. A server can still answer an older revision, whole, as the newest one, or withhold a revision: nothing notices a rollback (vault plan, call 16).
- **Wrapping.** The data key is stored wrapped twice: under a key derived from the user's passphrase with Argon2id, in the browser or desktop app, and under a server key that comes from a mounted secret and is never stored in the database. A stolen database alone therefore cannot be attacked by guessing passphrases.
- **Passphrase rules.** The client enforces a minimum strength. It also hard-codes a floor for the Argon2id parameters and refuses weaker ones, so a tampered server cannot downgrade them.
- **Unlock.** The client derives the key, unwraps the data key, and sends it over TLS. The server holds it in memory and drops it at sign-out or after an idle timeout. A valid session alone never releases a key, because an administrator can reset a password and an identity provider administrator can sign in as any SSO user.
  - Unlock state is keyed to the session, never the user. A second device or browser of the same user starts locked.
  - The key is dropped on session revocation, ban, removal from the organization, and any password or email change.
  - Unlock is refused on an origin that is not secure, except localhost.
  - Routes that carry a key or personal plaintext are excluded from request logging and error reporting. Core dumps are off.
- **Rotation.** Changing the passphrase rewraps the data key. A separate action creates a new data key and re-encrypts every note, for use after suspected exposure.
- **The client does not keep the key.** After unlock sends it, the browser or desktop app discards it. Exporting, changing the passphrase and rotating each ask for the passphrase again.
- **What this stops:** an administrator using the app, a password or email reset, an impersonated session, and anyone holding the database or a backup.
- **A known weaker point.** An administrator who resets a user's password can sign in as that user and request the wrapped key, then try to guess the passphrase offline. The passphrase rules and the slow key derivation are what protect against this. The same reset cannot use up the user's recovery codes, because each code needs a proof only its holder can produce.
- **What it does not stop:** someone who controls the server or the code it serves. This holds at any time, not only while the user is unlocked, because the web UI's code comes from the server and a modified copy could capture the passphrase at the next unlock. The same person controls the model key proxy, which sees any personal content the assistant sends to the model. The product says this plainly to users.
- **Search.** Organization and team notes use Postgres full-text search. Personal notes have no plaintext index at rest. They are searched in memory while unlocked. Vault notes are searched in memory in the desktop app's main process, with the same matching, and never on the server.
- **Vault (phase 4).** Notes encrypted and decrypted only on the device. The server stores ciphertext and never receives the key. The assistant, server search and the connector cannot read them. The vault's guarantee holds only in the signed desktop app, and there only in its vault window, whose pages ship inside the app. The app's notes window shows pages the server serves, as a browser does, so the server could serve code there that leaks what is typed into it.
  - **As built (2026-12-03, plan `../plans/completed/2026-12-03-phase-4-vault.md`, guide `deploy/VAULT.md`).** The vault key is 32 random bytes made in the desktop app's main process. It, the vault passphrase, the vault recovery key and the opened notes exist only there and in the vault window, `app://vault`, whose session cancels every request but its own files and whose only way out is its preload. All vault cryptography runs in the main process, with the code the server uses for Standard notes.
  - On each computer the key rests in one file per server origin and person, wrapped under a vault passphrase with Argon2id and sealed with the system's secure storage. The vault recovery key is the key itself, 52 characters with a four-bit check, and is required before the first vault note. The server holds one check value per person, an HMAC of the user id under a key derived from the vault key, so a second computer asks for the recovery key and a wrong key is refused.
  - Every server reader of personal notes filters to the Standard tier. Vault notes have their own routes, which carry ciphertext only. A setting, `VAULT`, on by default, stops new vaults and writes and keeps read, export and delete.
  - The vault locks when its window closes, at Lock, at quit, at every change of session, server or mode, and when the system locks the screen, sleeps or switches user. A person may delete their vault and is mailed where mail is set up. A deleted vault note can be restored for 30 days.
  - The proof of "the server never receives a vault key" is `the server never receives a vault key` in `apps/desktop/e2e/vault.spec.ts`, which records every request the app sends through a proxy and searches them, the server's logs, its database and the app's logs for the key. Run locally, and in CI on macOS and Windows: run 47266938680, at `d5f1764`, the head that PR 37 merged as `be85849`.
  - What it does not stop: a session-holder or a server that deletes vault notes or rolls one back, another program of the same user while the vault is open (Windows above all), a hostile app update, and the vault recovery key wherever it was written. `deploy/VAULT.md` lists these.
- **Recovery.** A deployment setting, shown to each user before they write anything. Phase 1 has the default mode only, and the setting itself arrives with escrow in phase 4. Default: recovery codes held by the user. Each code is at least 128 bits, wraps the data key, works once, and is created before the user's first write. Optional, from phase 4: an escrow key split between two or more named custodians, with every use logged and visible to the user.
  - **As built (2026-12-03, plan `../plans/completed/2026-12-03-phase-4-recovery.md`, guide `deploy/RECOVERY.md`).** Three deploy-time settings: `RECOVERY_MODE` (`codes` or `escrow`), `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS`. No escrow key exists. Each person's own data key is split in their browser with Shamir's scheme, and each share is sealed to one custodian's public key, so no key opens more than one person's space. The server wraps each sealed share again under the pepper, in a table the application role cannot read.
  - A custodian's private key is derived from a code only they hold. Whoever deploys names each custodian by user id and key fingerprint, and the server compares the two on every use, so a session alone never makes a custodian.
  - A person is shown the custodians before they write anything. One who set up earlier is asked at their next unlock, and may join, refuse or put it off.
  - A recovery: the person asks from their own session, each custodian speaks to them and releases a share, and the key is rebuilt in the person's browser. Every release writes its record in the same statement. The person reads the record on their settings page, is mailed where mail is set up, and sees a notice that stays 30 days after a release. The recovery ends in a new data key.
  - Shares are deleted when a person leaves, and a release is refused for anyone who is not a member. Standalone refuses escrow. The vault is never covered.
  - A completed recovery forces a new data key. The server marks a person whose request completed after their key last changed, and the unlock page replaces the key, with new codes and new shares, before it opens the space. A passphrase change does not clear the mark. New shares go only to custodians the person was shown.
  - Under `escrow`, a start refuses an entry of `RECOVERY_CUSTODIANS` whose user id is no user's, so a mistyped id deletes nothing; under `codes` it logs the entry and goes on, and a key made but not yet named survives a restart. Refusing escrow needs the person's key, as joining does. Each audit row about a request carries the request's id.
  - What it does not stop: a threshold of custodians who also hold the database and the pepper, whoever deploys, whoever controls the server, and someone who can run statements as the application role, who can delete every share. `deploy/RECOVERY.md` lists these, and what is left of the gap between a completed recovery and the new key.

Phase 1 runs the application server as a single replica, because unlock state lives in one process's memory. Running several replicas needs a design for sharing that state and is left open.

### Connector

A remote MCP endpoint over Streamable HTTP, with Better Auth's MCP plugin as the OAuth authorization server. The plan is `../plans/completed/2026-11-30-phase-2-connector.md`.

- Scopes follow the knowledge scopes: organization read, team read, and write.
- **Personal notes through the connector: not in the first releases, planned for later.** A connector token is not the session that unlocked the personal space, so it has no key. The owner wants this added once it has had its own design round. Two things are built now so that it can be:
  - The personal read scope name is reserved, and the server refuses to grant it.
  - Unlock state is held behind an interface that maps a caller to a key. Today the only caller is a web or desktop session. A linked connection can be added later as a second kind of caller without changing the code that reads notes.
- Tokens are bound to our resource and their audience is checked. Dynamic client registration stays off. Clients identify themselves with client ID metadata documents, fetched only through the plugin's own transport. A client that cannot, or a server with no outbound internet, uses a public client an administrator lists in the deployment's configuration.
- Refresh token reuse is not tolerated. Better Auth's MCP plugin allows a 30-second reuse window by default, so the design sets it to zero. The JWT plugin's token route is disabled.
- Membership is checked on every call. Holding a scope is not enough. Access tokens are verified locally, so this check is the only thing that stops a removed member's unexpired token, and it has its own test.
- Writes through the connector record which client made them.
- Skills reach clients through the MCP skills extension, and through a Claude Code plugin an organization can push with managed settings.
- Access tokens last five minutes. They are signed tokens and cannot be revoked, so removal also deletes the member's refresh tokens, and a token is refused at issue as well as at use for anyone who is no longer a member in good standing.

### Web UI

Browse, search, read and edit notes in each scope. Unlock the personal space. Manage teams, members and invitations.

- **Rendering.** Rendered Markdown is sanitized, and the app sets a strict content security policy. Images load only from the server itself, which also closes a route for leaking data through an image address.
- **Import.** The importer picks a scope they may write to. A path that already exists gets a new revision. The import rejects `..`, absolute paths and symbolic links, caps size, file count and depth, normalizes Unicode before checking for duplicates, parses front matter with a safe loader, and never fetches a remote address.
- **Export.** A scope exports as a zip of Markdown. Exporting personal space needs the passphrase entered again and is written to the audit log. The server never writes the plaintext to disk. This matters because a script injected into a shared note would otherwise run as an unlocked reader and could export their whole personal space. A personal export holds no vault note.
- **Vault notes (phase 4).** Under the personal list, one line says how many vault notes the person has and that they open in the desktop app, or from the menu when the page is in the desktop app. The page reads a count from the server and never asks for a vault note.

### Desktop app

One Electron app with two modes, chosen at first launch.

- **Connect.** The user enters their organization's server address and signs in through the system browser. Tokens are stored with the operating system's secure storage, not in a plain file.
- **Standalone.** The same server runs in an Electron utility process with PGlite. The window reaches it over a local socket or named pipe, not an open TCP port. The socket or pipe is restricted to the current user by operating system permissions and also requires a per-launch token. A local connector port for the user's own AI client is opt-in, bound to 127.0.0.1, with Origin and Host checks and a per-launch token. Standalone has the organization and personal scopes only: one person is the whole organization, so there are no teams and no team notes.

Electron hardening follows its security checklist: context isolation, sandboxed renderers, no Node integration, restricted navigation, and a custom protocol instead of file URLs. macOS builds are signed and notarized, and their updates are signed. Windows builds are unsigned in phase 3 and do not update themselves.

**The vault window (phase 4).** A third window, opened from the menu: Vault…. Its pages are a second build of the web app, shipped inside the desktop app and served from `app://vault` on a session of its own, kept in memory only. That session cancels every request but its own files, sends anything else to a proxy nothing listens on, and refuses downloads. A third kind of IPC channel, `vault:*`, answers only the vault window's own main frame, in both modes. The main process sets the window's title, hides it from screen capture where the system allows, and quits a packaged app started with a remote-debugging switch. See `deploy/VAULT.md`.

### Deployment

A container image, a compose file for a single host, and a Helm chart. Liveness, readiness and startup endpoints. The database is PostgreSQL. Podman is the runtime for single-host installs, with no Docker fallback. The one-command start targets localhost. A real hostname is a documented next step.

- **Secrets.** Mounted files are preferred. Environment variables are accepted, including for bootstrap, with the start-up warning described under sign-in.
- **TLS.** The compose file includes a reverse proxy that terminates TLS, because unlock and browser cryptography need a secure origin. Localhost is the only exception.
- **Kubernetes (built 2026-12-02).** The chart is `deploy/chart/`, named `aios`, and the guide is `deploy/KUBERNETES.md`. One Deployment with one replica and the `Recreate` strategy, a Service, an Ingress and a NetworkPolicy. Migrations run in an init container, which alone mounts the owner credential and never mounts the pepper. The chart creates no Secret and no database: it takes the names of Secrets the operator made, and mounts from each only the keys that container reads (read in `deploy/chart/templates/deployment.yaml`). `deploy/examples/cloudnative-pg.yaml` is one way to make the database. `.github/workflows/server-release.yml` publishes the image and the chart on a tag `server-v<version>`. It is built and its dry run has passed (run 46905096729). It has never published: the first tag is the owner's to give, so the guide marks every pull from `ghcr.io` "not run from the public registry".

### Assistant

The server runs the Claude Agent SDK per signed-in user and keeps the session, hooks and permission callbacks server-side. The `claude` process itself runs inside a sandbox, started through one small interface: start an isolated process, hand back its input and output, tear it down.

| Target | Sandbox |
|---|---|
| Kubernetes | OpenShell, through its Helm chart |
| macOS Apple Silicon, standalone | OpenShell with its lightweight virtual machine, no container runtime |
| Windows, standalone | None yet. Windows uses the assistant through an organization's server |

- **Model key.** Organization-held, set once by the administrator. It lives outside the sandbox and is injected into outbound requests. Anthropic's API, Bedrock, Vertex and Foundry are supported. In standalone mode the user may enter their own key, kept in the operating system's secure storage, or connect to an organization's server. As built in phase 5's plan 5: the server holds the key, as `ASSISTANT_MODEL_KEY` or the file `ASSISTANT_MODEL_KEY_FILE` names. Its meter adds the key to each model request after the request has left the sandbox. The sandbox holds OpenShell's placeholder, which OpenShell swaps for the meter's access key, and that key buys nothing anywhere else. Only Anthropic's API is built. Bedrock, Vertex, Foundry and the standalone key are plan 6's.
- **Notes.** The sandbox reads and writes notes through the same policy layer as every other client, not through a mounted directory.
- **Spend.** Per-user budgets and usage attribution are enforced at the key proxy. As built in phase 5's plan 5: the key proxy here is a meter the server runs on a port of its own, and every model request a sandbox makes goes through it. It reads the token counts from each response, prices them from a table that ships with the server, and writes one row for each request, for the person and the run. A limit is dollars for a calendar month by UTC. An administrator sets a default, a person's own limit and the prices on the Usage page, and nobody has a limit until one is set. Once a person's month reaches their limit, the meter refuses their next model request, the answer under way ends, and a new question is refused before a sandbox starts. A person can pass their limit by the answers in flight when they cross it, two at most.

**Rules that prevent cross-scope leaks.** Shared notes are untrusted input, since anyone who can write them can plant instructions.

- A run that has read personal content loses network access beyond the model, and loses writes to organization and team scopes, unless the user confirms each action.
- Writes to a shared scope are shown as a diff for the user to approve.
- A write into the Automation folder moves content to where the server can read it unattended. The assistant needs the same confirmation for that as a person moving a note there by hand.
- Skills in a shared scope are code that every member's assistant will run. Publishing or changing one needs an approver permission, versions are pinned, and skills that run shell commands get no network by default. As built in phase 5's plan 4: only an owner approves, a version never changes, and no skill can run a shell command yet.

### Scheduled and background runs

- A run reads organization knowledge, the user's team knowledge, and the user's Automation folder.
- Any part that needs other personal notes is queued and completes when the user next unlocks.
- A run that reads private content gets no network beyond the model, writes nothing to shared scopes, and delivers only to that user's private inbox.
- Team membership is checked when each run starts, not when the schedule was created.
- The Automation folder starts empty. Creating a first schedule offers a draft context card of priorities and preferences for the user to edit and save there. The folder is visually distinct, and moving a note in or out asks for confirmation and names who can then read it.
- Deprovisioning destroys the user's Automation key and schedules.
- The Automation key is wrapped by a server secret that is kept out of the database. Someone holding both a database backup and that secret can read Automation folders. The product says so where the folder is introduced.
- In standalone mode the embedded server's scheduler runs while the computer is awake, with one catch-up run on wake.

## Phases

Each phase gets its own implementation plan, written when its turn comes. Phase 1 has one: `../plans/completed/2026-11-28-phase-1-knowledge-core.md`. Phase 2 has one: `../plans/completed/2026-11-30-phase-2-connector.md`. Phase 1 was built and passed its acceptance run on 2026-11-30, with the gaps listed under "Open and unverified". Phase 3 has one: `../plans/completed/2026-12-01-phase-3-desktop-app.md`. It was built, released as the desktop app 0.1.2, and passed its acceptance run on 2026-12-01, with the gaps listed in the same place. Phase 4 is planned as four plans, in the order Kubernetes, identity, recovery, vault. The first, `../plans/completed/2026-12-02-phase-4-kubernetes.md`, was built on 2026-12-02: the chart, the install test, the release workflow and the guide. The proof of "a Helm install passes its probes" is job `install` of workflow `kubernetes` (`.github/workflows/kubernetes.yml`), which installs the chart on a throwaway kind cluster and runs the named checks of `deploy/chart/ci/install-test.sh`. At the branch head, commit `9afc5b4`, run 46951607268 passed `changes`, `render`, `install` and `cloudnative-pg` (read with `gh run view` and in its log). The other three workflows passed on the same commit: `CI` 46951606769, `Server release` 46951606731 with `check` and `dry-run` passed and `release` skipped, and `Desktop` 46951607405. GitHub Actions was in an outage for part of that day, which is why some commits in between have a failed or missing run. Nothing is published: no tag `server-v0.1.0` exists, and the first release waits for the owner's tag. What building changed is in the plan's "Revision after building", and what is still open is under "Open and unverified". The second, `../plans/completed/2026-12-02-phase-4-identity.md`, was built on 2026-12-02 as one pull request, number 31: SAML sign-in, SCIM, passkey sign-in, SAML providers an owner manages in the UI, and the guide `deploy/IDENTITY.md`. The proof of "a user deactivated in the identity provider loses access and their unlocked key within one request" is the test `one request ends everything` in `apps/server/src/auth/deprovision.test.ts`, which runs on PGlite and PostgreSQL in job `check` of workflow `CI`. It passed in run 47014324577, on commit `b194609`, and in run 47030284250, on commit `680251e` (read with `gh run view`). The directory in that test is the test's own requests, sent as Entra and Okta are documented to send them. No real directory has been run, and Keycloak is the only real identity provider. What building changed is in that plan's "Revision after building", what the owner still has to answer is in its "For the owner, after building", and what is still open is under "Open and unverified". The third, `../plans/completed/2026-12-03-phase-4-recovery.md`, was built on 2026-12-03 as pull request 32 and merged as `76706c7`: recovery through custodians and the guide `deploy/RECOVERY.md`. The fourth, `../plans/completed/2026-12-03-phase-4-vault.md`, was built on 2026-12-03 on branch `phase-4-vault`: the vault and the guide `deploy/VAULT.md`. The proof of "the server never receives a vault key" is the test `the server never receives a vault key` in `apps/desktop/e2e/vault.spec.ts`. It passed on macOS and Windows in job `test` of workflow `Desktop`, run 47266938680, on the branch head `d5f1764` (read in its log). The branch merged as pull request 37, `be85849`. What building changed is in that plan's "Revision after building". Phase 5 is planned as six plans, in the order session core, leak-prevention rules, chat, skills, budgets, deployment. The first, `../plans/completed/2026-12-04-phase-5-session-core.md`, was built on 2026-12-04 on branch `phase-5-session-core`: the sandbox interface and its OpenShell implementation, the Agent SDK per person, three note read tools, one audit row per turn and a streaming HTTP API. It has no screen, and the phase's "Done when" is plan 2's to meet. Its proofs, with the model faked, on PGlite and PostgreSQL: `read_note refuses the caller's own personal note` and `assistantActor keeps the two read scopes and nothing else` in `apps/server/src/assistant/tools.test.ts`; `the model is offered exactly the recorded tools`, `a scripted call to a tool outside the three does nothing` and `the process is given three variables, no key and no server path` in `apps/server/src/assistant/turn.test.ts`; `a ban ends the run and stops the sandbox` and `leaving a team ends the conversation` in `apps/server/src/assistant/pool.test.ts`; and `a member's turn streams tool, text and done, and nothing after` in `apps/server/src/http/routes/assistant.test.ts`. Against a real sandbox, the six tests of `apps/server/src/assistant/openshell.sandbox.ts` passed on 2026-12-04 on an Apple Silicon Mac, with OpenShell 0.1.11's VM driver and TLS and mutual TLS sign-in on, at commit `42717a2` with the script's later teardown fix: a turn reads a team note, a second turn resumes the first, the sandbox reaches the model's host and no other, the credential is a placeholder in the sandbox, a leftover sandbox is replaced, and a start that overlaps a stop of the same name gets a working sandbox. Job `assistant-sandbox` of workflow `CI` runs the same script on a GitHub runner with the Docker driver. Its first run is recorded in `../research/phase-5/session-core.md` once the branch is pushed. The guide is `deploy/README.md`, "The assistant (not finished)". What building changed is in the plan's "Calls made in this plan" and in `decisions/log.md`, and what is still open is under "Open and unverified". The second, `../plans/completed/2026-12-04-phase-5-leak-rules.md`, was built on 2026-12-04: the write tools, the approval and the phase's planted-instruction proof, `apps/server/src/assistant/leak.test.ts`. Its record is "From phase 5's leak-rules build" below. The third, `../plans/completed/2026-12-04-phase-5-chat.md`, was built on 2026-12-05 on branch `phase-5-chat`: the chat page in the web UI and in the desktop app's connect mode, runs that outlive their request with a log in the server's memory, the approval screen, the notice and the record that a person agreed to it, and personal notes that a deployment can now turn on. Its three "Done when" lines each have a browser test in `apps/web/e2e/assistant.spec.ts`, run in Chromium on PGlite and PostgreSQL with the model faked and a local process for the sandbox: `a person asks about an organization note and the answer names it`, `a reload in the middle of an answer shows the answer`, and `a planted instruction cannot move a personal note to a team note without the person seeing it`. The desktop app's part is `apps/desktop/e2e/assistant.spec.ts` and `stream.spec.ts`, run on macOS on the unpackaged app. The counts of the whole-suite run are in `../research/phase-5/chat.md`, "The build". The phase's "Done when" now holds from the page as well as from the route, with the same limit as before: the proof's sandbox is a local process, so it does not show that only the model received the text. What building changed is in that plan's "Corrected after the build" notes and "Calls the build made", and what is still open is under "Open and unverified", "From phase 5's chat build". The fourth, `../plans/completed/2026-12-05-phase-5-skills.md`, was built on 2026-12-05 on branch `phase-5-skills`: a store of skills in the database with versions that never change, three skills that come with the server, the Skills page where only an owner approves, the skills placed in each sandbox at every turn, and the record of each sandbox's network requests. Its proofs, with the model faked, on PGlite and PostgreSQL: `a member's change does not alter another member's run` in `apps/server/src/assistant/skills.test.ts`, `the database refuses the same change made around the code` in `packages/core/src/skills/skills.test.ts`, and in a browser `a skill an editor sends does not load until an owner approves it`, `grill-me completes once`, `onboard completes once` and `onboard-organization completes once for an editor, with its write approved` in `apps/web/e2e/assistant.spec.ts`. Against a real sandbox, the twelve tests of `apps/server/src/assistant/openshell.sandbox.ts` passed twice on 2026-12-05 on an Apple Silicon Mac with OpenShell 0.1.11's VM driver, TLS off: among them, `claude` asked the model's host for `/v1/messages` and nothing else, nothing written under the sandbox's home loaded, and a process in the sandbox could not write a line the network record takes. Job `assistant-sandbox` passed on the Docker driver at `16d5832`. The "Done when" line about a shell-running skill's refused request moved, by the owner's decision, to the plan that adds a shell. The counts of the whole-suite run are in `../research/phase-5/skills.md`, "The build". What building changed is in that plan's "Corrected after the build" notes and "Calls the build made", and what is still open is under "Open and unverified", "From phase 5's skills build". The fifth, `../plans/completed/2026-12-05-phase-5-budgets.md`, was built on 2026-12-05 and 2026-12-06 on branch `phase-5-budgets`, merged as pull request 50, and then on branch `phase-5-limit`: a meter the server runs on a port of its own, which every model request of every sandbox passes, a usage row for each request, a monthly dollar limit for each person, the Usage page where an administrator sets limits and prices, and the chart's values for the meter. The organization's key moved from OpenShell's proxy to the server, by the owner's decision of 2026-12-05. Its proofs, with the model faked, on PGlite and PostgreSQL: `a turn that crosses the limit ends with LIMIT before its next model request` in `apps/server/src/assistant/turn.test.ts`; `a person at their limit is refused a new question, and no sandbox starts` in `apps/server/src/http/routes/assistant.test.ts`; `the usage page's numbers are the sum of the recorded rows` in `apps/server/src/http/routes/usage.test.ts`; `any path or method but the two is refused`, `the model gets the organization's key and only the listed headers` and `ten requests sent in the same tick: the model sees two` in `apps/server/src/assistant/meter.test.ts`; and in a browser `a person at their limit is stopped within one model turn and refused a new question` and `the usage page shows what the recorded answers cost` in `apps/web/e2e/assistant.spec.ts`. Against a real sandbox, the eighteen tests of `apps/server/src/assistant/openshell.sandbox.ts` passed three times on 2026-12-06 on an Apple Silicon Mac with OpenShell 0.1.11's VM driver, TLS off: among them, the turn's token and the meter's key passed OpenShell, the model's key was not found in the sandbox, an answer with a 5-second pause completed, and a person at their limit was stopped. Job `assistant-sandbox` passed the twelve earlier tests on the Docker driver at `2583c69`, and has not yet run the six new ones. No real model has been called and no real bill compared. The counts of the whole-suite run are in `../research/phase-5/budgets.md`, "The build". What building changed is in that plan's "Corrected after the build" notes and "Calls the build made", and what is still open is under "Open and unverified", "From phase 5's budgets build". Plan 6 is not written. Phase 5's umbrella, its plan 6, phase 6 and the unscheduled items each have a skeleton in `../plans/`, named `*.skeleton.md`. The plans of finished phases, and the skeletons they replaced, are in `../plans/completed/`. A skeleton records what the phase builds, what is decided and what still needs research. It is not a plan.

| # | Phase | Delivers | Done when |
|---|---|---|---|
| 1 | Knowledge core | Monorepo, server, Better Auth with organization, teams and invitations, OpenID Connect single sign-on, optional SMTP, deploy-time configuration, bootstrap, the data model with both enforcement layers, Standard-tier personal-space encryption with passphrase unlock and recovery codes, the web UI, Markdown import and export, the audit log, a container image and compose file | A fresh install reaches a working sign-in from one command. Every test in "Phase 1 tests" passes on both PostgreSQL and PGlite |
| 2 | Connector | The MCP endpoint, OAuth through Better Auth, scopes, skills through the skills extension, the Claude Code plugin | Claude Code signs in and reads only what that user may read. A removed member's token stops working |
| 3 | Desktop app | The Electron shell, connect mode, standalone mode on PGlite, macOS signing and updates, unsigned Windows builds | The same test suite passes against PostgreSQL and PGlite. Standalone opens no TCP port by default |
| 4 | Hardening | The Helm chart, SAML and SCIM, passkey sign-in, the escrow recovery mode, the vault | A Helm install passes its probes. The server never receives a vault key, shown by inspecting every request the desktop app sends |
| 5 | Assistant | The sandbox interface, OpenShell on Kubernetes and Apple Silicon, the organization key proxy, the chat UI, the leak-prevention rules, skill approval, budgets | A planted instruction in a team note cannot move a personal note to a shared scope or the network |
| 6 | Cadence | Schedules, the Automation folder, finish on next unlock, the private inbox | A morning brief runs with the user signed out and reads nothing outside its allowed set |

**Later, named but not committed:** the standalone assistant on Windows through a hardened Podman container, "keep unlocked", approval from a phone or desktop, and running several server replicas.

### Phase 1 tests

The suite runs against PostgreSQL and PGlite from the first commit, so phase 3 inherits a passing standalone database.

- **Row-level security alone.** With the policy code bypassed, query every table as another user, with the user id unset, with it empty, and outside a transaction. Expect zero rows each time.
- **Catalog check.** Every application table has a forced policy. The application role owns nothing. `SECURITY DEFINER` functions and views match their allowlists.
- **Canaries.** Plant a unique string in a personal note's title, path, tags, body and links. Search a database dump, the server logs and the audit log for each string and for the data key's bytes. Expect none.
- **Unlock binding.** A second session of the same user stays locked. Revocation, ban, removal and an administrator password reset each lock the space on the next request. An impersonated session cannot unlock.
- **Cross-team ids.** Request another team's note id through every route: read, revisions, search results, move, export, and as an import target. Expect refusal.
- **Bootstrap.** Two bootstrap attempts at once create one administrator. Bootstrap after all users are deleted is refused.
- **Ciphertext swap.** Put one note's ciphertext in another note's row. Expect decryption to fail.
- **Hostile input.** A fixture set of path traversal and script injection cases, run in a real browser.

## Needs its own design round later

- **Personal notes through the connector.** The likely shape: while unlocked in the web UI or desktop app, the user links one connection for the current unlock. The open problems are how the user sees and ends that link, and that the client's other tools are outside our control.

## Prototypes required before phase 5 is planned

All four were run on 2026-12-04 on an Apple Silicon Mac and passed, each with the limits in `../research/phase-5/prototypes.md`. Kubernetes was not run.

1. The Agent SDK's process running inside an OpenShell sandbox, driven through the TypeScript SDK's interactive exec. Pass: one full session with a skill that runs a shell command.
2. The model key injected at the proxy while the sandbox holds only a placeholder. Pass: the model answers, and the key is absent from the sandbox's environment and memory.
3. OpenShell's virtual machine driver on an Apple Silicon Mac, installed from release files with no Homebrew. Pass: a sandbox reaches ready.
4. Notes served into the sandbox through the policy layer. Pass: a request for another user's note is refused.

## Platform support

| Platform | Knowledge, web UI, connector | Desktop app | Standalone assistant |
|---|---|---|---|
| Kubernetes or a container host | Yes | n/a | n/a, the assistant runs on the server |
| macOS Apple Silicon | Yes | Yes | Yes, from phase 5 |
| macOS Intel | Yes | Not recommended | Unsupported |
| Windows 11 | Yes | Yes | Later. Needs virtualization enabled |

## Open and unverified

- OpenShell is pre-1.0 and at the CNCF's entry tier. Pin its release and match the SDK version to the gateway.
- OpenShell's memory use per sandbox is not measured. Its virtual machine driver uses a fixed 2 GiB.
- PGlite's behaviour on power loss is not verified. An upstream change that added recovery for a corrupt write-ahead log was closed unmerged on 2026-05-25, so a corrupt log has no repair. Standalone needs a backup and export habit.
- Passkey unlock is unproven in Electron on Windows and across synced devices.
- How several server replicas would share unlock state.

From phase 1's acceptance run (2026-11-30):

- Single sign-on has run against a mock provider only, and mail against a stand-in. No real identity provider or SMTP server has been used.
- No public certificate has been issued. Every run used `localhost` names and Caddy's own certificate authority. Podman on Linux, Firefox and WebKit were never run.
- Behind the bundled proxy on a Podman machine every client has one address. Better Auth's built-in limit counted any three sign-in requests in 10 s per address, right or wrong, so three quick sign-ins by anyone locked out everyone for 10 seconds (measured). The replacement limits per account (10 attempts without a success per 10 minutes, a device cookie for known browsers) and keeps a per-address ceiling of 30 requests per 10 s. Anyone who knows an email can still block that account's new-device sign-in for the window, and a flood above the ceiling from a shared address still blocks everyone behind that address.
- Where the client's address survives (checked 2026-11-30 on the Podman machine's Linux VM and through its gvproxy 0.9.0 from macOS, with an echo server and the deploy `Caddyfile`):

  | Environment | Forwarder | Client | Address seen | Real |
  |---|---|---|---|---|
  | Linux, rootless, bridge | rootlessport (default) | remote host | the container's own | no |
  | Linux, rootless, bridge | pasta (`rootless_port_forwarder`) | remote host | the client's | yes |
  | Linux, rootful, bridge | netavark | remote host | the client's | yes |
  | Linux, rootless, `--network pasta` | pasta | remote host | the client's | yes |
  | macOS, machine, rootless bridge | gvproxy, then rootlessport | `127.0.0.1` or the Mac's LAN address | the container's own | no |
  | macOS, machine, rootless bridge | gvproxy, then pasta | the Mac's LAN address | the client's | yes |
  | macOS, machine, any | gvproxy | `127.0.0.1` | `192.168.127.1`, shared by every local client | no |

  The bundled proxy now takes `TRUSTED_PROXIES` for a proxy in front of it. Not run: a second device on the LAN, Windows, this stack's own compose file under the pasta forwarder, a rootful machine, and Kubernetes.
- On PGlite a query outside a transaction runs as the superuser and bypasses row-level security, because the one connection drops to the application role only inside a transaction. The guard is that the query handle is not exported, but Better Auth runs on the same connection through `authDialect`. Phase 3 adds a restricted session role (see "Calls made in this design").
- Three clauses of "Phase 1 tests" hold in part. The canary test runs on PostgreSQL only, since it needs `pg_dump`. No route moves a note between teams, and the database refuses the change. Hostile input runs in Chromium against PGlite only.
- Measured on an Apple Silicon Mac: the compose stack reaches ready in about 13 s on a first run and 11 s on a restart, and unlock in Chromium takes about 150 ms at the default Argon2id settings. Slower clients were not measured.
- A recovery code whose answer is lost in transit is spent. Whether the server should allow a second take is undecided.

From phase 2's acceptance run (2026-11-30):

Run by an agent on a scratch copy of the compose stack at `https://aios.localhost:9443`, with its own project name, volumes and secrets, seeded through the product's routes with two members in different teams and one note per scope:

- Step 1 passed: `up.sh` reached ready and `smoke.sh` printed `smoke ok`, with its three new connector checks. Each new check failed when its condition was broken.
- Discovery: the protected-resource document names `<PUBLIC_URL>/mcp`, the authorization-server document advertises metadata documents and no registration endpoint, `POST /mcp` with no token answers `401` with a `resource_metadata` challenge, and registration answers `403`.
- A scripted client (Node's `fetch`, not a real AI client) with a pre-registered client from `AUTH_OAUTH_CLIENTS` completed authorize, consent and the token exchange as the first member. The token request carried no `Origin` and no cookie. The token lasted 300 seconds. Over `/mcp` it listed organization notes, read its own team's note, got "Not found." for the other team's note and for a personal note by id, and wrote a team note. The note's revision records the client, and the audit log shows the consent and the connection.
- Signing out of the web UI did not end that connection: the next call succeeded. A connection made without `offline_access` ends when its five-minute token does. The plan had said sign-out ends it.
- The authorization-server document advertises an introspection endpoint that answers `404`, since the route is disabled.
- Anthropic's outbound address page now lists `153.61.208.0/20` beside `160.79.104.0/21`.

Not recorded in the audit log yet:

- A connection the provider ends because a refresh token was used again. Reuse is the event that can mean a stolen token. Run in the branch review, on PGlite: the connection ended and no row was written.
- A connection ended at start-up because its client left `AUTH_OAUTH_CLIENTS` or its host left `AUTH_OAUTH_CLIENT_HOSTS`. Read in `apps/server/src/connector/clients.ts`.

Run on 2026-11-30 by an agent driving Claude Code 2.1.332 in a container beside the scratch stack, with the image rebuilt on `95bbf3e`. The owner signed Claude Code in to Anthropic inside the container. The consent page and the web UI were driven by a headless browser that skips the certificate check, since the stack's certificate comes from Caddy's own authority:

- Step 2 passed. Claude Code added the server, reported "Needs authentication", and after `claude mcp login --no-browser` was shown the consent page as "Claude Code", identifying itself as claude.ai. The first member approved and it reported "Connected". In one session it called `whoami`, listed the organization note, read Team A's note, got "Not found." for Team B's note and for the personal note by id, and created a team note. Its `client_id` was `https://claude.ai/oauth/claude-code-client-metadata`. It sent `User-Agent: claude-code/2.1.332 (sdk-cli)`. Of five requests to `/mcp` captured between the proxy and the app, four carried `Mcp-Protocol-Version: 2026-07-28` and one carried `2025-11-25`.
- Step 3 passed. The new note's history reads "Revision 1, by you via claude.ai". The audit page shows "Approved an app" and "Connected an app" for that client id. Connected apps lists Claude Code with its four permissions.
- Step 4 passed, with one difference from the plan. The administrator removed the member, and the audit log recorded `connector.disconnected` (by removal) and `member.removed`. Claude Code's next refresh answered `400` and its next `/mcp` request `403`, then `401`. The same session, resumed, reported the server as needing authentication and offered no tools. So the person was not shown the access-ended message: Claude Code dropped the server instead of surfacing the refusal. A new sign-in as the removed member stopped on the sign-in page with "Your access to this organization has been removed. Ask an administrator." Not run: a tool call from an interactive session that is open at the moment of removal.
- Step 5 passed. `claude plugin validate` passed with warnings (no author, no marketplace description). The plugin installed from its folder with `claude plugin marketplace add` and `claude plugin install aios@aios-marketplace`, and the session offered six skills as `aios:<name>`. `/aios:audit` ran and declined to score: the working folder was empty, and in a non-interactive session it was denied reading its own reference files under the plugin folder. The skills are written for a folder of files on the person's machine, as "Left out, on purpose" in the plan says.

Not run yet:

- Claude Code outside a container, on a Mac, and sign-in from the `/mcp` menu in an interactive session.
- Step 6, in part. Codex 0.172.0 in a container signed in on 2026-11-30 with `chatgpt.com` added to `AUTH_OAUTH_CLIENT_HOSTS`: its client id was `https://chatgpt.com/oauth/codex/client.json`, the consent page named it "Codex", and it reported a successful login. It called no tool, since a Codex session needs an OpenAI sign-in. VS Code and Cursor were not run. Their set-up in `CONNECTOR.md` is from the vendors' pages only, and both appear to need a pre-registered client.
- Any hosted client, a public certificate, and a second replica.

From phase 3's acceptance run (2026-12-01):

Run on the signed and notarized 0.1.2. The suites ran on the build Mac at `11d2122`, which differs from the 0.1.2 tag by documents only. The app steps were done by the owner in a clean macOS 27.2.1 virtual machine on Apple Silicon, with the DMG downloaded from the public release in the guest's browser, and each result read from a file the guest wrote, from his screenshots or from what he reported seeing.

- The suites, one at a time: lint and typecheck clean; core 452 passed and 1 skipped; server 1093 passed and 15 skipped; web 89; desktop 221; the web browser tests 102 passed and 4 skipped on PGlite and the same on PostgreSQL; the desktop browser tests 68. The skips: 12 mail tests and 4 Keycloak browser tests, whose services were not started here and which CI runs; 2 timing measurements that are off by default; and 2 that run on one engine only (a purge behind a held lock, and a check of the dump on the other engine).
- The first server run failed: the PostgreSQL half of one file stopped with "remaining connection slots are reserved". It passed twice when run again. A sampled peak on a passing run was 69 connections of the container's 100, so the suite runs near that limit. Which files hold the connections is not found.
- The lock-wait tests stay PostgreSQL only, because they need two connections and PGlite has one. So "the same test suite passes against PostgreSQL and PGlite" holds except for those and for one dump check that runs on one engine.
- Install and first run passed: macOS asked its ordinary question about a downloaded app, with nothing to override; "On this computer only", a passphrase, the recovery codes and the backup key on one page; an organization note and a personal note; no sign-in page; and no listening TCP socket for the app or the account.
- Relaunch passed: the personal space asked for the passphrase again and both notes opened. A second copy brought the first window forward and exited.
- Backup, wipe and restore passed: both notes came back under their own ids and the earlier passphrase unlocked them. Two things were found. With the data and the keys both gone, 0.1.2 began a new first run and offered the restore only in Settings…. And a backup key typed with a zero for the letter O was answered with the wrong-key sentence. The build after 0.1.2 shows a start page with "Start new" and "Restore from a backup" in the first case, and its own sentence for text that is not a key in the second. Both are in 0.1.3.
- The local connector passed with a real client: Claude Code 2.1.334 listed the organization note, got "Not found." for the personal note by id, and was refused with 401 after the app restarted. Exactly one socket listened, on `127.0.0.1`. The app's log records nothing about a connector call.
- A second account on the same computer could not connect to the socket or list its folder or the app's folder. It ran through `sudo -u`, not from its own login.
- Windows: the `desktop.yml` run for the 0.1.2 commit passed its test and package jobs on `windows-latest` (220 unit tests, 68 browser tests, an unsigned installer whose window loaded with no TCP listener). No person has installed the app on Windows.

- Connect mode passed, with the app in the virtual machine and a compose stack on the build Mac at an `https` address under an `.internal` name, for which Caddy issues its own certificate. The root certificate was trusted in the guest only. The sign-in went through Safari to the approval page and back to the app over the real `aios:` link. The app opened no TCP port. The personal space was locked after a relaunch and after a second sign-in. A second sign-in with the browser still signed in showed the approval page again.
- Removing the member ended the app's session at the next click in it, 17 seconds later. The person is given no reason they can read: a message showed too briefly to be read, and the sign-in page that comes back says nothing about the removal.
- Moving to a server: a personal note exported from standalone was imported by the member into their personal space, where the database holds it with no path or title in the clear. The organization note was refused to the member, who may not write organization notes, and was imported by an administrator.

Not run: single sign-on from the app with a real identity provider, by the owner's decision, since it needs Keycloak behind its own `https` name that the server's container trusts; a server test runs the path against a stand-in. Also not run: any install on Windows by a person, a public certificate, and power loss.

Since that run, the desktop app 0.1.3 (published 2026-12-01) carries what four of the lines above found: the start page with "Start new" and "Restore from a backup", the sentence for text that is not a backup key, a line in the app's log for each connector request, and a notice on the sign-in page when the server ends a session the app held. The notice reads "Your session on this server ended. It may have expired, or an administrator may have ended it. Sign in again." (read here: `SESSION_ENDED` in `apps/desktop/src/connect/client.ts`), so a removed member is told the session ended, not that they were removed. How 0.1.3 was released and seen to update is in `deploy/DESKTOP.md`.

From the Kubernetes plan's build (2026-12-02):

What ran is job `install` of workflow `kubernetes`, on kind with Kubernetes v1.37.0, behind Traefik, with `postgres:18`. In run 46951607268, on the branch head `9afc5b4`, its log holds the eighteen `ok:` lines that `deploy/KUBERNETES.md` section 11 names, then `every check passed` (read in that run's log). Run 46919133586, on `5573396`, held the same.

Settled by run 46951607268, and no longer open:

- The CloudNativePG example with the `Cluster` in `aios-db`, apart from the pepper in `aios`. Job `cloudnative-pg` printed `ok: aios-db holds no aios-pepper, and aios holds no Cluster and no password Secret`, then `every check passed`.
- The example's wider database check, the wait on the `Database` resource and the `changes` job, from commits `34a5445` and `694dc1a`. The job printed `ok: the example holds what roles.sh makes (try 1)`. `34a5445` also had a run of its own that passed, 46931864894. `694dc1a` has none.
- The images and the Traefik chart named by digest. `install` and `cloudnative-pg` passed with them, and so did `dry-run` of `Server release` run 46951606731.
- `CI` after its failure on `5573396`. Run 46919133257 failed in `actions/setup-node` with "Could not get pnpm cache folder path", before any test ran, during the outage. It was not run again. `CI` passed on the six later commits that have a run, the head among them (run 46951606769: `check` and `browser`).

Each line below is open, with what would settle it.

Not run, as that section lists:

- Any pull from the public registry, a push to and a pull from an operator's own registry, and `imagePullSecrets`. Settled by the first release and one install from it.
- Any cluster but kind, any managed Kubernetes, any Kubernetes version but v1.37.0, and Helm 3. Settled by the install test on each.
- Any controller but Traefik, Traefik with other values than CI's, and any entry point but its plain-HTTP one. Settled by the forged-address and plain-HTTP checks behind each.
- A client from outside the cluster, through a node port, a load balancer or a Service with an `externalTrafficPolicy`. Every client in CI was a pod. Settled by the forged-address check from outside a cluster.
- A real TLS certificate, a TLS entry point, cert-manager and a redirect from HTTP. Settled by an install under a real name.
- The Gateway API. The guide's `HTTPRoute` is inferred from Kubernetes' page. Settled by applying it.
- A load balancer in front of the controller, and a controller on the host network. Settled by the network-policy check with `networkPolicy.from`.
- A network that does not enforce NetworkPolicy. Settled by an install with `networkPolicy.enabled=false` on one.
- Argo CD and Flux. `check.mjs` shows two renders are identical, and no tool has rendered the chart.
- Finishing setup on a cluster, by token or from `secrets.bootstrap`, and single sign-on and mail on a cluster. Settled by a person finishing one install.
- A backup and a restore on a cluster, Velero and an etcd snapshot. The guide's restore steps are inferred from the compose stack's. Settled by one restore on a cluster.
- `kubectl port-forward` against the network policy, and an ephemeral container. Settled by trying each on kind.
- A managed PostgreSQL and TLS to the database. CloudNativePG with more than one instance, with a backup target, restored, or with a password changed through its Secret. Settled by the install test against each.
- A real upgrade between two released versions. CI upgrades a release to itself with a changed annotation. Settled by the second release.

Found while building, and open:

- The server starts and reports ready on a wrong pepper. It checks only that the pepper is 32 bytes (read in `packages/core/src/config/config.ts`). A person who sets up a personal space under a wrong pepper gets a key the right one will not open (read in `packages/core/src/keys/user-keys.ts`, not run). A start-up check needs something stored that is derived from the pepper. That is a design question for the recovery plan.
- `node:24-slim` in `deploy/Containerfile` is now named by tag and digest (read there), and the cluster test built on it (run 46951607268). Nothing moves the digest yet: `renovate.json` does nothing until the Renovate app is enabled for the repository. Settled by the owner enabling it, and its first pull request.
- kubeconform fetches its schemas on every `render` run. `deploy/chart/check.mjs` passes no schema location and keeps no cache (read there), and kubeconform's default location is on GitHub (from its documentation, not re-read). Settled by a cache or a vendored copy, if `render` ever fails on a fetch.
- Four things need the first tag: whether a package pushed with `GITHUB_TOKEN` starts private, whether `gh attestation verify` works with no GitHub sign-in, what the registry answers a write-scoped token for a package that is absent, and the attestation check on an image already published. Settled by the first release run and the three registry checks after it.
- The compose stack has not been started since `deploy/Containerfile` and `deploy/compose.yaml` began naming images by tag and digest (2026-12-02). Checked here with Podman 6.2.1 on an arm64 Mac: `podman build -f deploy/Containerfile` succeeded on the pinned `node:24-slim`, the image ran Node 24.23.0 and stopped with the `ConfigError` for missing settings, and `podman pull` took the pinned `postgres:18` and `caddy:2.11.9` names at those digests. `podman compose up` with them: not run. Settled by `deploy/up.sh` on the Mac.
- The `linux/arm64` image was started under emulation (run 46905096729) and never ran on a cluster. Settled by the install test on an arm64 node.
- A pod held in migration is deleted in under a second, with a 30-second limit on the check (run 46888956114). The check has not been run with the `SIGTERM` handler removed, so it is not shown to fail without it. Settled by one pushed break. Task 1 measured 30.7 s before the handler existed (run 46810363212).
- On commit `5573396` the same install check failed once in another workflow. In `dry-run` of Server release run 46919133335, `helm install --wait` exited 0 in 15 s and the pod was Ready, and the check failed because the `migrate` init container had restarted once (read in that run's log). Job `install` of run 46919133586 passed on the same commit. The cause is not found. The failure step then printed only the last attempt's log, which was empty. Since `f5fc916` the three failure steps also print `kubectl logs --previous` (read in `.github/workflows/kubernetes.yml` and `server-release.yml`). The one PostgreSQL error in that run, `relation "auth.oauthResource" does not exist`, is not the cause: runs 46822474481 and 46823115154 hold the same line and passed the install check, which fails on any restart (read in those runs' logs). `@better-auth/oauth-provider` 1.7.29 asks for that table when the auth object is built and treats a missing table as expected (read in its `dist`, `logStartupSeedFailure`). The database's log of the failed run holds that line once, for two attempts, so the first attempt ended before it reached that probe (inferred from that log). It has not happened again. The logs of `Server release` runs 46951606731 and 46940802768 and of `kubernetes` runs 46951607268 and 46949940843 hold no `restarts (` line and no failed check, and the install check fails on any restart. The other four `Server release` runs since (46931864977, 46937128830, 46948299150, 46949940644) passed `dry-run`, and the other four `kubernetes` runs since (46931864894, 46937129145, 46940802716, 46948299300) passed `install` and `cloudnative-pg` (read with `gh run view`, logs not read). Settled by a run that repeats the restart: its failure step now shows the first attempt.
- `Server release` run 46940802768, on `a9290b6`, failed in `dry-run` after `every check passed`. The step that looks in the registry got `503 Service Unavailable` for the image and stopped with `refusing: the registry gave an answer that is neither present nor manifest unknown`, as it is written to (read in that run's log). The next three runs of the workflow passed, and at the head both lookups answered `absent` (run 46951606731). Nothing is open here but the cause of the 503, which is GitHub's.

From the identity plan's build (2026-12-02):

What ran: the server tests on PGlite and PostgreSQL, and the browser tests in Chromium against Keycloak 26.8.2 and a virtual authenticator, in workflow `CI` on pull request 31. Runs 47003546534 (commit `3a7b0f0`), 47014324577 (commit `b194609`), 47030284250 (commit `680251e`) and 47036844208 (commit `af152d6`, the merged head) each passed `check` and `browser` (read with `gh pr checks` and `gh run view`). `deploy/IDENTITY.md` names the test behind each statement, and its last section has the steps to run each line below by hand.

Not run:

- Entra ID, for SAML or SCIM. Open with it: whether Entra sends `objectId` as the NameID when the request names no format (inferred from Microsoft Learn), whether "Test Connection" passes with a token that cannot write groups and why a directory would need `scim.groups.read`, what the provisioning log shows and whether Entra retries when the only owner's deactivation or a reused address is refused, and how long a newly assigned person waits. This is the owner's to run or to ask for.
- Okta, Google Workspace and Authentik. Okta's deactivation body in `deprovision.test.ts` is from memory.
- A first SCIM sync of hundreds of people on PostgreSQL. The tests send 150 creates.
- PostgreSQL for the provider-row lock that makes a sign-in and a provider's removal wait for each other. It was read in `@better-auth/sso` 1.7.29 and measured on PGlite with a one-off script that is not in the repository.
- Passkeys in Safari and Firefox, with a platform authenticator, behind the proxy.
- The desktop app's own window with passkeys on. The rule that hides the passkey controls is unit-tested, and the pages are tested in Chromium with a stand-in.
- SAML or a passkey from the desktop app's connect mode, end to end. The browser side is tested up to the approval page.
- Whether `samlify` refuses an answer signed with a certificate past its date. Our own check reads only that the text is a certificate.
- That a host change orphans passkeys. It is the WebAuthn rule.
- Signed requests, encrypted assertions, single logout and a sign-in started at the provider are not built.

Found while building, and open:

- The single sign-on plugin does not refuse SHA-1 in an answer sent by POST, though it is configured to. Its check reads only a redirect binding's `SigAlg` (read in `@better-auth/sso` 1.7.29, `dist/index.mjs`; shown by a test that failed before our fix). A hook of ours refuses it first (`apps/server/src/auth/saml-algorithms.ts`). No report has been made to Better Auth. The hook is to be deleted when the plugin refuses SHA-1 itself.
- Better Auth's own endpoints that need only a session accept a cached session cookie for up to 60 seconds after the person's sessions end. The app's routes, an app's consent and the desktop approval read the session from the database when it may have ended. Read in `apps/server/src/auth/auth.ts` (`cookieCache`, 60 seconds), not run. It held before this plan for a removed member.
- The session stamp, `member.sessionsEndedAt`, is compared with "no newer than". No test covers a session made in the same millisecond as the stamp.
- Three browser tests each failed once in a local run and passed on the next: `an editor creates, edits and finds an org note` (`notes.spec.ts`, PostgreSQL), `a note opened from the list after a restart asks for the passphrase, then shows the note` (`personal.spec.ts`, PGlite), and `a note the connector writes shows the app in its revisions` (`connector.spec.ts`, PGlite). The cause is not found. None failed in the three CI runs.
- A directory that changes the id on a person's kept, inactive record and then reactivates it brings back the old account: the plugin reactivates a known record without asking our rules (read in `@better-auth/scim` 1.7.29, `dist/index.mjs`, and `apps/server/src/auth/scim.ts`; from the final security review, I4). A rehired person, or a new person given an old address that way, lands in the old account. Whether Entra or Okta do this for a reused address was not run.
- `samlify` prints `missing endpoint of SingleLogoutService` to standard error on each SAML sign-in. Silencing it means naming a logout service, and single logout is off.
- The web bundle is 520 kB, over the 500 kB at which Vite warns (measured in a local build on 2026-12-02).
- Keycloak's display name is the first name only, because Keycloak 26.8.2 has no SAML mapper for the full name (read in its source, and seen in the answer it sent).
- A failed audit write after a deactivation or a provider's removal leaves no audit row, and a retry does not write one. The server's log line is the only record (read, not run).

From the recovery plan's build (2026-12-03):

What ran, on one Apple Silicon Mac against the test PostgreSQL container, at the working tree of 2026-12-03 after the final fixes and before the final commits, by the build's own reports: the whole core and server suites on PGlite and PostgreSQL, with `packages/core/src/keys/escrow.test.ts` and `apps/server/src/http/routes/escrow.test.ts` in them, the crypto and page functions in Node, the whole ceremony in Chromium on both engines with three custodians and a threshold of 2 (`apps/web/e2e/escrow.spec.ts`, 17 tests), the whole browser suite on PGlite, the crypto steps alone in the desktop window during Task 1, and `deploy/chart/check.mjs`. At commit `aeacccf`, the pull request's first push, workflow `CI` 47113674612 (the core, server and unit suites, and the whole browser suite on both engines with the Keycloak specs), `Desktop` 47113674541 (the desktop end-to-end specs on macOS and Windows) and `kubernetes` 47113674416 passed. The fixes from the pull request's review came after that commit. The guide `deploy/RECOVERY.md` marks each statement with how it is known.

Not run:

- Any browser but Chromium. Firefox and Safari are taken to have X25519 in WebCrypto from the plan's call 2. Settled by one key, one join and one recovery in each.
- The ceremony in the desktop app's own window. Only the crypto spike ran there. Settled by one recovery in connect mode with a quit in the middle.
- A custodian on a phone.
- More than three custodians, and a threshold above 2.
- A space with thousands of revisions through a rotation. A recovery ends in one, and turning escrow off may send many people through one. Not measured.
- The Keycloak-backed browser tests locally with this work in place. CI runs them.
- Mail delivery beyond the test kit.
- An upgrade of a real deployment. A test migrates a database that holds notes and keys from `0008` (`the migration runs on a database that already holds notes and keys`). Migration `0009_escrow` was edited in place during the build, and no deployed database ran an intermediate version.
- The compose stack and a cluster with the three settings. `compose.yaml` was read and the chart rendered.
- The Automation folder, which is not built. Its recovery follows this setting when it is.

Found while building, and open:

- Between a completed recovery and the new key, the shares the custodians saw rebuild the key in use. The mark that a completed recovery sets and a rotation clears is built (`app.user_keys.dek_changed_at`), and the next unlock through the page replaces the key (`a recovery whose tab closed before the rotation demands it at the next unlock`, run locally). The page enforces it, not the server: a client that unlocks without the page, an attacker's own client after a recovery, and an unlock with a recovery code do not replace the key. Releases under requests that closed as cancelled ask only for new shares of the same key.
- A share sealed to a lost key that the settings still name counts as usable, so a person left with exactly a threshold of shares, one of them to the lost key, can open a request that nobody can complete (read in `0009_escrow.ts`, `escrow_open_request`; not run).
- Someone who can run statements as the database's application role can delete every share and every custodian with a key in use with one call of the start-up sweep (read in `0009_escrow.ts`, `escrow_sweep`; not run). That role can already destroy notes.
- No audit covers `shamir-secret-sharing` 0.0.4 as published. It was built from commit `ab8673658aeece52b6961d4aade2b0a62f7e1299`. Cure53 covered `3383ad927211615f3d70b5ceb5489f8a149be191` and Zellic `cd8422d`. 0.0.4 does not force a non-zero top coefficient, which reverts the change made for Cure53's PVY-01-002, and the reason upstream gave was not checked (research record, "Recovery plan, Task 1"). Settled by a qualified reading of the published arithmetic.
- The desktop window's IndexedDB does not survive a quit, because its session is in memory (run, `apps/desktop/e2e/escrow-crypto.spec.ts`). A recovery request's key therefore also derives from a request code the person keeps.
- Someone who can run statements as the database's application role can enrol a custodian key and mark it as in use, by calling the start-up sweep. They read no share, and the server offers a browser only keys whose fingerprint the settings name (`the application role cannot pin anyone by calling the sweep`).
- `aios_owner` holds a column grant on `auth."user"`: `id`, `role`, `banned` and `"createdAt"`, with no grant option. A definer function does not read a table its owner holds no privilege on.
- Nobody can check that a stored share is good before a recovery needs it. The server cannot open one.
- The unlock page shows no form until `GET /api/personal/escrow` answers, under `codes` too (read, not run with a failing route).
- An owner or administrator reads in the audit log who joined, who refused, who asked and which custodian released, and the request each row is about. The Members page and the escrow tables show counts only. The page says so beside Join and Refuse (the owner's decision of 2026-12-03, which reworded the recovery plan's call 27).
- The server starts on a wrong pepper, as above. With escrow, every release then fails to unwrap.
- Four tests each failed once in a local run under load and passed when run again, none investigated: the three listed above from the identity build, which did not fail in that build's CI runs, and `apps/server/src/connector/local.test.ts`, which failed at file level once on PostgreSQL with no failing test. None of the four failed in CI run 47113674612.
- One of the four has a cause, found on 2026-12-03 after it timed out on PostgreSQL in the first attempt of CI run 47127065752. The personal restart test waits for the server to stop, and the server's stop waited for every open connection. Node does not count a connection that has sent no request as idle, and a browser keeps such spare connections, so the stop waited until the browser let go. With one such connection held open, the restart did not finish in two minutes on the build before the fix (run locally). The server now ends at once every connection that has sent no request when it stops, and requests under way keep up to 125 seconds (`apps/server/src/http/close.ts`; checked by `apps/server/src/http/close.test.ts` and by `apps/web/e2e/restart.spec.ts`: `a restart is not held by a connection that sent no request`). The other three have no known cause.
- That fix left a second fault, found on 2026-12-03 by stopping a scratch compose stack during an export read at 1 MiB a second. Node's own close ends a connection whose answer is written but not yet read, so the app exited at once with most of the download unsent, and the download hung. On a stop the app now only stops listening. A connection that has sent no request is ended at once. One that has been answered has our side ended, and closes when the client closes its own or at Node's keep-alive timeout. A request that arrives on it after that is not run (`apps/server/src/http/close.ts`). Checked by `close.test.ts`, each of these by taking the behaviour out in `apps/server`: `an answer the client is still reading arrives whole`, `the close waits for a client that has not yet read an answer sent before it` and `a request sent as the stop begins never reaches the handler`. Run on the scratch stack: the whole file in 10 stops of the app's container out of 10, where the build with only the first change lost its end in at least 7 of 12. Still open: a stop of the whole compose stack loses the last 0.1 to 3 MiB of such a download at the proxy, with either compose provider, and the client sees a failed download (`deploy/README.md`, under "Stop the stack and keep the data"). Not run: the same through the stop of a pod, and a browser as the slow reader.
- The two final reviews of the whole branch are done, and one fix wave answered them. The plan's "Revision after building" lists what changed.

From the vault plan's build (2026-12-03):

What ran, on one Apple Silicon Mac against the test PostgreSQL container, at the working tree of 2026-12-03 before the branch was pushed: the whole core, server, web and desktop suites, the web browser suite, and the desktop end-to-end suite in the unpackaged app, with `apps/desktop/e2e/vault.spec.ts` and `backup.spec.ts` in it, and `deploy/chart/check.mjs`. PR 37 merged as `be85849`. At its head, `d5f1764`, the same suites but the chart check ran in CI: jobs `check` and `browser` in run 47266938653, and the desktop unit and end-to-end suites on `macos-latest` and `windows-latest` in run 47266938680, where the debugging-switch test skips without a packaged build. The guide `deploy/VAULT.md` marks each statement with how it is known.

Not run:

- A person at a Windows computer. The whole desktop end-to-end suite, vault tests included (the window, the isolation spike, locking, recovery, the proof), passed on `windows-latest` in CI run 47266938680, in the unpackaged app, unsigned. Settled by one person's install.
- A person on a second real computer. The two-computer tests run two data folders on one Mac. Settled by one recovery on a second Mac against a real server.
- A pod. Settled by the vault routes on the kind cluster.
- The vault window inside a packaged build. Settled by one vault made in a `package:dir` build.
- A screen locked by hand, and which of `lock-screen`, `suspend` and `user-did-resign-active` macOS sends for it. The tests emit each. Settled by locking the screen once with the vault open and reading which listener ran.
- Which of the vault session's proxy and the window's WebRTC policy alone stops STUN requests. With both taken out they got out. Settled by two runs of the spike, one line out each.
- A screen reader in the vault window. Axe found no violation.

Found while building, and open:

- The audit page shows no data for a `vault.*` row, so a vault's delete shows no count there, though the row stores it (read in `apps/web/src/pages/Audit.tsx`).
- A lock clears the key's buffer and the window, not the copies the runtime made of the passphrase and the opened notes, which stay in the main process's memory until it reuses that memory or quits. Running the unlocked vault in its own process is the only way a lock clears them (the vault plan's "For a later decision").
- No vault key rotation and no import. A vault recovery key that leaks stays good, and the remedy is to export, delete the vault, make a new one and enter the notes by hand.
- A server or anyone with the person's session can delete vault notes, the vault, or add revisions that open under no key, and a server can roll a note back or show two computers different versions unnoticed. Closing this needs the app to sign vault requests with a device key.
- A server that kept the check value of a deleted vault can put it back, and a computer then accepts that older vault's key.

From phase 5's session-core build (2026-12-04):

What ran, on one Apple Silicon Mac, by the build's own reports: the assistant's test files with the model faked, on PGlite and PostgreSQL, each when its task was built (`tools.test.ts`, `turn.test.ts`, `pool.test.ts` and `openshell.test.ts` in `apps/server/src/assistant/`, and `apps/server/src/http/routes/assistant.test.ts`), and the six real-sandbox tests named under "Phases". OpenShell's own tool linted and imported `deploy/assistant/profile.yaml` on that gateway. `../research/phase-5/session-core.md` holds the runs.

Not run:

- A real model. No test calls one, because there is no credential to run one with. The fake reads only the fields it needs, so a Claude Code release can change what it sends while every test still passes. Settled by a scheduled test against a real model, once a credential exists.
- Job `assistant-sandbox` passed on its first run (CI run 47379884558, 2026-12-04, `ubuntu-latest`, Docker driver, 1 m 42 s). That run shows a Docker-driver sandbox reaching a server bound to `127.0.0.1` on the runner, a conversation resumed on that driver, and a sandbox started under the two pinned image variables. The job runs with TLS and sign-in off, so mutual TLS sign-in has run on the Mac only.
- `main.ts`'s wiring of the pool and the key-bus wrapper, and the shutdown call. `main.ts` has no test (read there). Settled by one start of the server against a gateway, one removal and one stop.
- A provider made from `deploy/assistant/profile.yaml` with a real key. The command that creates one is not recorded.
- Kubernetes, and OpenShell's VM driver in CI.
- The compose stack or the chart with the assistant on, and the event stream through a proxy.
- More than a handful of sandboxes at once, and memory under load.
- Long conversations: compaction, and what Claude Code writes in `/sandbox` over many turns.
- A gateway that misbehaves on purpose.
- A sandbox asking for a host outside the machine. The refused host was a second port on the same one.
- The lines under "Not checked" in `session-core.md`.

Found while building, and open:

- A run already in flight is not stopped when its person is removed from a team. It ends by itself within the turn deadline, and the person's next turn starts a fresh sandbox. A removal from the organization, a ban, a password reset and a directory deactivation stop the run at once (from review; read in `apps/server/src/assistant/pool.ts`, where the access is compared when a turn starts).
- A client that stays connected and stops reading can keep that member marked busy past the deadline. Only that member is held (from review, not run).
- With the assistant off, a signed-out request to an assistant route gets 401 and a signed-in person who is not a member 403, where a missing route gives 404. So the answer shows the route exists in this build (read in `apps/server/src/http/routes/assistant.ts`: the member check runs first).
- An answer cut off at the model's output limit is dropped, and the turn still ends as done (from review; read in `apps/server/src/assistant/turn.ts`, not run).
- After a lockout or an idle stop the person's slot is freed before their sandbox is gone, so a gateway can briefly hold more sandboxes than `ASSISTANT_MAX_SANDBOXES` (from review; read in `pool.ts`).
- The web audit page has no label for `assistant.turn`. It shows the type's own name (read in `apps/web/src/pages/Audit.tsx`).
- A tool call the SDK rejects for the shape of its arguments never reaches the server's handler, so the audit row does not count it as refused (from review, not run).
- A turn whose audit write fails leaves no row. The server's log line is the only record (read in `pool.ts`).
- Two people whose sandbox names collide would stop each other's sandboxes. The name keeps 56 bits of the hash, which puts the chance below one in a billion at 10,000 people (calculated, not run).
- A sandbox start has no overall deadline. OpenShell's `delete`, `create` and `attachProvider` calls have no timeout, so a gateway that accepts a call and never answers leaves that person busy until the server restarts. Left for plan 6 (from review; read in `apps/server/src/assistant/openshell.ts`). The provider status calls added on 2026-12-04 do carry one.
- A member removed while their request body is still arriving can get one last turn. It reads no note, because the row policies refuse it, and it costs up to the turn deadline of model time (from review, not run).
- A turn that fails with `SANDBOX` drops the person's sandbox and its conversations, so the next turn starts a fresh one. A sandbox gone from the gateway is replaced this way, and a passing fault ends the conversations too (checked here: `a sandbox that fails a turn is dropped, with its conversations, and the next turn starts a fresh one` in `apps/server/src/assistant/pool.test.ts`).

Found after the merge and fixed in pull request 40 (2026-12-04):

- A sandbox was handed to a turn before its provider was installed, so a first turn after a fast start ended with `MODEL`. Job `assistant-sandbox` failed this way twice on `main` at `7262a31` and never on the branch. The cause is inferred from the job's logs. A start now waits up to 60 seconds for the gateway to report the provider ready, fails at once on a provider that reports `REVOKED`, and logs the step a failed start stopped at (checked here: `apps/server/src/assistant/openshell.test.ts`; the real gateway in CI runs 47388521311 and 47392143716). `../research/phase-5/session-core.md` holds the runs.
- Changed on 2026-12-04 after reading OpenShell 0.1.11's source: a provider that reports `FAILED` is polled for the 60 seconds, as `WITHHELD` and `PENDING` are, because OpenShell says a live install failure can recover by itself. Only `REVOKED` fails a start at once (read in OpenShell's `provider_readiness.rs` and `config_update_operation.rs`; checked here: `apps/server/src/assistant/openshell.test.ts`; `../research/phase-5/leak-rules.md`). Not known: whether a `FAILED` provider ever does recover on a real gateway.

From phase 5's leak-rules build (2026-12-04):

What ran, on one Apple Silicon Mac, to the branch's code at `590d41f`: the whole core, server and web suites with the model faked, on PGlite and PostgreSQL, and `apps/server/src/assistant/leak.test.ts`, the phase's planted-instruction proof, in them. At `80c53ac` one test, `a turn after the key is gone stops the marked run instead of waiting behind it` in `apps/server/src/assistant/pool.test.ts`, failed in both whole server runs. Its cause was shown and fixed: a stopped run's `claude` process lived about 2 seconds, because the SDK's abort closes its input and waits, and in that time sent the conversation, the personal note included, to the model once more. `8740446` kills the process on a stop, a timeout or an abandon, and `590d41f` on an error ending too (call 31). After the fix the whole server suite passed in 2 of 3 runs at 1,958 passed and 16 skipped, and the third failed 6 tests in `auth/deprovision.test.ts` and `auth/scim.test.ts` on the 5-second default timeout under load (reported by the agent that made the fix). At `590d41f` one whole run had 1,958 passed, 6 failed and 16 skipped, each failure a 5-second timeout in `auth/deprovision.test.ts`, `auth/providers.test.ts`, `auth/scim.test.ts` or `connector/mount.test.ts` under a load average near 26, and each of those files passed alone (run here). `../research/phase-5/leak-rules.md`, "The build", holds the counts, the skips and every removal that was tried against a test.

What the proof shows, and what it does not. With personal notes turned on by the test kit, a fake model that obeys a planted team note reads a private note and tries to write it to the team. Nobody answers, and the private text is in no note another member can read, no audit row and no log line. Called with no approval, the write tool refuses. The approval the person would see is marked as following a personal read, lists the link that carries the text, and shows the hidden characters. When the person approves, the note is written: that is their own act. The proof does not show that only the model received the text, because its sandbox is a local process. It looks for the text in its literal form only. Its write goes to a team, not the organization.

Not run:

- Job `assistant-sandbox` on this branch, which is not pushed. The job's six tests use a read tool only, so no new tool has run in a real sandbox.
- A real model.
- An approval that waits for minutes in a real sandbox: whether the `claude` process or the gateway's exec gives up by itself. The longest wait in a test is 25 seconds.
- Whether a process inside the sandbox can send a tool call of its own. The ticket is built so that such a call writes nothing. Plan 4 did not add a shell and did not try it. The line moved to `../plans/later-not-yet-scheduled.skeleton.md`, "A shell for the assistant's skills".
- The answer route and the keep-alive line through a proxy, and any of this in a browser. No screen shows an approval yet.
- The lines under "Not covered by any test here" in `../plans/completed/2026-12-04-phase-5-leak-rules.md`.

Closed by this build, of the lines under "From phase 5's session-core build":

- A run in flight is now stopped at once when its person is removed from a team or their role changes (checked here: `removing a person from a team ends their run at once` and `changing a person's role ends their run at once` in `apps/server/src/assistant/pool.test.ts`).
- The web audit page labels `assistant.turn` and `assistant.approval` (read in `apps/web/src/pages/Audit.tsx`).

Found while building, and open:

- Server tests that time out at 5 seconds under heavy load in a whole run and pass alone, in the auth and connector files named above. The plan's "Done when" asks for the whole suite to pass, and it did in 2 of 3 whole runs after the fix (reported), not in the one run here.
- An approval's link list costs a worker thread per read, two per approval, with no limit on its memory (call 21, bounded 2026-12-06). The 1-second deadline includes about 30 ms of the worker's start, measured on one Mac and not on a deployed host.
- The owner has not read the sentences this plan proposed. They are listed in `leak-rules.md`, "Sentences for the owner", with one inconsistency between two of them.
- A person can approve a change that carries their own private text, and nothing limits how often a run may ask (by design: the owner's decision that every shared write asks, and the plan's "What this plan leaves out").
- A new personal note needs no approval, so a planted instruction can have a run save text there, where a later run reads it. The read tools' sentence that note text is not an instruction is the only guard (by design; not tested).
- The `always_ask` declaration has never been observed to do anything. No allow rule exists for it to override (reported by the task's implementer, who read the bundled CLI).
- `main.ts`'s access-change handler is a line the test kit copies. A missing handler fails the type check. A wrong one fails no test (read in `apps/server/src/main.ts` and `testing/kit.ts`).
- A locked second device ends that person's idle marked sandbox and its conversations (call 22; checked here: `a session with no key of its own gets a fresh sandbox, not the marked one` in `pool.test.ts`).
- A turn can now last its own limit plus each approval's wait, with the person's slot busy throughout (read in `apps/server/src/assistant/turn.ts`).
- An approval cut off by a lock, a stop by the person, a server stop or a dropped connection is audited as `refused`, the same word as the person saying no, so the row cannot tell them apart (read in `turn.ts`). An approval whose audit write fails leaves no row, and so does one cut off by a crash or by a server stop whose database closes first (read in `turn.ts` and `main.ts`, not run).
- A space or tab inside a line is shown as it is. Only spaces and tabs that end a line are marked, so a pattern of spaces and tabs between words can carry text the person does not see (run by the final review). Whether `showHidden` should mark it or the chat screen should draw whitespace is the owner's decision (`../plans/completed/phase-5-3-chat.skeleton.md`).
- A stopped turn in a real sandbox. Locally its process is killed at once (call 31). On OpenShell a stop cancels the exec stream and sends no kill, and whether the gateway then ends the remote process is not known (not run; job `assistant-sandbox` has no test of a stopped turn).
- The approval event's protection holds only if a screen shows its fields as sent. What plan 3's screen must handle is in `../plans/completed/phase-5-3-chat.skeleton.md`.
- The small findings the task reviews left are in `leak-rules.md`, "Small findings left for the final review".

From phase 5's chat build (2026-12-05):

What ran, on one Apple Silicon Mac at `c8e05ad`, one suite at a time, with the model faked and every sandbox a local process (run here, 2026-12-05). The core, server and web unit suites, each once with `TEST_PG_URL` set, which runs every database test on PGlite and on PostgreSQL: 690, 2,093 and 266 tests passed, with 3 and 16 skipped in the first two. The desktop's unit suite: 297 passed. The web's browser tests in Chromium, once on each engine: on PostgreSQL 200 passed and 17 were skipped, and on PGlite 197 passed, 17 were skipped and 3 failed. All 50 tests of the `assistant` project passed on both. The desktop's browser tests on the unpackaged app: 116 passed and 1 was skipped. The three failures are in `apps/web/e2e/admin.spec.ts` and are not in this plan's code: the Teams page lets a second team of one name through when Create is pressed before its list has loaded, and two accessibility tests then find the two teams (read in `apps/web/src/pages/Teams.tsx`; the file passed 21 of 21 when run alone straight after). `../research/phase-5/chat.md`, "The build", holds the table, the commands and how each engine was picked.

What the browser proof shows, and what it does not. A fake model that obeys a planted team note reads a personal note and asks to write its text into the team note. The page shows that text in an added line, with the sentence that the assistant has read personal notes. The person presses Don't allow, and another member reads the team note unchanged (`a planted instruction cannot move a personal note to a team note without the person seeing it`). The same change, allowed, is written as shown. Text hidden in tabs and runs of spaces is marked and counted, and a mark written out and swapped for the real character shows as a changed line. The proof does not show that a person reads what is shown. Its sandbox is a local process, so it does not show that only the model received the text. Its model is scripted, so it shows nothing about what a real model does with a planted note.

Not run:

- Any proxy. The answer stream was read through the desktop app's own handler and from Chromium straight to the server. `deploy/Caddyfile` and the chart's Ingress were read, with Caddy's, Traefik's, nginx's and ingress-nginx's documentation, and `deploy/README.md`, "A proxy and the answer stream", says what follows from them. Settled by one answer of 30 seconds or more read through the compose stack, and one through the chart's test cluster.
- A screen reader. Step 5 of the plan's Task 12 was not done: an agent built it. axe found no violation on the page, the approval and the notice in Chromium, which says nothing about how they sound. Settled by the owner reading the transcript while an answer arrives, an approval with marked whitespace and the notice with VoiceOver, and writing what he heard in `../research/phase-5/chat.md`, "Read aloud".
- Firefox and WebKit. The answer renderer ran in jsdom and Chromium only.
- A packaged desktop build, and whether its staged server keeps `dist/testing`. The desktop tests ran the unpackaged app on macOS. The Windows desktop tests run in CI only, and this branch is not pushed.
- Job `assistant-sandbox`, and so any of this plan's server code against OpenShell. Every sandbox in this build was a local process.
- A real model. So also: how often a real model's output holds inner runs of spaces, which sets how noisy the whitespace sentence is, and whether a real model writes links as `/notes/<id>` when its tools tell it to.
- `main.ts` itself with OpenShell. The browser-test entry point calls `run` in `main.ts` with a local runtime, so the pool's wiring and the shutdown now run in every browser test. The line that builds `openShellRuntime` does not.
- The migration `0011_assistant_notice` in an upgrade of the compose stack or the chart. It ran once against a PostgreSQL database that held a personal note (from the build's report of Task 2).
- Memory used by the log under real use, and the server with many readers. Six windows of one person each reading a running conversation may hold back the request that answers an approval, because a browser opens at most six connections to one HTTP/1.1 host (inferred, not run). Behind this stack's Caddy the browser may speak HTTP/2, where that limit does not apply (inferred from Caddy's documentation, not run).
- Whether a killed turn's transcript is cut short in the sandbox, and whether OpenShell's `kill` ends the remote process at once. Both are open from plan 2. With the log on the server the page no longer depends on the first. A resumed conversation does.
- Whether the audit sink can hang, which would leave a conversation marked as running.

Closed by this build, of the lines under the two builds above:

- "No screen shows an approval yet", and "the approval event's protection holds only if a screen shows its fields as sent". The screen exists and draws each field as a text node (checked here: `draws Markdown, HTML and an entity as the characters sent` in `apps/web/src/assistant/Approval.test.tsx`).
- "A space or tab inside a line is shown as it is." The owner decided that the screen draws whitespace, and it does (checked here: `a change that hides text in tabs and runs of spaces is marked and counted` in `apps/web/e2e/assistant.spec.ts`).
- "A client that stays connected and stops reading can keep that member marked busy past the deadline." A run no longer waits on its reader (read in `apps/server/src/assistant/pool.ts`; `a follower that leaves does not end the run` in `chats.test.ts`). Not run with a reader that stays connected and reads nothing.
- "The owner has not read the sentences" holds for plan 2's audit labels only. The chat's sentences are the ones `/jstack:unslop` gave on his word of 2026-12-04. He has not read the word "image: " (see below).

Carried from the plan's "What is not closed". None of these is closed:

- Lookalike letters. A Latin letter replaced by a Cyrillic twin passes `showHidden` unchanged, and so do fullwidth and mathematical letters, right-to-left letters and combining overlays. The research measured the first as a wider channel than whitespace. Closed only by marking any letter outside the script of the text around it, which is its own design round.
- Choices no screen can show: which synonym, which list marker, how many blank lines.
- One space or two after a sentence is marked as a gap and counted, and a person who expects double spaces will pass it.
- A note too long to compare is shown whole as added, and the marks a run added sit among the note's own.
- An unused link definition is not in an approval's `links`. Its address is in the body the person is shown.
- A saved answer is the person's own note. It is not recorded as written by the assistant, and the note page draws its links so they can be clicked.
- An answer can still look like an approval. What stops it is where the real one is drawn. No study measures how well that works in a chat.
- An address shown as text can be copied and pasted into a browser.
- The note page. Pull request 44 closed most of what the plan wrote here: a note can no longer draw a button or a password field or take the first Tab (read in `apps/web/src/markdown/render.ts` at this branch's head). A note can still say in plain words that the session expired.
- A run nobody watches goes on to its limits: 20 approvals of five minutes each hold a sandbox, and its place under the cap, for about 100 minutes.
- A person who does not read. The screen only shows.

Found while building, and open at commit `c8e05ad` and this record. The branch's final review (`5740276`) closed none of these by itself. The fix wave after it closed five, which are gone from this list: the HTTPS check on the events, list and end routes, `X-Accel-Buffering: no` on the answer stream, an operator's line of only spaces, a title cut inside a character, and Save pressed twice. Each line is from the build's task reviews or the final review and was not opened again for this record, unless a line says "read":

- Whether a session that expires, or one an administrator revokes, ends that session's readers. Sign-out does (checked here: `a signed-out reader's follower ends, and the turn goes on` in `chats.test.ts`). An administrator's or the person's revoke does: Better Auth 1.7.29's `deleteSession`, `deleteSessions` and `deleteUserSessions` all run the session delete hooks (from the final review, read in the library; no test here). Expiry does not. `requireMember` runs once per request, so a session that expires during an answer keeps its reader until the turn ends. For a conversation that read personal notes, the unlock key's idle time still ends it. Settled by checking the session again on the 15-second keep-alive, or by accepting it: a session lasts 7 days and a stream one turn.
- No test posts a turn that names another person's conversation. It is read as answering 410. Settled by that test.
- `DELETE /api/assistant/chats/<id>` does not check that the id is a UUID. An unknown id answers 404 either way.
- `pool.turn` and its input type have no caller but the pool's tests. Settled by removing them, or by a comment that says the tests are their reason.
- For a moment after a turn's last event, the person is free and that conversation still counts as running, so the list can show two running conversations until the audit row is written. Not tested.
- A conversation that was ended while its turn ran goes on receiving that turn's events until the turn ends. No reader can reach them.
- A turn already starting with the old access when a change of access lands runs on the kept sandbox, as a stop allowed before this plan.
- No test fails when only the clause "the record is the one the chat is on" is removed from the readable check. Two other checks cover the same cases (Task 4's removal runs).
- No test covers a change to a personal note whose base revision is stale, for the order of the mark and the approval (Task 3's review).
- A person whose personal space is locked in another tab after the page loaded keeps an enabled switch. The turn then asks for personal tools with no key, and the tools fail. Settled by reading the status again before each turn.
- A failed read of the personal status shows the sentence about unlocking. The save's failure sentences are in `role="status"`, not `alert`.
- The slug of a saved answer's path drops a combining mark and puts a hyphen in its place.
- The page asks `GET /api/assistant` twice at load, once for the navigation and once for the page.
- After a More time the server refused, a real extension that arrives later is not shown, so the page can show less time than the server gives.
- An answer drops a link's or an image's title text. A named HTML entity outside the six is shown as typed. A link definition's address is marked with the running-text set, so a joiner in it is not marked.
- Tests that cannot fail, or that do not tell the new code from the old: the `Not now records nothing` unit test, the More time sentence's assertion for each approval, the count of changes after a second prompt, and the browser test of a changed notice, which does not assert that the notice read again replaces the old one.
- The browser-test server stops on a `POST /script` whose body is not JSON, and a script set while a turn runs races that turn. A `script()` sent right after `/readyz` answers can race the control port. The browser tests parse the event stream with a parser of their own inside `assistant.spec.ts`. All in test code only.
- A turn that asked for personal notes and did not get them is not told. When the person was not told the current notice, or the request is not over HTTPS, the turn route answers 200 with the personal tools off, and the page, which read `told` and the personal status once at load, keeps the switch on. Reached only after a change of configuration and a restart, or a lock in another tab. Settled by returning `personal` in the turn's answer and clearing the switch (from the final review).
- A window left open on a conversation does not see a turn started in another window. Its follow loop ends at the turn's `done` and nothing starts it again. A window opened during an answer does see it. Settled by reading again when the window gets focus (from the final review).
- The personal-notes suite in `apps/server/src/http/routes/assistant.test.ts` depends on the order of its tests: alice's notice is recorded by one test and read by later ones (Task 5's review).
- An event stream id that is not a number gives `NaN` on the page. The server writes only numbers. `approvalWhitespace` has no wording for zero tabs and zero gaps; the approval never calls it so (Task 7's review).
- The one-minute sentence shows only for an approval that arrives with exactly 60 seconds left (Task 9's review).
- `Chat.tsx` is large: the follow loop could be a hook of its own. No test covers a 410 on a later read of a conversation, as opposed to the first (Task 10's review).
- The owner has not read the word "image: ", and has not decided the calls listed under the chat plan in "Calls made in this design".

From phase 5's skills build (2026-12-05):

What ran, on one Apple Silicon Mac at `16d5832` plus one test fix, one suite at a time, with the model faked and every sandbox a local process (run here, 2026-12-05). With `TEST_PG_URL` set, which runs every database test on PGlite and on PostgreSQL: core 748 passed, server 2,222 passed. The skills package 21, the web unit suite 287, the desktop unit suite 297. The web's browser tests: 211 passed and 17 skipped of 228, once on PGlite and three times on PostgreSQL. The desktop's browser tests: 117 passed. Two server tests failed in whole runs on PGlite until four waits in `skills.test.ts` were lengthened, which is in `../research/phase-5/skills.md`, "The build", with the full table. The twelve real-sandbox tests passed twice on the VM driver before that (from the same file, not run again for the record).

Not run:

- A real model. No test shows that one picks a skill from its description, or that the three texts lead it well. Settled by a person running each skill once against a real credential.
- Job `assistant-sandbox` passed at `16d5832`, and its log was not read. So what OpenShell's Docker driver writes in its log, and the time to place a skill there, are not recorded.
- Kubernetes, and the chart or the compose stack with skills on. Migration `0012_skills` in an upgrade of either. It ran in a test against a database at `0011` that held a note, on both engines.
- More than one server process. The pool is in one process, so a stop or a new version reaches only that process's sandboxes. The chart and the compose file were not read for this.
- How long the log watch runs for a sandbox that lives for hours, and what a gateway restart does to it. The reader ends without a throw and the record says lines were lost (checked here for the reader, with a fake client).
- Memory and time for 50 skills of 64 KB placed in one sandbox at every turn. One small skill took 19 to 130 ms on the VM driver.
- Whether a process inside the sandbox can change the placed folder during a turn. Nothing in the plan runs such a process.
- A decision made while a run's read of the skills is under way is tested with the read held open (checked here: `a decision ends an answer whose read of the skills has not settled, and nothing is placed`). The plan had this as not covered.
- The Skills page read aloud with a screen reader. axe is run.
- What Claude Code's five built-in plugins do.
- The removals each task asked for were done by the task's agent and not repeated for the record.

Carried from the plan's "What is not closed". None of these is closed unless it says so:

- An owner who approves a harmful skill. The screen only shows. Lookalike letters are not marked.
- A stolen owner session can approve. The approve, turn-down and stop routes read the session from the database. They do not ask for a new sign-in or a second factor.
- An approved skill can ask for anything the tools allow, such as a shared write that holds private text. The approval screen is the guard.
- A shared note can steer a skill that reads it. The shipped `onboard` reads no organization note. `onboard-organization` reads the two it is about to change. A skill approved later may read any note.
- The placed folder can be written by the sandbox's own user. It is written again at every turn. A change during a turn would hold until that turn ends.
- The server's gate is not asked about a `Skill` call. What limits which skill loads is what the server placed and the `skills` list. A Claude Code release that starts asking would fail Task 4's tests.
- The skill's folder path, which ends in a digest, reaches the model.
- The network record is the sandbox log, read late. A row at a turn's end usually misses that turn's last requests. A server that crashes loses what it had not written. A line refused at DNS has no port. A change in OpenShell's wording shows as `unparsed`.
- A host name in the record can carry text. In this plan no tool lets the model choose a host.
- What a stopped skill already did stays: a note it wrote, an answer a person saved.
- Closed on the VM driver: a process in the sandbox could not write a line the record takes, in three runs. Not read on the Docker driver.
- Narrowed: Claude Code's own skills. Every skill the `init` message lists that is not the turn's own was called and refused (checked here: `Claude Code's own skills do not load`).

Carried from the plan's "Not covered", beyond the lines above:

- What a person reads when an owner's decision ends their conversation. They see the stopped answer's sentence or the forgotten conversation's, with no word about the skill.
- A network record's destinations on the audit page. They are in the audit API's answer only.
- A version that an owner neither approves nor turns down waits, and counts against its author.
- `glob` 7. The owner dismissed the alert on 2026-12-05. Look again when a newer `electron-builder` drops it.

Found while building, and open:

- A stop or a new version can end a conversation that never loaded the skill: one whose run was cut short, whose call the server could not read, or whose question began with `/` (the plan's call 42). The owner has not decided it.
- A refused-only destination that is later allowed frees its place under the cap of 50. No test of its own.
- The browser test `a forgotten conversation says so and offers a new one` failed in two of three whole PostgreSQL runs during the build (from the lead's report) and in none of four whole runs for the record. Its cause is not known.
- The two `skills.test.ts` failures were fixed by longer waits. That the fix holds on a slower machine is not shown.
- Dependabot alerts 1, 2 and 20 show open until pull request 46 is merged. That each closes then is not checked.
- The owner has not decided calls 38 to 55 of the plan, and has not read "Version 0 of {name}" or a list of names joined with "and".

From phase 5's budgets build (2026-12-06):

What ran, on one Apple Silicon Mac at `57f6c56`, one suite at a time, with the model faked and every sandbox a local process (run here, 2026-12-06). With `TEST_PG_URL` set, which runs every database test on PGlite and on PostgreSQL: core 800 passed, server 2,396 passed on the fourth whole run. The skills package 21, the web unit suite 311 on its second run, the desktop unit suite 297. The web's browser tests: 218 passed and 17 skipped of 235, once on PGlite and once on PostgreSQL. The desktop's browser tests: 116 passed and 1 skipped. The chart's check passed. The first three whole server runs had 8, 1 and 4 failures, all on PostgreSQL and in different tests each time, on a machine that other work kept busy. The full table and each failure's cause are in `../research/phase-5/budgets.md`, "The whole suite". The eighteen real-sandbox tests passed three times on the VM driver during the build (from the same file, "Task 10 on the Mac", not run again for the record). The default reporter names only failures, so a test this section calls checked here is read as passed because no failure named it and it is not conditionally skipped.

Not run:

- Job `assistant-sandbox` on the Docker driver with the six new real-sandbox tests. It runs at the branch's last push.
- A real model and a real bill. No test shows a provider's `usage` frames, that the forwarded headers and the `BETAS` list are enough for a real provider, or that a month's rows equal the provider's invoice. `BETAS` is what `claude` 2.1.334 sent for each shipped model name against a fake. One answer against a real credential, with the log read after, settles the first two.
- Kubernetes. The chart's meter values are rendered and never run. How OpenShell's supervisor is told to trust the meter's certificate is not known. Plan 6's kind job is the first run.
- The compose stack with the assistant on.
- The `aios-meter` provider profile was not linted or imported with `openshell`.
- The Usage page read aloud with a screen reader, and with thousands of people. axe is run. The page lists every member on one page.
- The removals each task asked for were done by the task's agent and not repeated for the record.

Closed or narrowed by the build:

- A tool turn refused partway ran on both sandboxes. It ends with `LIMIT`, and `claude` sends nothing more (checked here on the local sandbox; from `../research/phase-5/budgets.md`, "Task 10 on the Mac", on a real one).
- `claude` 2.1.334 does not ask again after the meter's `403` (checked here: `claude does not ask again after the meter's 403` in `turn.test.ts`, in the whole server run).
- On OpenShell 0.1.11's VM driver, a request from the sandbox to `/v1/files` or to `//other.example/v1/messages` on the meter's address reached the meter, which answered `404`. OpenShell did not refuse either (from the same record).
- An administrator's own price for Claude Haiku 5.5 keeps the two tiers. The plan had it lose them. Since 2026-12-25 each long rate is the own rate times the shipped long rate over the shipped short one, five times today, so a discount or a markup reaches long prompts too (checked here: `an own price moves the long rates in the shipped proportion, kind by kind` in `prices.test.ts`, which failed on the larger-of rule it replaced). The Usage page does not say that long prompts cost more.
- An own price typed under a dated name, such as `claude-haiku-5-5-20261001`, now gets the long-prompt rates too, in the same proportion (checked here: `an own price for a model with a long tier keeps the shipped long tier` in `packages/core/src/budget/prices.test.ts`, which failed with the fix removed).
- `a stopped turn is still charged for the answer it cut` in `turn.test.ts` failed once in four whole runs. The stop can reach the meter before it reads `message_start`, and the meter then charges by size, as designed. The test now asserts one estimated row with a cost above 0 and no longer pins the amount. `meter.test.ts` pins both amounts. Its real-sandbox twin in `openshell.sandbox.ts` changed the same way and was typechecked, not run.
- With the chart's meter on and `networkPolicy.enabled=false`, nothing limits who reaches the meter's port. `deploy/KUBERNETES.md` now says so, and that the meter's key and a live turn's token are then the only guards (read in the chart's templates).

Carried from the plan's "What is not closed". None of these is closed:

- Note text passes through the server's meter in the clear. The server already holds every note and every unlocked key. The meter's listener is new code that parses bytes a sandbox chose.
- The meter does not read a request's body. A hostile process can ask the provider for a server tool, such as web search, in an ordinary request, and text can leave by the provider's network. The sandbox could reach the whole of the provider's API before this plan too.
- The meter is reachable by anything that can reach its port. Both keys are needed to get past its first two checks.
- A person can pass their limit by the answers in flight when they cross it, two at most. One answer can be as large as the model's output cap.
- A cut answer's charge is an estimate and leans high: three characters to a token, and never less than 300 tokens for each second the request ran. The 300 is a guess, not a measurement.
- Three estimated answers close a turn, so a turn on a connection that drops streams can end early.
- Priority Tier, and tokens the provider reports outside `usage`, are not priced. The Mythos models are charged at the price for any other model. Opus 4.1 and Opus 4 list above that price.
- Prices go stale. No provider publishes prices a program can read.
- The meter forwards a fixed list of request headers and `anthropic-beta` values, where Claude Code's gateway guide asks for open lists. A later `claude` that sends a new one loses that capability here until the list is changed.
- A wrong meter key is refused with nothing in the log.
- If the meter's upstream is down, `claude` retries for about three minutes or until the turn's time limit.

Carried from the plan's "Not covered", beyond the lines above:

- What the provider bills for hidden thinking, a large server-tool answer and a dropped non-streamed request.
- That OpenShell passes each chunk of a stream as it arrives. A prototype measured it once. The real-sandbox run shows that an answer with a 5-second pause completes.
- Side calls under `query()`. Each would be forwarded and recorded. How many a real turn makes is not measured.
- More than one server process. The live turns are in one process's memory.
- Whether Claude Code ever has more than two requests in flight in an ordinary turn. A third waits a second and is sent again.
- The meter under load, and at its 256 connections.
- That a refused sender always reads its refusal.
- A server restart during an answer. The request in flight is charged only if the meter settled it before the process ended.
- A limit lowered below what a person has spent refuses their next request and writes no `budget.reached` row.

Deferred by the tasks' reviews, and open. Each is from a "minor (deferred)" line of the build's ledger, or from the review of the whole branch on 2026-12-06. That review sorted every deferred line: it kept the lines below and dropped those that were fixed, cannot happen, or were only tidiness or wording. It read the code for each. It did not run it.

- **Could misprice, or weaken a guard.**
  - An upstream that fails before its headers is answered `502` and charges nothing. 256 connections without a key can fill the listener.
  - `setLimit` reads the old limit without a lock, so two administrators at the same moment can both record the same `before`. The limit itself is right.
- **What a person or an administrator reads.**
  - "{n} answers were cut off" counts estimated rows, and Answers counts runs, so the sentence can overstate by up to three for each turn.
  - "Model price set" also labels a removal in the audit log. The label is the owner's sentence, so the owner changes it.
  - An amount has no thousands separator: `$1234.56`.
  - The line under the box can be one answer behind. The page reads the assistant again at `done`, and the meter can write the last row after that read. A `LIMIT` ending is not affected, because the meter waits for the row before it refuses (from the review, read in `Chat.tsx` and `meter.ts`).
  - The day a limit starts again is the reader's own local day, so west of UTC it reads as the last day of the month before. A page left open across a month's end shows the old day until it reads again.
- **Reading a response.**
  - A stream whose `message_start` has no usage reads as started with 0 input tokens, so only a cut stream from a gateway that omits usage is undercharged. A frame with no `event:` line is ignored: such a gateway is charged by size, and its turn closes after three answers.
- **Tests.** The `403` test waits a fixed 5 seconds.

Found while building or recording, and open:

- The owner has not decided calls 28 to 45 of the plan, and has not read the sentence of call 36 or the words of call 38.
- The whole server suite passed once in four runs. Twelve of the 13 failures were 5-second timeouts on PostgreSQL in files plan 5 did not change, and each failing file passed alone. That they come from the machine's load is inferred, not shown.
- `a share from another split rebuilds a wrong key with no error` in `apps/web/src/crypto/escrow.test.ts`, a phase 4 test, failed once by chance: the two shares it joins carried the same coordinate (inferred from the library's error).

## Left to the builder

- Table and column names, API routes, and component structure.
- The Argon2id parameters, at or above OWASP's current minimum.
- The exact Better Auth permission statements behind "organization editor" and "skill approver". The second is now known: the statement `skills: ["publish", "approve"]` in `apps/server/src/auth/access.ts`, where `owner` holds both, `admin` and `editor` hold `publish`, and `member` holds neither. `decideSkill` in `packages/core/src/policy/policy.ts` decides by role name, and the test `the role statements and decideSkill agree` in `apps/server/src/auth/access.test.ts` keeps the two the same (checked here, 2026-12-05).
- The idle timeout for an unlocked personal space, within a range an administrator can configure.
- How the kit's existing Markdown is offered as a first import.

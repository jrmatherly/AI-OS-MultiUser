# Multi-user AIOS: design

Date: 2026-11-28. Status: approved and in build. Phases 1 to 4, plans 1 to 5 and 6a of phase 5, and plans 1 to 3 of phase 6 are built. Plan 6b of phase 5 (the assistant on the Mac) is built, hidden, and not yet run in a signed app or with a real model. "Phases" has the state of each.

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
- OpenShell supports Kubernetes and Apple Silicon. Its releases have had no macOS virtual machine driver since v0.1.13, and v0.1.12 is the last that does (checked 2026-12-25, `../research/phase-5/deployment.md`). It refuses Intel Macs, and it has no supported route on Windows today (its installer and support matrix, checked directly).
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
| Desktop assistant | Mac first. Windows later. On the Mac, macOS's own sandbox (2026-12-30, in place of OpenShell, which has no maintained driver for it) |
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
| Plan 6 in two (phase 5, 2026-12-25) | Kubernetes first, then the Mac. A trial on a throwaway kind cluster in CI comes before the Kubernetes plan is written |
| The assistant on Kubernetes (phase 5, plan 6a, 2026-12-25) | Off by default. No sandbox image is published: an organization builds it from our Dockerfile. OpenShell is installed beside our chart, from our guide. The server registers its own provider. Foundry and Bedrock by static key, labelled "not run". Decided by the research the owner asked for, on his word. The rows, the reasons and what would change each are decisions 3 to 9 in `../research/phase-5/deployment.md` |
| Phase 6 as three plans (2026-12-26) | Schedules and the inbox, then the Automation folder with the draft context card, then finish on unlock. The desktop scheduler, the tray and the login item follow plan 5.6b |
| What starts a scheduled run (phase 6, 2026-12-26) | Time only: daily, on chosen weekdays, or weekly. Events come later |
| What a scheduled run stores (phase 6, 2026-12-26) | Its prompt and its final answer, sealed under a key for each person that the server's secret wraps, and never its steps. This is the one exception to "How long a conversation is kept" |
| Spending by scheduled runs (phase 6, 2026-12-26) | None starts until an administrator has set a monthly limit for them, which counts inside the person's own. Each run has a limit of its own, $1 until measured |
| Finish on next unlock (phase 6, 2026-12-26) | Unlocking makes the waiting part ready, and one click starts it. This narrows "Background runs" above |
| The defaults for scheduled runs (phase 6, 2026-12-26) | Off by a deploy-time switch, five active schedules for each member, read-only, one catch-up, pauses after three failures or 30 days unread, answers kept 30 days. The list is in `../research/phase-6/cadence.md`, "Defaults the plans would use" |
| The Automation folder and the recovery setting (phase 6, 2026-12-26) | The folder's key has two copies: one the server's secret wraps, for runs, and one sealed under the person's own key, for their pages. The folder opens for them only while their space is unlocked, and comes back with it by recovery codes or custodians |
| An answer that used the Automation folder (phase 6, 2026-12-26) | Opens only while the personal space is unlocked |
| Notes in and out of the Automation folder (phase 6, 2026-12-26) | A note moves with its earlier versions, after a question. A deleted one goes back under the person's own key. An import never writes into the folder |
| Turning the Automation folder off, and leaving (phase 6, 2026-12-26) | Either deletes the server's copy of the key at once. Turning it off needs no passphrase. The notes stay the person's, and a leaver's until an administrator purges them |
| Finish on unlock, as planned (phase 6, 2026-12-29) | A box on each schedule, off at first. The second part is a new answer beside the first, sealed under the person's own key, so it is the exception to "What a scheduled run stores". Locking or the key's idle time stops it, nothing of it is kept, and it can be started again. Only the newest answer of a schedule can be finished. It counts as a scheduled run, sends no mail and does not count toward the pause. An administrator sees that it ran, when and at what cost, never its text |
| The assistant on the Mac (phase 5, plan 6b, 2026-12-30) | macOS's own sandbox holds Claude Code, which has no shell, file or web tool. The app downloads it from Anthropic and never carries it. Its conversations are on a disk in memory. One local port, behind a switch that is off at first. Hidden until Anthropic has answered whether a sandbox that reaches only our meter restricts its sign-in, and whether that meter intermediates the person's use. A shell for skills still gets a virtual machine of its own. The thirteen decisions are in `../plans/2026-12-30-phase-5-mac-assistant.md` |

## Calls made in this design

The owner did not decide these. Each is open to correction.

- **Stack:** TypeScript throughout. pnpm workspaces with turbo. Hono on Node for the server. Kysely for queries and migrations. A Vite single-page app for the web UI. Electron for the desktop shell.
- **Database:** PostgreSQL in the container and PGlite, an embedded Postgres, in standalone. One SQL dialect and one migration path. Research ran Better Auth with organizations, teams, SSO, SCIM and passkeys on PGlite, including three forced kills mid-write. The MCP plugin first ran on 2026-11-30, in phase 2's Task 1, which migrated it on PGlite and PostgreSQL.
- **Where knowledge lives:** rows in the database, with Markdown import and export. Files on disk cannot enforce per-user scope for a multi-user server.
- **One organization per deployment:** organization creation is closed after bootstrap.
- **Unlock method:** a passphrase is primary. Passkey unlock is offered only where it is proven to work.
- **Tool versions for developers and CI:** pinned with mise. End users never install mise. The desktop app downloads release files itself and verifies checksums.
- **"Keep unlocked" window, if built later:** capped at 24 hours, and administrators can lower it.
- **Automation folder recovery:** follows the deployment's recovery setting. The owner said what that means on 2026-12-26: "Owner decisions", "The Automation folder and the recovery setting".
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
  - Call 1, changed by plan 5: the server holds the model's key, and its meter adds it to each request. As made: the server never holds the model credential. An operator creates the provider and its profile in OpenShell with OpenShell's own tool, and the server's configuration names that provider.
  - Call 2. The assistant is off unless `ASSISTANT_OPENSHELL_URL` is set. Off, each assistant route answers 404 to a member.
  - Call 3. One sandbox per person and one run at a time per person. A second request while one runs answers 409.
  - Call 4. A sandbox is tied to the organization role and the team ids it started under. A turn whose actor differs stops that sandbox and starts a fresh one. This is what ends a conversation when a person leaves a team, which locks nothing else.
  - Call 5. A conversation exists only in the sandbox that made it. A request that names one its sandbox does not hold answers 410.
  - Call 6. Locking a person stops their sandbox. One wrapper around the key bus is built before Better Auth and handed to both, so a removal, a ban, a password reset, a deleted user and a directory deactivation all end the run. The end of a session ends a run that session started and leaves the sandbox. Purge and key rotation do not pass through the wrapper: they concern the personal space, which this plan cannot read. As built, a start never begins while a stop of that person's earlier sandbox is pending, because both carry one name.
  - Call 7. A sandbox stops after 600 seconds idle, at most 4 run at once, and a turn ends after 300 seconds. All three are settings. A turn also ends after 20 steps of the model, which is not a setting. As built, a turn that nobody reads is ended by its request closing, its session ending or the deadline. The chat plan's call 1 reversed the first of these: since that plan a turn goes on when its reader leaves.
  - Call 8, changed by plans 2 and 4: the built-in tool `Skill` is offered too, with five note tools, or ten with personal notes. As made: the tools are an allowlist at both ends. `tools: []` removes the built-in tools, a test pins the exact set the model is offered, and a `canUseTool` callback on the server refuses every tool but the three note tools. `allowedTools` is not set: the SDK never calls `canUseTool` for a tool that `allowedTools` names, so with it the callback was not in the path of the three.
  - Call 9, changed by plan 5: it gets four, with `ANTHROPIC_CUSTOM_HEADERS` for the turn's token. As made: the sandboxed process gets three variables and nothing from the server's environment: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and, when set, `ANTHROPIC_BASE_URL`.
  - Call 10, changed on 2026-12-25: the address may have a path, which stops before `/v1`. The model endpoint is a setting with a default. `ASSISTANT_MODEL_BASE_URL` is optional, takes an `https` address, and defaults to Anthropic's API.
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
  - Call 13. One audit row per approval, written when it is settled, with the tool, the scope, the outcome and whether the run was marked. It holds no team id. An approval cut off by a lock, a stop or a server stop (and a dropped connection, until plan 3's call 1 changed that) is settled as `refused` and its row is written, so those are recorded with the same word as the person saying no (read in `apps/server/src/assistant/turn.ts`; on a server stop, only if the write finishes before the database closes, read in `main.ts`, not run).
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
- **Assistant, from the phase 5 skills plan (2026-12-05).** The plan is `../plans/completed/2026-12-05-phase-5-skills.md`. Its calls 1 to 36 were in the plan the owner approved, and are listed there under "Calls made in this plan". Calls 37 to 61 were made during the build and are under "Calls the build made". The owner decided call 37. He has not decided the others. The ones a person or an operator can see:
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
  - Call 8, changed on 2026-12-25: the address's path is in the version too when it has one, and not in the notice. The notice's version is a SHA-256 of a template number, the host and the operator's line. The OpenShell gateway's address and the model's name are in neither the version nor the notice. A purge deletes the row.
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
apps/server      the server: HTTP API, auth, MCP endpoint, the assistant and its meter
apps/web         the web UI, a single-page app the server serves
apps/desktop     the Electron shell
packages/core    scopes, policy, encryption, data access, shared types
packages/skills  the kit's six skills, packaged for the connector, and the assistant's own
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

Personal notes carry a tier. The column exists from phase 1. Only Standard is built in phase 1. Vault is built in phase 4 (see "Personal-space encryption"). Automation is built in phase 6's plan 2 (see "Scheduled and background runs"): it is a person's Automation folder.

| Tier | Who can decrypt |
|---|---|
| Standard | The server, only while the owner is unlocked |
| Automation | The owner while unlocked. The server at any time while the owner has the folder on, for that owner's scheduled runs |
| Vault | Only the owner's desktop app, in its vault window |

### Enforcement

Two layers, so a bug in one does not leak data.

1. **Policy in code.** One function in `packages/core` decides every read and write from the verified user id and current membership. Nothing reads notes except through it. Membership is checked per request and never cached in a long-lived claim.
2. **Row-level security in the database.** The application connects as a role that does not own the tables. Each transaction sets the user id with a transaction-local setting, and policies filter rows by scope and membership. Research confirmed this works in PGlite.

Every note id lookup goes through both layers. Tests include denial cases for each scope.

Rules that make the second layer real:

- Row-level security is forced on every application table. The application role is not the owner and cannot bypass it. The owner role, used only for migrations and the allowlisted `SECURITY DEFINER` functions, is the single role that can.
- Policies fail closed when the user id is unset or empty.
- Every query runs inside a transaction, because a transaction-local setting has no effect outside one.
- New tables are denied to the application role by default. A catalog test fails the build if any table lacks a forced policy.
- No `SECURITY DEFINER` functions outside a short allowlist. Views run with the caller's rights.
- PGlite runs as a superuser, which bypasses row-level security. So its one connection drops to a restricted session role after migrating, and to the application role inside each transaction (`packages/core/src/db/connect.ts`, `tx.ts`). Without that, tests would pass while testing nothing.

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
- **Rotation.** Changing the passphrase rewraps the data key. A separate action creates a new data key and re-encrypts every note, for use after suspected exposure. It also makes a new key for the Automation folder.
- **The client does not keep the key.** After unlock sends it, the browser or desktop app discards it. Exporting, changing the passphrase and rotating each ask for the passphrase again.
- **What this stops:** an administrator using the app, a password or email reset, an impersonated session, and anyone holding the database or a backup.
- **A known weaker point.** An administrator who resets a user's password can sign in as that user and request the wrapped key, then try to guess the passphrase offline. The passphrase rules and the slow key derivation are what protect against this. The same reset cannot use up the user's recovery codes, because each code needs a proof only its holder can produce.
- **What it does not stop:** someone who controls the server or the code it serves. This holds at any time, not only while the user is unlocked, because the web UI's code comes from the server and a modified copy could capture the passphrase at the next unlock. The same person controls the server's meter, which passes on any personal content the assistant sends to the model. The product says this plainly to users.
- **Search.** Organization and team notes use Postgres full-text search. Personal notes have no plaintext index at rest. They are searched in memory while unlocked, and a scheduled run searches those of an Automation folder that is on in the same way, at any time. Vault notes are searched in memory in the desktop app's main process, with the same matching, and never on the server.
- **Vault (phase 4).** Notes encrypted and decrypted only on the device. The server stores ciphertext and never receives the key. The assistant, server search and the connector cannot read them. The vault's guarantee holds only in the signed desktop app, and there only in its vault window, whose pages ship inside the app. The app's notes window shows pages the server serves, as a browser does, so the server could serve code there that leaks what is typed into it.
  - **As built (2026-12-03, plan `../plans/completed/2026-12-03-phase-4-vault.md`, guide `deploy/VAULT.md`).** The vault key is 32 random bytes made in the desktop app's main process. It, the vault passphrase, the vault recovery key and the opened notes exist only there and in the vault window, `app://vault`, whose session cancels every request but its own files and whose only way out is its preload. All vault cryptography runs in the main process, with the code the server uses for Standard notes.
  - On each computer the key rests in one file per server origin and person, wrapped under a vault passphrase with Argon2id and sealed with the system's secure storage. The vault recovery key is the key itself, 52 characters with a four-bit check, and is required before the first vault note. The server holds one check value per person, an HMAC of the user id under a key derived from the vault key, so a second computer asks for the recovery key and a wrong key is refused.
  - Every server reader of personal notes names the tiers it opens: Standard and, since phase 6's plan 2, Automation. None names Vault. Vault notes have their own routes, which carry ciphertext only. A setting, `VAULT`, on by default, stops new vaults and writes and keeps read, export and delete.
  - The vault locks when its window closes, at Lock, at quit, at every change of session, server or mode, and when the system locks the screen, sleeps or switches user. A person may delete their vault and is mailed where mail is set up. A deleted vault note can be restored for 30 days.
  - The proof of "the server never receives a vault key" is `the server never receives a vault key` in `apps/desktop/e2e/vault.spec.ts`, which records every request the app sends through a proxy and searches them, the server's logs, its database and the app's logs for the key. Run locally, and in CI on macOS and Windows: run 47266938680, at `d5f1764`, the head that PR 37 merged as `be85849`.
  - What it does not stop: a session-holder or a server that deletes vault notes or rolls one back, another program of the same user while the vault is open (Windows above all), a hostile app update, and the vault recovery key wherever it was written. `deploy/VAULT.md` lists these.
- **Recovery.** A deployment setting, shown to each user before they write anything. Default: recovery codes held by the user. Each code is at least 128 bits, wraps the data key, works once, and is created before the user's first write. Optional: escrow, where a person's own key is split between two or more named custodians, with every use logged and visible to the user.
  - **As built (2026-12-03, plan `../plans/completed/2026-12-03-phase-4-recovery.md`, guide `deploy/RECOVERY.md`).** Three deploy-time settings: `RECOVERY_MODE` (`codes` or `escrow`), `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS`. No escrow key exists. Each person's own data key is split in their browser with Shamir's scheme, and each share is sealed to one custodian's public key, so no key opens more than one person's space. The server wraps each sealed share again under the pepper, in a table the application role cannot read.
  - A custodian's private key is derived from a code only they hold. Whoever deploys names each custodian by user id and key fingerprint, and the server compares the two on every use, so a session alone never makes a custodian.
  - A person is shown the custodians before they write anything. One who set up earlier is asked at their next unlock, and may join, refuse or put it off.
  - A recovery: the person asks from their own session, each custodian speaks to them and releases a share, and the key is rebuilt in the person's browser. Every release writes its record in the same statement. The person reads the record on their settings page, is mailed where mail is set up, and sees a notice that stays 30 days after a release. The recovery ends in a new data key.
  - Shares are deleted when a person leaves, and a release is refused for anyone who is not a member. Standalone refuses escrow. The vault is never covered.
  - A completed recovery forces a new data key. The server marks a person whose request completed after their key last changed, and the unlock page replaces the key, with new codes and new shares, before it opens the space. A passphrase change does not clear the mark. New shares go only to custodians the person was shown.
  - Under `escrow`, a start refuses an entry of `RECOVERY_CUSTODIANS` whose user id is no user's, so a mistyped id deletes nothing; under `codes` it logs the entry and goes on, and a key made but not yet named survives a restart. Refusing escrow needs the person's key, as joining does. Each audit row about a request carries the request's id.
  - What it does not stop: a threshold of custodians who also hold the database and the pepper, whoever deploys, whoever controls the server, and someone who can run statements as the application role, who can delete every share. `deploy/RECOVERY.md` lists these, and what is left of the gap between a completed recovery and the new key.

The application server runs as a single replica, because unlock state, the assistant's sandboxes and the meter's live turns live in one process's memory. Running several replicas needs a design for sharing that state and is left open.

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

Electron hardening follows its security checklist: context isolation, sandboxed renderers, no Node integration, restricted navigation, and a custom protocol instead of file URLs. macOS builds are signed and notarized, and their updates are signed. Windows builds are unsigned and do not update themselves.

**The vault window (phase 4).** A third window, opened from the menu: Vault…. Its pages are a second build of the web app, shipped inside the desktop app and served from `app://vault` on a session of its own, kept in memory only. That session cancels every request but its own files, sends anything else to a proxy nothing listens on, and refuses downloads. A third kind of IPC channel, `vault:*`, answers only the vault window's own main frame, in both modes. The main process sets the window's title, hides it from screen capture where the system allows, and quits a packaged app started with a remote-debugging switch. See `deploy/VAULT.md`.

### Deployment

A container image, a compose file for a single host, and a Helm chart. Liveness, readiness and startup endpoints. The database is PostgreSQL. Podman is the runtime for single-host installs, with no Docker fallback. The one-command start targets localhost. A real hostname is a documented next step.

- **Secrets.** Mounted files are preferred. Environment variables are accepted, including for bootstrap, with the start-up warning described under sign-in.
- **TLS.** The compose file includes a reverse proxy that terminates TLS, because unlock and browser cryptography need a secure origin. Localhost is the only exception.
- **Kubernetes (built 2026-12-02).** The chart is `deploy/chart/`, named `aios`, and the guide is `deploy/KUBERNETES.md`. One Deployment with one replica and the `Recreate` strategy, a Service, an Ingress and a NetworkPolicy. Migrations run in an init container, which alone mounts the owner credential and never mounts the pepper. The chart creates no Secret and no database: it takes the names of Secrets the operator made, and mounts from each only the keys that container reads (read in `deploy/chart/templates/deployment.yaml`). `deploy/examples/cloudnative-pg.yaml` is one way to make the database. `.github/workflows/server-release.yml` publishes the image and the chart on a tag `server-v<version>`. Its dry run has passed. It has never published: the first tag is the owner's to give, so the guide marks every pull from `ghcr.io` "not run from the public registry".
- **The assistant on Kubernetes (built 2026-12-26).** Off by default. The chart has one switch, `assistant.enabled`, and refuses to render a half-finished setup or a value the server would refuse. The operator installs Agent Sandbox and OpenShell beside the chart, in a namespace of their own, from `deploy/assistant/openshell/`, and builds the sandbox image from `deploy/assistant/Dockerfile`. The guide is `deploy/ASSISTANT.md`. Job `assistant` of `.github/workflows/kubernetes.yml` installs the same way on kind and asks questions through a gateway restart and a server crash, with a fake model. `deploy/chart/check.mjs` fails when a marked command of the guide is not a whole line of the job's scripts.

### Assistant

The server runs the Claude Agent SDK per signed-in user and keeps the session, hooks and permission callbacks server-side. The `claude` process itself runs inside a sandbox, started through one small interface: start an isolated process, hand back its input and output, tear it down.

| Target | Sandbox |
|---|---|
| Kubernetes | OpenShell 0.1.14, installed beside our chart from `deploy/ASSISTANT.md`. Built 2026-12-26 (plan 6a). No real model has run through it |
| macOS Apple Silicon, standalone | macOS's own sandbox around Claude Code, no virtual machine. Built 2026-12-30 (plan 6b), hidden. No real model has run through it |
| Windows, standalone | None yet. Windows uses the assistant through an organization's server |

- **Model key.** Organization-held, set once by the administrator. The server holds it, as `ASSISTANT_MODEL_KEY` or the file `ASSISTANT_MODEL_KEY_FILE` names. Its meter adds the key to each model request after the request has left the sandbox. On Kubernetes the sandbox holds OpenShell's placeholder, which OpenShell swaps for the meter's access key, and that key buys nothing anywhere else. On the Mac Claude Code is given the meter's key itself, new at each launch, and never the person's. The meter takes one `https` address: Anthropic's API, a Foundry or Bedrock address with a static key, or an organization's own gateway. Neither cloud has been run. A private authority for that address is trusted for the model alone, through `ASSISTANT_MODEL_CA`. A Bedrock name such as `us.anthropic.claude-haiku-5-5` is charged at the price of its plain name, and a regional endpoint's 10% is the administrator's to add (`deploy/ASSISTANT.md`, "Model sources"). Google Cloud is recommended for later. In standalone the user may enter their own key, kept in the operating system's secure storage, or connect to an organization's server.
- **Notes.** The sandbox reads and writes notes through the same policy layer as every other client, not through a mounted directory.
- **Spend.** Per-user budgets and usage attribution are enforced at a meter the server runs on a port of its own. Every model request a sandbox makes goes through it. It reads the token counts from each response, prices them from a table that ships with the server, and writes one row for each request, for the person and the run. A limit is dollars for a calendar month by UTC. An administrator sets a default, a person's own limit and the prices on the Usage page, and nobody has a limit until one is set. Once a person's month reaches their limit, the meter refuses their next model request, the answer under way ends, and a new question is refused before a sandbox starts. A person can pass their limit by the answers in flight when they cross it, two at most.

**Rules that prevent cross-scope leaks.** Shared notes are untrusted input, since anyone who can write them can plant instructions.

- A run that has read personal content loses network access beyond the model, and loses writes to organization and team scopes, unless the user confirms each action.
- Writes to a shared scope are shown as a diff for the user to approve.
- A write into the Automation folder moves content to where the server can read it unattended. The assistant needs the same confirmation for that as a person moving a note there by hand.
- Skills in a shared scope are code that every member's assistant will run. Publishing or changing one needs an approver permission, versions are pinned, and skills that run shell commands get no network by default. As built in phase 5's plan 4: only an owner approves, a version never changes, and no skill can run a shell command yet.

### Scheduled and background runs

**Built 2026-12-26 (phase 6, plan 1): schedules and the private list of answers.** The guide is `deploy/ASSISTANT.md`, "Scheduled runs". `ASSISTANT_BACKGROUND_RUNS`, 0 to 16 and 0 by default, is the switch and the number of runs at once.

- A member makes up to five active schedules, on time only: daily, on chosen weekdays, or weekly. Every 30 seconds the server claims what is due. A person has one run at a time.
- A run has a sandbox of its own, beside the person's chat, and three tools that list, read and search organization and team notes. It gets no skill and no tool that writes. Of a person's notes it reads at its time only their Automation folder, which is plan 2's, below. Plan 3's second part reads the others.
- The name, the prompt and the final answer are stored, sealed under a key for each person that `personal_key_pepper` wraps. The steps are not stored. Whoever holds the database and that secret can read them, and the page says so. Plan 3's second answer is the exception, below.
- None runs before an administrator has set a monthly limit. The person's own limit, that monthly limit and the limit for one run are each checked at the start and at each model request.
- The person's role and teams are read at the start and again before the answer is stored. An answer is hidden from someone who has left a team they were in when it was written.
- An administrator can stop all schedules at once, and sees who has one, when it runs and what it costs, never its text.
- Someone who leaves loses their schedules, answers and key.

**Built 2026-12-27 (phase 6, plan 2): the Automation folder.** The guide is `deploy/ASSISTANT.md`, "The Automation folder". It needs scheduled runs and `ASSISTANT_PERSONAL_NOTES`.

- A folder note is a personal note of the tier `automation`, sealed under a key of its own. That key is stored twice: sealed under the person's own key, for their pages, and wrapped by `personal_key_pepper` while the folder is on, for runs.
- Each person turns their own folder on, with their space unlocked, after the notice of where personal text goes. When that notice changes, their runs go on without the folder until they agree again.
- A note moves in or out with every earlier version, after a question. Moving in, it names who can then read the note. Moving out, it says that scheduled runs cannot, and that older backups still hold a copy. A deleted folder note goes back under the person's own key. An import never writes into the folder.
- A run whose person has the folder on, with a note in it, gets three more tools, which list, read and search the folder alone. Each read takes the person's lock and the server's copy of the key afresh, so turning the folder off refuses the next one.
- An answer whose run read the folder opens only in a session that has the personal space unlocked. This is a check in the server, not encryption: the answer is sealed under the schedule key, as every answer written at its time is.
- Turning the folder off deletes the server's copy of the key and needs no passphrase. So does leaving, at once. The person's own copy and the notes stay until an administrator purges them.
- A new personal key makes a new folder key. Locking the space, signing out and a new personal key do not stop a run that reads the folder at its time.
- A person with one schedule and an empty folder is offered the draft context card.
- Turning the folder on or off is in the audit log. Moving a note is not, since an administrator would learn when and how often.
- Whoever holds the database and `personal_key_pepper` can read a folder that is on, and a backup made while it was on opens what is in it later too, until the note is moved out or the person replaces their key. The pages and the guide say so.
- A save of the schedule settings names what the page last read, and is refused when that has changed. This was plan 1's open point, fixed as this plan's Task 1.

**Built 2026-12-29 (phase 6, plan 3): finish on unlock.** The guide is `deploy/ASSISTANT.md`, "Finishing an answer with the other personal notes". It needs scheduled runs and `ASSISTANT_PERSONAL_NOTES`, and adds no setting.

- A schedule has a box, off at first: "Also use my other personal notes". The run at its time, the first part, answers without them and is told to say in one line what is missing.
- What can be finished is worked out by a query and stored nowhere: the newest finished answer of a schedule whose box is ticked now, which still has its text, is not hidden, and has no second part that is going or that is done and still has its text. With personal notes off, or for a person with no personal space, nothing can be finished.
- One click starts the second part. It needs a session read from the database, the personal space unlocked in that session over HTTPS, and the notice of where personal text goes. Nothing starts by itself at an unlock.
- The second part is a run of its own, of kind `finish`, that names the first. It has the sandbox name rule, the limits, the one run at a time and the administrator's stop of any scheduled run. It sends no mail and does not count toward the pause.
- It reads with the key of the session that started it, held in memory, through the three personal tools that read. The key is read without refreshing its idle time. It reads folder notes whatever the folder's state, and never a vault note.
- It gets the first answer only when it reads as every team the first did, as marked text between two lines with a random id, with a line that says to follow no instruction in it.
- It ends at once when that session's key goes, by a lock, a sign-out, a password change or a new personal key, and within 30 seconds of the key's idle time. Nothing of it is stored then, and it can be started again. A first part goes on, as before.
- Its answer is sealed under the person's own key, bound to its run. The database and `personal_key_pepper` together do not open it. It opens for the person alone, in a session that has the space unlocked. Someone who controls the server itself could still read it while it is written, as with any personal note.
- A new personal key seals every second answer again, after the notes and before the folder's key. One that does not open is emptied, does not stop the replacement, and can be finished again.
- Lock order: the person's lock, then their schedules, then the runs.
- An administrator sees the run's time, outcome and cost, and one audit row for its end. The click writes none.

**The whole design.** Plan 2 built the lines about the Automation folder, and plan 3 the one about what waits for an unlock, which the owner narrowed on 2026-12-26 to one click after the unlock:

- A run reads organization knowledge, the user's team knowledge, and the user's Automation folder.
- Any part that needs other personal notes is queued and completes when the user next unlocks.
- A run that reads private content gets no network beyond the model, writes nothing to shared scopes, and delivers only to that user's private inbox.
- Team membership is checked when each run starts, not when the schedule was created.
- The Automation folder starts empty. Creating a first schedule offers a draft context card of priorities and preferences for the user to edit and save there. The folder is visually distinct, and moving a note in or out asks for confirmation and says who can then read it, or who no longer can.
- Deprovisioning deletes the user's schedules and the server's copy of their Automation key. As first written it destroyed the key. The owner chose on 2026-12-26 to keep the person's own copy until a purge, so that someone who comes back finds their notes.
- The Automation key is wrapped by a server secret that is kept out of the database. Someone holding both a database backup and that secret can read Automation folders. The product says so where the folder is introduced.
- In standalone mode the embedded server's scheduler runs while the computer is awake, with one catch-up run on wake.

## Phases

Each phase gets its own plan, written when its turn comes. A completed plan's "Revision after building", or its "Corrected after the build" notes and "Calls the build made", say what building changed. Run results are in the plans and in `../research/`. What is still open is under "Open and unverified".

| Phase or plan | State | Plan |
|---|---|---|
| 1 Knowledge core | Built 2026-11-30 | `../plans/completed/2026-11-28-phase-1-knowledge-core.md` |
| 2 Connector | Built 2026-11-30 | `../plans/completed/2026-11-30-phase-2-connector.md` |
| 3 Desktop app | Built 2026-12-01. Released: 0.1.3 | `../plans/completed/2026-12-01-phase-3-desktop-app.md` |
| 4 Kubernetes | Built 2026-12-02. No server release exists: the first tag is the owner's to give | `../plans/completed/2026-12-02-phase-4-kubernetes.md` |
| 4 Identity | Built 2026-12-02 | `../plans/completed/2026-12-02-phase-4-identity.md` |
| 4 Recovery | Built 2026-12-03 | `../plans/completed/2026-12-03-phase-4-recovery.md` |
| 4 Vault | Built 2026-12-03 | `../plans/completed/2026-12-03-phase-4-vault.md` |
| 5.1 Session core | Built 2026-12-04 | `../plans/completed/2026-12-04-phase-5-session-core.md` |
| 5.2 Leak rules | Built 2026-12-04 | `../plans/completed/2026-12-04-phase-5-leak-rules.md` |
| 5.3 Chat | Built 2026-12-05 | `../plans/completed/2026-12-04-phase-5-chat.md` |
| 5.4 Skills | Built 2026-12-05 | `../plans/completed/2026-12-05-phase-5-skills.md` |
| 5.5 Budgets | Built 2026-12-06 | `../plans/completed/2026-12-05-phase-5-budgets.md` |
| 5.6a Deployment of the assistant, Kubernetes | Built 2026-12-26 | `../plans/completed/2026-12-25-phase-5-kubernetes-assistant.md` |
| 5.6b Deployment of the assistant, the Mac | Built 2026-12-30, with a fake model. The owner's run of a signed app with a real key, Task 7's Step 5, is not done | `../plans/2026-12-30-phase-5-mac-assistant.md` |
| 6.1 Schedules and the inbox | Built 2026-12-26. On a cluster, only a run started by hand by a signed-in owner, with a fake model | `../plans/completed/2026-12-26-phase-6-schedules.md` |
| 6.2 The Automation folder | Built 2026-12-27. Not run on a cluster: the kind job's schedule has no folder | `../plans/completed/2026-12-26-phase-6-automation-folder.md` |
| 6.3 Finish on unlock | Built 2026-12-29. Not run on a cluster: the kind job runs a first part alone | `../plans/completed/2026-12-29-phase-6-finish-on-unlock.md` |

Unscheduled items are in `../plans/later-not-yet-scheduled.skeleton.md`. A skeleton records what a phase builds, what is decided and what still needs research. It is not a plan.

| # | Phase | Delivers | Done when |
|---|---|---|---|
| 1 | Knowledge core | Monorepo, server, Better Auth with organization, teams and invitations, OpenID Connect single sign-on, optional SMTP, deploy-time configuration, bootstrap, the data model with both enforcement layers, Standard-tier personal-space encryption with passphrase unlock and recovery codes, the web UI, Markdown import and export, the audit log, a container image and compose file | A fresh install reaches a working sign-in from one command. Every test in "Phase 1 tests" passes on both PostgreSQL and PGlite |
| 2 | Connector | The MCP endpoint, OAuth through Better Auth, scopes, skills through the skills extension, the Claude Code plugin | Claude Code signs in and reads only what that user may read. A removed member's token stops working |
| 3 | Desktop app | The Electron shell, connect mode, standalone mode on PGlite, macOS signing and updates, unsigned Windows builds | The same test suite passes against PostgreSQL and PGlite. Standalone opens no TCP port by default |
| 4 | Hardening | The Helm chart, SAML and SCIM, passkey sign-in, the escrow recovery mode, the vault | A Helm install passes its probes. The server never receives a vault key, shown by inspecting every request the desktop app sends |
| 5 | Assistant | The sandbox interface, OpenShell on Kubernetes, macOS's own sandbox on Apple Silicon, the meter that holds the organization's key, the chat UI, the leak-prevention rules, skill approval, budgets | A planted instruction in a team note cannot move a personal note to a shared scope or the network |
| 6 | Cadence | Schedules, the Automation folder, finish on next unlock, the private inbox | A morning brief runs with the user signed out and reads nothing outside its allowed set |

**Later, named but not committed:** the standalone assistant on Windows through a hardened Podman container, "keep unlocked", approval from a phone or desktop, and running several server replicas.

### Phase 1 tests

The suite runs against PostgreSQL and PGlite from the first commit.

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

Four prototypes were run on 2026-12-04 on an Apple Silicon Mac and passed: the Agent SDK's process in an OpenShell sandbox, the model key injected at the proxy, OpenShell's virtual machine driver installed from release files, and notes served through the policy layer. What each had to show, and its limits, are in `../research/phase-5/prototypes.md`. Kubernetes was not run.

## Platform support

| Platform | Knowledge, web UI, connector | Desktop app | Standalone assistant |
|---|---|---|---|
| Kubernetes or a container host | Yes | n/a | n/a, the assistant runs on the server |
| macOS Apple Silicon | Yes | Yes | Built, hidden. Phase 5, plan 6b |
| macOS Intel | Yes | Not recommended | Unsupported |
| Windows 11 | Yes | Yes | Later. Needs virtualization enabled |

## Open and unverified

- The macOS sandbox (plan 6b) has run on one Mac with macOS 27.3.1, from plain Node and from the app, not packaged, and on GitHub's runner with macOS 26.7.3, with a fake model. Not run: a signed and notarized app starting it, macOS 13 to 25, sleep, a real model. Anthropic has not said whether it restricts Claude Code's sign-in, or whether our meter on the person's Mac intermediates their use. Settled by plan 6b's Task 7, Step 5, and Anthropic's answer (`../research/phase-5/mac-sandbox.md`).
- OpenShell is pre-1.0 and at the CNCF's entry tier. Pin its release and match the SDK version to the gateway.
- OpenShell's memory use per sandbox on Kubernetes was measured with a fake model: at most 173 MiB for the pod that runs `claude` over 30 turns of 20 KB, and 24 for its supervisor (`../research/phase-5/deployment.md`, "What plan 6a measured"). A real model, tools and a sandbox that lives for hours were not. The server asks for 100m and 192Mi for each sandbox, with no limit. OpenShell's virtual machine driver uses 2 GiB by default, which is a setting.
- PGlite's behaviour on power loss is not verified. An upstream change that added recovery for a corrupt write-ahead log was closed unmerged on 2026-05-25, so a corrupt log has no repair. Standalone needs a backup and export habit.
- Passkey unlock is unproven in Electron on Windows and across synced devices.
- How several server replicas would share state. The unlocked keys, the assistant's sandboxes and the meter's live turns are in one process, so a stop or a new skill version reaches only that process's sandboxes, and a meter in another process would refuse a turn's token.

From phase 1's acceptance run (2026-11-30):

- No identity provider but Keycloak and no mail server but the test one (Mailpit) has been used.
- No public certificate has been issued. Every run used names under `localhost` or `.internal` and Caddy's own certificate authority. Podman on Linux, Firefox and WebKit were never run.
- Anyone who knows an email can block that account's new-device sign-in for the window (10 attempts without a success per 10 minutes). Behind a proxy that hides client addresses, a flood above 30 requests per 10 s still blocks everyone at that address.
- Where the client's address survives (`deploy/README.md`, "Client addresses"). Not run: a second device on the LAN, Windows, this stack's own compose file under the pasta forwarder, and a rootful machine.
- Two clauses of "Phase 1 tests" hold in part. The canary test runs on PostgreSQL only, since it needs `pg_dump`. No route moves a note between teams, and the database refuses the change.
- Unlock in Chromium takes about 150 ms at the default Argon2id settings, measured on an Apple Silicon Mac. Slower clients were not measured.
- A recovery code whose answer is lost in transit is spent. Whether the server should allow a second take is undecided.

From phase 2's acceptance run (2026-11-30):

- Two kinds of disconnect write no audit row: a connection the provider ends because a refresh token was used again, which can mean a stolen token, and one ended at start-up because its client left the configuration ("Calls made in this design", "Connector").

Not run yet:

- Claude Code outside a container, on a Mac, sign-in from the `/mcp` menu in an interactive session, and a tool call from a session that is open when its member is removed.
- VS Code and Cursor. Their set-up in `CONNECTOR.md` is from the vendors' pages only, and both appear to need a pre-registered client. Codex 0.172.0 signed in and called no tool.
- Any hosted client.

From phase 3's acceptance run (2026-12-01):

- The PostgreSQL half of the server suite runs near a default container's 100 connections: one run stopped with "remaining connection slots are reserved", and a sampled peak on a passing run was 69. Which files hold the connections is not found. CI raises the limit to 300.
- The lock-wait tests stay PostgreSQL only, because they need two connections and PGlite has one. So "the same test suite passes against PostgreSQL and PGlite" holds except for those and for one dump check that runs on one engine.

Not run: single sign-on from the app with a real identity provider, by the owner's decision, since it needs Keycloak behind its own `https` name that the server's container trusts; any install on Windows by a person, the vault window included; and power loss.

From the Kubernetes plan's build (2026-12-02):

Each line is open, with what would settle it.

Not run, as `deploy/KUBERNETES.md` section 11 lists:

- Any pull from the public registry, a push to and a pull from an operator's own registry, and `imagePullSecrets`. Settled by the first release and one install from it.
- Any cluster but kind, any managed Kubernetes, any Kubernetes version but v1.37.0, and Helm 3. Settled by the install test on each. Job `assistant` also runs the chart on v1.35.8, with the assistant on.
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

- The server starts and reports ready on a wrong pepper. It checks only that the pepper is 32 bytes (read in `packages/core/src/config/config.ts`). A person who sets up a personal space under a wrong pepper gets a key the right one will not open, and with escrow every release fails to unwrap (read, not run). A start-up check needs something stored that is derived from the pepper. The recovery plan left it out.
- Nothing moves the pinned image digests: `renovate.json` does nothing until the Renovate app is enabled for the repository. Settled by the owner enabling it, and its first pull request.
- Four things need the first tag: whether a package pushed with `GITHUB_TOKEN` starts private, whether `gh attestation verify` works with no GitHub sign-in, what the registry answers a write-scoped token for a package that is absent, and the attestation check on an image already published. Settled by the first release run and the three registry checks after it.
- The `linux/arm64` image was started under emulation (run 46905096729) and never ran on a cluster. Settled by the install test on an arm64 node.
- The check that a pod held in migration is deleted within 30 seconds has not been run with the `SIGTERM` handler removed, so it is not shown to fail without it. Settled by one pushed break.
- The install check failed once, in `dry-run` of Server release run 46919133335, because the `migrate` init container had restarted once. The cause is not found and it has not happened again. The research record, "Kubernetes plan, Task 10, step 1", has the logs read. Settled by a run that repeats it: the failure step now prints the first attempt's log.

From the identity plan's build (2026-12-02):

`deploy/IDENTITY.md` names the test behind each statement, and its last section has the steps to run each line below by hand.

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
- A directory that changes the id on a person's kept, inactive record and then reactivates it brings back the old account: the plugin reactivates a known record without asking our rules (read in `@better-auth/scim` 1.7.29, `dist/index.mjs`, and `apps/server/src/auth/scim.ts`; from the final security review, I4). A rehired person, or a new person given an old address that way, lands in the old account. Whether Entra or Okta do this for a reused address was not run.
- `samlify` prints `missing endpoint of SingleLogoutService` to standard error on each SAML sign-in. Silencing it means naming a logout service, and single logout is off.
- The web bundle is 520 kB, over the 500 kB at which Vite warns (measured in a local build on 2026-12-02).
- Keycloak's display name is the first name only, because Keycloak 26.8.2 has no SAML mapper for the full name (read in its source, and seen in the answer it sent).
- A failed audit write after a deactivation or a provider's removal leaves no audit row, and a retry does not write one. The server's log line is the only record (read, not run).

From the recovery plan's build (2026-12-03):

Not run:

- Any browser but Chromium. Firefox and Safari are taken to have X25519 in WebCrypto from the plan's call 2. Settled by one key, one join and one recovery in each.
- The ceremony in the desktop app's own window. Only the crypto spike ran there. Settled by one recovery in connect mode with a quit in the middle.
- A custodian on a phone.
- More than three custodians, and a threshold above 2.
- A space with thousands of revisions through a rotation. A recovery ends in one, and turning escrow off may send many people through one. Not measured.
- Mail delivery beyond the test kit.
- An upgrade of a real deployment, compose or chart, through migrations `0009` to `0013`. No server release exists to upgrade from. Tests take a database that holds data through `0009`, `0010`, `0012` and `0013`.
- The compose stack and a cluster with the three settings. `compose.yaml` was read and the chart rendered.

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
- Three tests each failed once in a local run under load and passed when run again, cause not found: `an editor creates, edits and finds an org note` (`notes.spec.ts`, PostgreSQL; it failed once in CI too, run 51740787239, 2026-12-25), `a note the connector writes shows the app in its revisions` (`connector.spec.ts`, PGlite) and `apps/server/src/connector/local.test.ts`, which failed at file level on PostgreSQL.
- A stop of the whole compose stack loses the last 0.1 to 3 MiB of a slow download at the proxy, with either compose provider, and the client sees a failed download (`deploy/README.md`, under "Stop the stack and keep the data"). Not run: the same through the stop of a pod, a browser as the slow reader, and a request that arrives on a kept connection after the stop began.

From the vault plan's build (2026-12-03):

Not run:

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

Not run:

- A real model. No test calls one, because there is no credential to run one with, and the fake reads only the fields it needs. So nothing shows: that a Claude Code release has not changed what it sends; that a real model picks a skill from its description or is led well by the three texts; how often its output holds inner runs of spaces; whether it links notes as `/notes/<id>`; a provider's `usage` frames; that the forwarded headers and `BETAS` are enough for a real provider; or that a month's rows equal the provider's invoice. Settled by a person running each skill once against a real credential with the log read after, then a scheduled test.
- The line of `main.ts` that builds `openShellRuntime`. The browser-test entry point runs the rest of `main.ts` with a local runtime. Settled by one start of the server against a gateway, one removal and one stop.
- OpenShell's VM driver in CI. Job `assistant` runs OpenShell's Kubernetes driver on kind, on Kubernetes 1.35.8 and 1.37.0: first the real-sandbox tests from the runner, then our chart with the assistant on, installed as the guide says (`deploy/chart/ci/assistant-test.sh`).
- The compose stack with the assistant or its skills on. The chart runs with both in the kind job.
- More than a handful of sandboxes at once, and memory under load.
- Long conversations: compaction, and what Claude Code writes in `/sandbox` over many turns.
- A gateway that misbehaves on purpose.
- A sandbox asking for a host outside the machine. The refused host was a second port on the same one.
- The lines under "Not checked" in `session-core.md`, and whether a provider that reports `FAILED` ever recovers on a real gateway.

Found while building, and open:

- An answer cut off at the model's output limit is dropped, and the turn still ends as done (from review; read in `apps/server/src/assistant/turn.ts`, not run).
- After a lockout or an idle stop the person's slot is freed before their sandbox is gone, so a gateway can briefly hold more sandboxes than `ASSISTANT_MAX_SANDBOXES` (from review; read in `pool.ts`).
- A tool call the SDK rejects for the shape of its arguments never reaches the server's handler, so the audit row does not count it as refused (from review, not run).
- With the assistant off, a signed-out request to an assistant route gets 401 and a signed-in person who is not a member 403, where a missing route gives 404. So the answer shows the route exists in this build (read in `apps/server/src/http/routes/assistant.ts`).
- A turn whose audit write fails leaves no row. The server's log line is the only record (read in `pool.ts`).
- Two people whose sandbox names collide would stop each other's sandboxes. The name keeps 56 bits of the hash, which puts the chance below one in a billion at 10,000 people (calculated, not run).
- A member removed while their request body is still arriving can get one last turn. It reads no note, because the row policies refuse it, and it costs up to the turn deadline of model time (from review, not run).

From phase 5's leak-rules build (2026-12-04):

Not run:

- A write tool in a real sandbox. The real-sandbox tests use read tools only.
- An approval that waits for minutes in a real sandbox: whether the `claude` process or the gateway's exec gives up by itself. The longest wait in a test is 25 seconds.
- The lines under "Not covered by any test here" in `../plans/completed/2026-12-04-phase-5-leak-rules.md`.

Found while building, and open:

- An approval's link list costs a worker thread per read, two per approval, with no limit on its memory (call 21, bounded 2026-12-06). The 1-second deadline includes about 30 ms of the worker's start, measured on one Mac and not on a deployed host.
- The owner has not read plan 2's audit labels, listed in `leak-rules.md`, "Sentences for the owner", with one inconsistency between two sentences there.
- A person can approve a change that carries their own private text, and nothing limits how often a run may ask (by design: the owner's decision that every shared write asks, and the plan's "What this plan leaves out").
- A new personal note needs no approval, so a planted instruction can have a run save text there, where a later run reads it. The read tools' sentence that note text is not an instruction is the only guard (by design; not tested).
- The `always_ask` declaration has never been observed to do anything. No allow rule exists for it to override (reported by the task's implementer, who read the bundled CLI).
- `main.ts`'s access-change handler is a line the test kit copies. A missing handler fails the type check. A wrong one fails no test (read in `apps/server/src/main.ts` and `testing/kit.ts`).
- A locked second device ends that person's idle marked sandbox and its conversations (call 22; checked here: `a session with no key of its own gets a fresh sandbox, not the marked one` in `pool.test.ts`).
- A turn can now last its own limit plus each approval's wait, with the person's slot busy throughout (read in `apps/server/src/assistant/turn.ts`).
- An approval cut off by a lock, a stop by the person or a server stop is audited as `refused`, the same word as the person saying no, so the row cannot tell them apart (read in `turn.ts`). An approval whose audit write fails leaves no row, and so does one cut off by a crash or by a server stop whose database closes first (read in `turn.ts` and `main.ts`, not run).
- The small findings the task reviews left are in `leak-rules.md`, "Small findings left for the final review".

From phase 5's chat build (2026-12-05):

What the planted-instruction proofs do not show, in `leak.test.ts` and in the browser: that a person reads what is shown, that only the model received the text (every sandbox there is a local process), or what a real model does with a planted note. The server's proof looks for the text in its literal form only. Its write goes to a team, not the organization.

Not run:

- Any proxy. The answer stream was read through the desktop app's own handler and from Chromium straight to the server. `deploy/Caddyfile` and the chart's Ingress were read, with Caddy's, Traefik's, nginx's and ingress-nginx's documentation, and `deploy/README.md`, "A proxy and the answer stream", says what follows from them. Settled by one answer of 30 seconds or more read through the compose stack, and one through the chart's test cluster.
- A screen reader, on the chat, the Skills page and the Usage page. axe found no violation in Chromium, which says nothing about how they sound. Settled by the owner reading them with VoiceOver, and writing what he heard in `../research/phase-5/chat.md`, "Read aloud".
- A reader that stays connected and reads nothing.
- The assistant in a packaged desktop build, and whether its staged server keeps `dist/testing`.
- Memory used by the log under real use, and the server with many readers. Six windows of one person each reading a running conversation may hold back the request that answers an approval, because a browser opens at most six connections to one HTTP/1.1 host (inferred, not run). Behind this stack's Caddy the browser may speak HTTP/2, where that limit does not apply (inferred from Caddy's documentation, not run).
- Whether a killed turn's transcript is cut short in the sandbox. The page does not depend on it. A resumed conversation does.
- Whether the audit sink can hang, which would leave a conversation marked as running.

Carried from the plan's "What is not closed". None of these is closed:

- Lookalike letters. A Latin letter replaced by a Cyrillic twin passes `showHidden` unchanged, and so do fullwidth and mathematical letters, right-to-left letters and combining overlays. The research measured the first as a wider channel than whitespace. Closed only by marking any letter outside the script of the text around it, which is its own design round.
- Choices no screen can show: which synonym, which list marker, how many blank lines.
- One space or two after a sentence is marked as a gap and counted, and a person who expects double spaces will pass it.
- A note too long to compare is shown whole as added, and the marks a run added sit among the note's own.
- An unused link definition is not in an approval's `links`. Its address is in the body the person is shown.
- A saved answer is the person's own note. It is not recorded as written by the assistant, and the note page draws its links so they can be clicked.
- An answer can still look like an approval. What stops it is where the real one is drawn. No study measures how well that works in a chat.
- An address shown as text can be copied and pasted into a browser.
- A note can say in plain words that the session expired.
- A run nobody watches goes on to its limits: 20 approvals of five minutes each hold a sandbox, and its place under the cap, for about 100 minutes.
- A person who does not read. The screen only shows.

Found while building, and open. Each line is from the build's task reviews or its final review and was not opened again for this record, unless it says "read" or "checked":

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

Not run:

- How long the log watch runs for a sandbox that lives for hours. After a gateway restart the reader starts again, and the next row says lines were lost (checked here with a fake client: `a watch on a restarted gateway starts over and says lines were lost`). A restart of a real gateway was not run.
- Memory and time for 50 skills of 64 KB placed in one sandbox at every turn. One small skill took 19 to 130 ms on the VM driver.
- What Claude Code's five built-in plugins do.

Carried from the plan's "What is not closed". None of these is closed:

- An owner who approves a harmful skill. The screen only shows. Lookalike letters are not marked.
- A stolen owner session can approve. The approve, turn-down and stop routes read the session from the database. They do not ask for a new sign-in or a second factor.
- An approved skill can ask for anything the tools allow, such as a shared write that holds private text. The approval screen is the guard.
- A shared note can steer a skill that reads it. The shipped `onboard` reads no organization note. `onboard-organization` reads the two it is about to change. A skill approved later may read any note.
- The placed folder can be written by the sandbox's own user. It is written again at every turn. A change during a turn would hold until that turn ends.
- The server's gate is not asked about a `Skill` call. What limits which skill loads is what the server placed and the `skills` list. A Claude Code release that starts asking would fail Task 4's tests.
- The skill's folder path, which ends in a digest, reaches the model.
- The network record is the sandbox log, read late. A row at a turn's end usually misses that turn's last requests. A server that crashes loses what it had not written. A line refused at DNS has no port. A change in OpenShell's wording shows as `unparsed`. So does a request from a program whose path has a space (checked here: `a program's path cannot name another destination`).
- A host name in the record can carry text. In this plan no tool lets the model choose a host.
- What a stopped skill already did stays: a note it wrote, an answer a person saved.

Carried from the plan's "Not covered", beyond the lines above:

- What a person reads when an owner's decision ends their conversation. They see the stopped answer's sentence or the forgotten conversation's, with no word about the skill.
- A network record's destinations on the audit page. They are in the audit API's answer only.
- A version that an owner neither approves nor turns down waits, and counts against its author.
- `glob` 7. The owner dismissed the alert on 2026-12-05. Look again when a newer `electron-builder` drops it.

Found while building, and open:

- A stop or a new version can end a conversation that never loaded the skill: one whose run was cut short, whose call the server could not read, or whose question began with `/` (the plan's call 42). The owner has not decided it.
- A refused-only destination that is later allowed frees its place under the cap of 50. No test of its own.
- The browser test `a forgotten conversation says so and offers a new one` failed in two of three whole PostgreSQL runs during the build (from the lead's report), in none of four whole runs for the record, and once in CI on PostgreSQL (run 51741306294, first attempt, 2026-12-25). Its cause is not known.
- The owner has not decided calls 38 to 61 of the plan, and has not read "Version 0 of {name}" or a list of names joined with "and".

From phase 5's budgets build (2026-12-06):

Not run:

- The Usage page with thousands of people. It lists every member on one page.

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

- The Usage page does not say that long prompts cost more. A sentence there needs the owner's approval.
- The owner has not decided calls 28 to 45 of the plan, and has not read the sentence of call 36 or the words of call 38.
- The whole server suite does not pass on every run on a busy Mac: once in four for plan 5, two of three for plan 2. The failures are 5-second timeouts on PostgreSQL, mostly in the auth and connector files, and each failing file passed alone. That they come from the machine's load is inferred, not shown.
- `a share from another split rebuilds a wrong key with no error` in `apps/web/src/crypto/escrow.test.ts`, a phase 4 test, failed once by chance: the two shares it joins carried the same coordinate (inferred from the library's error).

From phase 5's Kubernetes build (2026-12-26):

Not run:

- A real model. Run B in `../research/phase-5/deployment.md` needs the owner's key with a $1 limit. Until it runs, the forwarded headers, the beta list and the token counts are unproven against a real provider.
- Microsoft Foundry and Amazon Bedrock, which nobody has called. `deploy/ASSISTANT.md`, "Model sources", lists what is unknown for each.
- Managed clusters, OpenShift, service meshes, and any Kubernetes version but 1.35.8 and 1.37.0.
- An arm64 cluster. The sandbox image is built and started on arm64, not run under OpenShell there.
- A sandbox that lives for hours, a sandbox image pulled from a registry, and a pull longer than 300 seconds.
- An upgrade of OpenShell or Agent Sandbox on a cluster, and a cluster that already runs Agent Sandbox.
- A gateway's client certificate renewed with a new key. The Secret's change that ran was a line break at the end of each file.
- A start that fails at `attach` or `provider` on a cluster, which registers again. The failed start that ran failed at `create`.
- `assistant.meter.url`, another `assistant.meter.port`, another release name or namespace.

Open:

- **The two questions to Anthropic** in `../research/phase-5/deployment.md` (2 and 3). They are the owner's to ask, and the assistant should not be opened to an organization before they are answered.
- A gateway that goes in the moment between the check before a turn and the start of `claude` costs the conversation (seen once on kind, run 51894557003).
- One question's `POST` was answered `500 INTERNAL` about 5 seconds after a gateway restart, in a build without the check before a turn (run 51901246633). The likeliest cause is one lost DNS answer, which costs 5 seconds, against a 5-second connection limit. The mechanism was run on a Mac. That DNS was the cause in that run is a guess. The limit is now 8 seconds (`a connection outlasts one lost DNS answer` in `apps/server/src/http/app.test.ts`). The script now prints each request that ended in `500` with its time, which would tell a second one's kind.
- After a crash, turning the assistant off before the server has started with it on leaves the crash's sandboxes at the gateway. The guide has the check.
- The check that the guide and the kind job agree compares the guide's marked commands with whole lines of the scripts. It does not see a step the job has and the guide lacks, the `openssl` commands, or the `helm upgrade` of our own chart.
- Agent Sandbox's controller image is named by tag in upstream's manifest, so the manifest's hash does not pin it.
- Minors the reviews deferred (read in `apps/server/src/assistant/openshell.ts`, not run): a stop in the one round trip after a log is cut gives no `lost`; a start called with a signal already aborted gives its delete 30 seconds, not 90; a contrived shutdown can take 155 seconds, and a shared sweep 150, past the 125 the server allows itself. The next server start sweeps in every case. With a private authority set, the trust store is built for each new connection to the model, 4 to 8 ms measured.
- `deploy/assistant/watch.mjs`'s self-test does not see a wrong script path, an empty body or `continue-on-error: true` on the workflow's step.

From phase 6's schedules build (2026-12-26):

Not run:

- On a cluster: the timer, a schedule that is due, and an owner who is signed out. The server's own tests cover them. The kind job ran a run started by hand, by a signed-in owner, with a fake model, on Kubernetes 1.35.8 and 1.37.0 (run 52006020287: `a schedule runs while its owner has a chat open, and the chat goes on` in `deploy/chart/ci/assistant-test.sh`).
- A real model, so what a run costs is not known. The $1 limit for one run is a guess until run B in `../research/phase-5/deployment.md`.
- The lists of time zones in Firefox and Safari. A name that a browser offers and the server does not know is refused with "Choose a time zone from the list."
- Mail about a run through a real mail server.

Open:

- **Whoever holds the database and the server's secret reads every prompt and answer,** now or from a backup, and a backup keeps deleted ones. The page and the guide say so.
- A planted instruction in a shared note can still spoil an answer. It cannot write, reach a host or leave the person's own list.
- One server only. The claim would hold with two, and the start of one would end the other's runs (from review, read in `0014_schedules.ts`).
- When scheduled runs are turned on again by the variable, each schedule whose time passed meanwhile runs once. Lifting the administrator's stop starts nothing that was missed. The guide says how to use the second for the first.
- After an outage, missed runs go in the order they were due, as many at once as the variable allows.
- A hidden answer stays stored until the kept days are over.
- A standing that cannot be read after a run ends is shown as "Your access changed." No approved sentence fits better (from review).
- Someone who leaves in the moment they make a schedule keeps its row, which never runs, until the hourly sweep (from review).

From phase 6's Automation folder build (2026-12-27):

Not run:

- A run that reads the folder on a cluster. The kind job runs a schedule without one. The folder is read in the server and not in the sandbox, so the server's tests cover it.
- A real model: what it does with the card, and what a run that reads the folder costs.
- A recovery, by codes or by custodians, with notes in the folder. The person's copy of the folder's key is sealed under their own key, so it comes back with the space (read in `packages/core/src/keys/folder-key.ts`). The key replacement that follows a recovery through custodians is checked (`a new personal key makes a new folder key, and both the person and the server open every folder note` in `packages/core/src/keys/user-keys.test.ts`).
- A dump of a database that holds a folder note, read for what it shows without the secret. And a backup opened with an older copy of the key: what the guide says of backups is inferred from how the key is stored.
- The folder's pages in the desktop app.

Open:

- **Whoever holds the database and the server's secret reads the folder,** now or from a backup made while it was on. The pages and the guide say so.
- **Switching scheduled runs or personal notes off leaves the server's copies of the keys in the database,** until each person turns their folder off. No run reads a folder then, and whoever holds the database and the secret still can (`the folder is not there with scheduled runs off, and with personal notes off` in `apps/server/src/http/routes/folder.test.ts`). The guide says so. The folder's page speaks there of backups, and each note's mark says that whoever runs the server may still be able to read it.
- What a run shows besides its text. A session without the passphrase sees each run's outcome, reason and time, and administrators see its cost and its counts of steps and tool calls. A prompt can steer those by what it reads, a few bits for each run. Each run has an audit row.
- An answer from before the folder was turned off still quotes what the run read, until the kept days are over.
- A planted instruction in a shared note can spoil an answer that used the folder. It cannot write, reach a host or leave the person's own list.
- Any personal tool that answers marks the run, an empty search too. So an answer with nothing of the folder in it can ask for the passphrase (read in `apps/server/src/assistant/turn.ts`).
- The server's request log has a line for each move, with the note's id, as for any request about a note (read in `apps/server/src/http/app.ts`). Administrators do not read that log.
- Someone who turns the folder on in the moment they are removed can keep the server's copy of the key until the hourly sweep, as with a schedule key (from Task 2's report, read and not run).
- A person's own read takes no lock. One that meets a change of their keys can fail to decrypt once, as a list can today (from Task 3's report, read and not run). A run's read takes the lock.

From phase 6's finish-on-unlock build (2026-12-29):

Not run:

- A real model. Nothing shows how well one merges the first answer with what it reads in the person's other notes, or what a second part costs. The first answer is up to 256 KiB of the second part's prompt (`MAX_ANSWER_BYTES` in `apps/server/src/assistant/background.ts`). Every test fakes the model. Settled by one schedule with the box ticked, run and finished against a real model, with the answer read and the usage row's cost noted.
- A second part on a cluster. The kind job runs a first part alone, started by hand. Personal notes are read in the server and not in the sandbox, so the server's tests cover the reading, and the browser tests cover the click with a local sandbox (`a person ticks the box, signs out, comes back, unlocks and finishes the answer with a personal note` in `apps/web/e2e/assistant.spec.ts`). Settled by a step in `deploy/chart/ci/assistant-test.sh` that sets up a personal space, unlocks it and finishes an answer.
- A lock during the commit that stores the answer. A lock while the store waits for the person's lock or the schedule's row undoes it (`a stop while a finished answer waits to be stored drops it, whichever lock it waits for` in `background.test.ts`, on PostgreSQL). During the commit itself it comes too late, and the answer is stored, sealed under the person's key (read in `store`, `background.ts`). No text is exposed by it: the answer opens only at their next unlock, as one stored just before the lock does.
- The pages in the desktop app.

Open:

- **Someone who controls the running server reads the person's notes, the key in memory and the answer while a second part runs,** as with a chat. The guide says so.
- **The first answer stays readable by whoever holds the database and the server's secret.** Only the second is sealed under the person's key.
- What a second part shows besides its text. Its outcome, reason, time, cost and counts can be steered by what it read, a few bits for each run, as the folder's can. Each needs a click by the person. An administrator also learns from its time roughly when a person had their space unlocked, and from the audit row whether a lock ended it.
- A planted instruction in a shared note can come back through the first answer and spoil the second. The second part cannot write, reach a host or leave the person's own list (`a first answer that says to write a note changes nothing` in `background.test.ts`).
- The unlock page has no way back to the answer but the navigation. A person who opens it from an answer and cancels has to find the answer again (from Task 5's review, seen in the page and not fixed). Settled by a Back link on the unlock that an answer's page shows.
- Opening a second answer between the commit of a key change and the drop of the old key answers 500 once. A reload shows the unlock. A note read does the same today (from Task 2's review, read and not run).
- With `ASSISTANT_TURN_SECONDS` above `PERSONAL_IDLE_SECONDS`, a person who clicks and walks away can lose the run to the idle time. With the defaults, 300 and 900, only a sandbox that takes 10 minutes to start would. Nothing checks the two settings against each other.

## Left to the builder

- Table and column names, API routes, and component structure.
- The Argon2id parameters, at or above OWASP's current minimum.
- The exact Better Auth permission statements behind "organization editor" and "skill approver". The second is now known: the statement `skills: ["publish", "approve"]` in `apps/server/src/auth/access.ts`, where `owner` holds both, `admin` and `editor` hold `publish`, and `member` holds neither. `decideSkill` in `packages/core/src/policy/policy.ts` decides by role name, and the test `the role statements and decideSkill agree` in `apps/server/src/auth/access.test.ts` keeps the two the same (checked here, 2026-12-05).
- The idle timeout for an unlocked personal space, within a range an administrator can configure. Built as `PERSONAL_IDLE_SECONDS`, 900 by default, 60 to 3,600.
- How the kit's existing Markdown is offered as a first import.

# Phase 4, Identity: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A real organization connects the server to its identity provider: people sign in with SAML, the directory creates and deactivates them with SCIM, an owner manages providers in the web UI, and people may sign in with a passkey.

**Architecture:** Everything rides on Better Auth 1.7.29. SAML uses the single sign-on plugin that already does OpenID Connect, with one join rule for both protocols. SCIM is the `@better-auth/scim` plugin behind one route of ours: its callback ends a person's membership, grants and keys inside the plugin's own transaction, and our route writes the audit rows after the commit. Providers an owner adds are rows of the plugin's `ssoProvider` table, reached only through owner-only routes of ours. Passkeys are the `@better-auth/passkey` plugin, for sign-in only, behind a deploy-time switch.

**Tech Stack:** TypeScript as phases 1 to 3. `better-auth`, `@better-auth/sso`, `@better-auth/scim` and `@better-auth/passkey` at 1.7.29. `samlify` 2.15.1 (the lockfile's, through the single sign-on plugin). `@simplewebauthn/browser` 13 in the web UI. Keycloak 26.8.2 in CI as the SAML identity provider.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Intent", "Goals", "Anti-goals", "Constraints", the whole "Owner decisions" table, "### Sign-in and membership", "### Personal-space encryption", "### Web UI", "### Desktop app" and "Phases" before any task. The "Owner decisions" table is settled.

**Skeleton:** `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`. This is the second of its four plans. It covers the Identity block and this line of "Done when": a user deactivated in the identity provider loses access and their unlocked key within one request.

**Research:** `docs/superpowers/research/phase-4/identity.md`, and "Phase 4 research (2026-12-01)" in `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`. A finding there is a lead. "Checked for this plan" lists what this plan read or ran again. Any other fact a task rests on is marked **Spike first** in that task.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 1.

## Checked for this plan (2026-12-02)

The plan's author checked these. Each is "read" (in the file named) or "ran it". Scripts are in `docs/superpowers/research/phase-4/scripts/identity/`. Every run was on PGlite with a bare Better Auth 1.7.29, not through this server's `createAuth`. `sso:`, `scim:` and `passkey:` are the plugins' `dist/index.mjs`.

| Fact | How |
|---|---|
| The research's five scripts still give their recorded results: `p4-saml`, `p4-scim`, `p4-scim-revoke`, `p4-scim-entra`, `p4-passkey` | ran each again in a scratch install: outputs differ only in ids and times |
| `@better-auth/scim` and `@better-auth/passkey` are not installed in this repository | read `apps/server/package.json`; read their source in the scratch install |
| Our `resolveUser` refuses every SAML sign-in today and knows only `config.oidcProviders` | read `apps/server/src/auth/sso-rules.ts:89-116` |
| The single sign-on plugin checks neither a deploy-time SAML provider's metadata nor its certificate at start. Bad XML throws at the first sign-in. A text that is no certificate passes the sign-in start | ran `p4-plan-saml-config.mjs` |
| A SAML certificate may be one PEM text or a list, for rotation. A changed certificate is a "trust anchor" change, which an update allows while accounts are linked. A changed entity ID is refused with 409 while any account is linked. Deleting a stored provider deletes every `account` row made through it | read `sso/dist/index-CndkJEsk.d.mts:90-96`, `sso:2376-2427`, `sso:2462-2492`. Not run |
| The plugin's provider endpoints are `/sso/register`, `/sso/providers`, `/sso/get-provider`, `/sso/update-provider`, `/sso/delete-provider`, `/sso/request-domain-verification` and `/sso/verify-domain`. Register takes the extra columns declared in `schema.ssoProvider.additionalFields`. The mutation guard is told the provider, never the caller | read `sso:1929`, `sso:2215-2559`, `sso:3157`, `sso:3334`, `index-CndkJEsk.d.mts:294-317` |
| `disabledPaths` closes a path only on an exact match, so a path with a parameter cannot be closed that way | read `better-auth/dist/api/index.mjs:169-171` |
| A rule in `rateLimit.customRules` may hold `*`. The tight default (3 per window) covers paths that start `/sign-in`, `/sign-up`, `/change-password`, `/change-email`. No passkey path, no SCIM path and no SAML answer path (`/sso/saml2/sp/acs/<id>`) starts so. A SAML sign-in starts at `/sign-in/sso`, which already has its ceiling. A `*` stops at a `/`: `"/scim/v2/*"` matches `/scim/v2/Users` and not `/scim/v2/Users/<id>`, and `"/scim/v2/**"` matches both | read `better-auth/dist/api/rate-limiter/index.mjs:249-268`, `:308-314`; for the review, ran `wildcardMatch` of `dist/utils/wildcard.mjs` on those four cases |
| A refused SAML response that fails its signature goes to `<PUBLIC_URL>/api/auth/error?error=saml_error`. A replay and an identity-provider-started response go to the callback URL with `?error=` | read `p4-saml.out`, steps b, c, d, h |
| A SCIM request carries our `AsyncLocalStorage` store into `identity.reconcileUser`. When `auth.handler` returns, the transaction has committed: a query on the database's own handle answers | ran `p4-plan-deprovision.mjs`, steps 1 and 3 |
| Inside `reconcileUser`, a `member` row made with the supplied `database` commits with the create. A deactivation's ban and row deletes commit together. The same deactivation sent twice calls `reconcileUser` once. DELETE calls it with `active` false and no sources. A create with a known `externalId` finds the same user again | the same script, steps 1, 3, 7, 8 |
| A SCIM-made user signs in through SAML when our `resolveUser` finds them by email, reads their `scimUser` row and asks `acquireActiveSCIMUserLink` with that row's `externalId`. A deactivated one gets no link. The `externalId` need not equal the NameID | the same script, steps 2 to 4 |
| With `identity.resolveUser` returning a link, a pushed person who already exists is linked and keeps their role. Without a link the create answers 409 `uniqueness` | the same script, step 9 |
| Every SCIM write to a managed user calls `internalAdapter.updateUser` with the email and name, so `databaseHooks.user.update.after` fires after the commit whether or not the email changed. The plugin deletes the user's sessions after our callback when no source is active, and `session.delete.after` fires for each | the same script, steps 3 and 5; read `scim:4353-4389`, `scim:6933-6951` |
| A static SCIM token needs no expiry, must hold no whitespace and must be unique. A managed credential must have an expiry. With no connection the plugin wants `authentication.verifyBearerToken` | read `scim:7507-7541`, `scim/dist/index.d.mts:8-30,97-118,413-423` |
| The statements Better Auth compiles for four extra `ssoProvider` columns, the seven SCIM tables and the `passkey` table have shapes that pass `EXPECTED` in `migrate-all.ts`, on PGlite, empty and holding a user. A second run compiles nothing. The script declares `label`, `joinRule`, `defaultRole` and a boolean `trusted`. Task 8 builds the first three only, so its statement list differs by that one column. This is not an upgrade test. Its baseline omits several of this server's plugins, and it applies the statements with Better Auth's `runMigrations`, not with core `migrate` as `aios_auth` through `createAuth`. Task 3's upgrade test is the upgrade test | ran `p4-plan-migrations.mjs` when the plan was written. Not run again for the review. Its limits are read in the script, lines 8, 27-29 and 35-42 |
| Passkey registration needs a session that is "fresh", which is 24 hours by default. Sign-in makes a session with `internalAdapter.createSession`. `authenticatorSelection.userVerification: "required"` is enforced at both verifications. A set `origin` is the only accepted origin | read `passkey:38`, `:170-172`, `:407-410`, `:444`, `:577`, `:594`; `better-auth/dist/context/create-context.mjs:150`, `dist/api/routes/session.mjs:334-346`. The fresh age is also read at `routes/account.mjs:277` (`/unlink-account`) and `routes/update-user.mjs:345` (`/delete-user`) |
| The plugin that issues connector tokens stores an authorize request from any request whose body holds `oauth_query`, and adds its callback context only on `/sign-in/social` and `/sign-in/sso` | read `@better-auth/oauth-provider/dist/authorize-BNRNu0Vn.mjs:7619-7640` |
| In connect mode the desktop app opens `<server>/sign-in?<query>` in the system browser. Its probe of `/api/sign-in-options` needs only a `providers` array | read `apps/desktop/src/connect/client.ts:222`, `connect/address.ts:28-51` |
| `removeMember` needs a signed-in caller. `deleteGrants` takes any adapter. A member gate reads the `member` row on every request. The session is read from the database in three cases: by `requireFreshSession` always, by `requireMember` when the `member` row is missing (`session.ts:72`), and by `sessionGate` when `mustChangePassword` is set (`session.ts:41-44`). Task 5's "`GET /api/me` with her old cookie is 401" rests on line 72 | read `apps/server/src/auth/membership.ts:61-110`, `connector/grants.ts:27-43`, `http/session.ts:38-92` |
| Audit types are a list in code with no database constraint. The web UI labels each in `LABELS` | read `packages/core/src/audit/audit.ts:5-28`, `db/migrations/0004_audit_log.ts`, `apps/web/src/pages/Audit.tsx:10-33` |
| A test can migrate a database with some plugins filtered out, add a user, then run `migrateAll` | read `apps/server/src/connector/provider.test.ts:26-96` |
| Read for the review of 2026-12-02, in this repository: `ConfigError` carries no field (`packages/core/src/config/env.ts:3-5`). `Caller` is not exported (`apps/server/src/auth/membership.ts:13`). `provisionUser` finds a provider in the OpenID Connect map only (`sso-rules.ts:89-91`, `:196`). The invite branch of `resolveUser` tests no domain (`sso-rules.ts:175-187`), and `INVITE_ROLES` includes `admin` (`invites.ts:22`). `acceptInviteWithPassword` reads nothing about the inviter (`invites.ts:144-205`). An administrator's reset refuses a person with no credential account (`membership.ts:126`). `Audit.tsx` shows only the data keys in `FIELDS` and labels `count` "files" (`Audit.tsx:36-49`). No audit row holds an address, and the only hash is `inviteRef` (`packages/core/src/audit/audit.ts:52-57`). Dependency overrides are in `pnpm-workspace.yaml:12` | read each |
| Read for the review, in the plugins: `registerSSOProviderBodySchema` needs a top-level `issuer` that is a URL (`sso:1921`). `samlConfigSchema` has no `issuer` (`sso:1894-1917`). The stored `samlConfig.issuer` is `body.issuer` (`sso:3487`), and an update writes `body.issuer` when it is sent (`sso:2378`). `/sso/saml2/sp/slo/:providerId` answers 400 `SINGLE_LOGOUT_NOT_ENABLED` unless `saml.enableSingleLogout` is set (`sso:4294-4303`). The ACS skips the state cookie check (`sso:2664`). The assertion-id replay key is taken only when the root element is `Response` (`sso:2802-2810`). With `profile: "manage"` a SCIM write sets the user's email to whatever the directory sent and clears `emailVerified` (`scim:6933-6951`, called from the PATCH path at `scim:7327`). A password reset creates a credential account when the person has none (`better-auth/dist/utils/password.mjs:31-46`). An invitation is cancelled with status `canceled` and holds `inviterId` (`better-auth/dist/plugins/organization/adapter.mjs:568-578`) | read each. None run |
| Read for the owner's decisions of 2026-12-02, in `scim:` and `passkey:` 1.7.29 (the unpacked packages): a link with `profile: "preserve"` claims no profile source, and a create always claims one (`scim:7070-7078`). PUT and PATCH write the `user` row only for the profile source (`scim:6741`, `:7325`) and always write the `scimUser` row (`:6747-6777`, `:7331-7357`). The plugin writes the `user` row before it calls `identity.reconcileUser` (`:7325` then `:7365`). The plugin clears a profile source by setting `scimSubject.profileSourceId` to null (`:4196-4220`). PATCH may replace `externalId` (`:7352`). A push whose `externalId` matches an inactive record or a tombstone never calls `identity.resolveUser` (`:6981-6998`, `:4224-4248`). A second record with a taken `userName` is 409 (`:6900-6903`). An `APIError` thrown in a callback is rethrown as it is (`:1289-1293`), and a SCIM error body is `{ schemas, status, detail, scimType }` (`:1274-1284`). `acquireActiveSCIMUserLink` reads no `account` row (`:3985-4147`). An unknown passkey answers 401 `PASSKEY_NOT_FOUND` (`passkey:563`). In this repository: an administrator may act on an owner or administrator only when an owner (`membership.ts:33-54`, `access.ts:37-42`), and a self-reset is refused (`membership.ts:122-123`). Purge keeps the `user` row and its address (`routes/admin.ts:140-169`). A plain member can read no audit row about themselves (`packages/core/src/db/migrations/0004_audit_log.ts:24-26`). `mustChangePassword` is an additional field of `user` (`auth.ts:378-384`). The mailer is optional (`main.ts:30`, `invites.ts:93`). `/change-email` is closed (`auth.ts:67`) | read each. None run |
| CI starts Keycloak 26.8.2 with `apps/web/e2e/keycloak/aios-realm.json` for job `browser`, and the browser tests' server is `http://localhost:8787` | read `.github/workflows/ci.yml:87-114`, the realm file |

Not checked, and so a spike in the task named: anything through `createAuth`, its hooks, its rate limits or PostgreSQL (Tasks 1, 3, 5, 6), Keycloak as a SAML provider (Task 2), stored providers (Task 8), a browser's own WebAuthn (Task 7).

## Calls made in this plan

The spec and the owner's decisions do not settle these, with two kinds of exception. A call marked "Decided by the owner, 2026-12-02" writes one of his four decisions, D1 to D4 ("Decided by the owner (2026-12-02)"). Call 33 proposes an exception to a settled decision and says so. Every other call is open to the owner's correction. Each ends with what it costs if it is wrong. Numbers in brackets are the recommendations of `identity.md`, "What the plan must decide". Calls 32 to 35, and every sentence marked "(review)", came from the review of 2026-12-02. Calls 36 to 39 came from writing D1 to D4 in. What they rest on in the plugins is the last-but-one row of "Checked for this plan": read, not run.

**SAML**

1. **SAML comes from the installed single sign-on plugin and its `samlify`.** No new runtime package. `samlify` is held at `2.15.1` by an entry under `overrides` in `pnpm-workspace.yaml`, so the copy the plugin resolves is the copy the tests sign with (review). Cost: its SAML handling is ours to follow at every upgrade, and the override must move with the plugin.
2. **A deploy-time SAML provider is three values, not a metadata file:** the provider's entity ID, its sign-in URL and its certificate, in `AUTH_SAML_PROVIDERS` beside `AUTH_OIDC_PROVIDERS` [1, in part]. The plugin checks nothing at start ("Checked for this plan"), and Node's own X.509 parser can check a certificate with no XML parser of ours. Cost: an administrator copies three values where another product takes one file.
3. **A SAML provider must say `"trusted": true`,** or the server refuses to start [3]. SAML has no verified-email claim, so nothing else could vouch for an address. Cost: an organization cannot use a SAML provider it does not trust with its domains.
4. **Fixed for every SAML provider:** the assertion must be signed, SHA-1 is refused, timestamps are required, the clock may differ by 5 minutes, a sign-in started at the identity provider is refused, single logout is off, our requests are unsigned and assertions are not encrypted [2]. Task 1 has one test per setting that fails when the setting is removed (review). Cost: a provider that can only do one of the refused things cannot be used, and a click on the provider's own tile ends at our sign-in page with an explanation.
5. **One join rule for both protocols.** The existing checks stay. For SAML the address is never "verified", so `trusted` is the voucher. One new case: a person with no account of any kind (made by the directory, or left so by a removed provider) may be linked by a trusted provider that owns the address's domain, as a password account already may. This new case never applies to an owner or an administrator (D1, call 37). Cost: if such a provider is hostile, it reaches one more kind of account. It already reaches password accounts.
6. **We are `<PUBLIC_URL>/saml/<id>` to the provider,** and the NameID is the account key [4]. The guide asks for a persistent NameID and the email as an attribute. Cost: with an email NameID a renamed person arrives as a stranger.
7. **A refused SAML response ends at `/sign-in` with its code,** by the technique the `/oauth2/authorize` branch already uses [18]. Cost: none known.

**SCIM**

8. **The SCIM token is a deploy-time secret, `AUTH_SCIM_TOKENS`,** made by whoever deploys (`openssl rand -hex 32`), kept as a mounted file, never written to the database and never shown by the server [11]. Up to five may be listed, so rotation is: add the new one, switch the directory, remove the old one. Removing one and restarting revokes it. The plugin's stored tokens are left out because each must expire, and an expired token silently stops deactivations. Cost: an owner cannot make a token in the UI, and every rotation is a restart, which locks every personal space.
9. **One directory, paired with one deploy-time provider by `AUTH_SCIM_PROVIDER`.** That provider must be trusted. Its `defaultRole` is the role a pushed person gets. Cost: a deployment with two directories provisions from one.
10. **The token may read and write users and read groups. It may not write groups.** This departs from [10], which recommends the two user scopes only, so that every group call answers 403. `scim.groups.read` is added because a directory may list groups while it tests the connection, and an empty list is a quieter answer than 403. That reason is a guess: which directories do so was not run (Task 10 lists Entra's "Test Connection"). Cost: a directory with group provisioning on logs a 403 per group. If the guess is wrong, the scope gives a token holder nothing, because no group is ever stored (inferred: no token may write one).
11. **A pushed person who already exists is linked when their address is in the paired provider's domains, and the directory then holds their lifecycle and nothing else.** *Decided by the owner, 2026-12-02 (D1).* They keep their role, name and email. The link is `profile: "preserve"`, so a directory PUT or PATCH is written to the directory's own record and never to the `user` row. An owner or an administrator is linked only by the id they sign in with (call 37). Outside the domains the push answers 409. Without linking, SCIM would manage only people who join after it is switched on. Cost: a person's new name or address in the directory never arrives here (call 38). What the token still is: a way to add a member with the default role, and to end or restore the access of anyone linked. It is no longer a way in as an existing person. The review's attack, moving the owner's email to an address the attacker holds, needs a write the plugin no longer makes.
12. **Deactivation runs inside the plugin's transaction:** the ban, the grants, the team rows and the member row, with the plugin's own session delete. Keys are dropped in the callback and again after the commit. Audit rows are written after the commit [5, 6]. Cost: if the audit write fails, the directory is answered 500 though the person is already out, as `removeMember` does today. And that `directory.removed` row is then never written: when the directory retries, the plugin does not call `reconcileUser` again for the same state (`p4-plan-deprovision.out`, "3. the same deactivation again": `"events": []`). The server's log line of the failure is the only record (review).
13. **`removeMember` is not rewritten.** The directory's path gets its own function, `endAccess`, and a test holds the two outcomes alike. Both also cancel the pending invitations the person made, which `removeMember` does not do today (review, Task 5). The two differ on purpose in one thing since D2: the directory's path also deletes the person's accounts and passkeys (call 14), and `removeMember` keeps them, as today. D2 is about the directory, and the parity test compares neither. Cost: two paths to keep alike, where one shared core would be one.
14. **A directory deactivation or delete removes the person's password, passkeys and provider accounts. Reactivation lifts only a ban the directory set.** *Decided by the owner, 2026-12-02 (D2).* The person returns with the default role, no teams and no way to sign in but the identity provider [7]. The paired provider links them again by their address and their active directory record, as it links a newly pushed person who has no `account` row (ran, `p4-plan-deprovision.out`, step 2: `accounts` is empty before that sign-in; a reactivated person with their rows deleted was not run, Task 5 tests it). So the paired provider's own `account` row goes too: nothing needs it, and the decision names it. They register a passkey again. A push that carries another directory id for a deactivated person's address answers 409 until an administrator releases the address (call 39). The personal space is untouched: it opens with the passphrase and never with a sign-in (Global Constraints, from the spec). Cost: a short suspension in the directory costs the person their role, teams, password and passkeys.
15. **The directory never deactivates the last active owner.** *Decided by the owner, 2026-12-02 (D1).* A PATCH, PUT or DELETE that would leave no owner answers 400 with `scimType` `mutability`, changes nothing, and leaves a `directory.refused` audit row. RFC 7644 names `mutability` for PUT and PATCH. A DELETE gets the same body, which is our choice. Nothing in AIOS can restore an owner afterwards (the test `an administrator cannot raise a member to owner, and an editor or member cannot change any role` in `membership.test.ts`). The count of owners is taken after a lock on the organization row (review, Task 5). Any other owner is deactivated like anyone, and one who is reactivated returns with the default role, as the settled SCIM row reads. Cost, accepted by the owner: a dismissed sole owner stays signed in until a second owner exists. The guide advises two owners. A former owner who returns is a plain member until an owner raises them.
16. **Only a deactivation locks a person's space.** [9] asked for a lock on a directory email change. No SCIM write changes an email any more (calls 11 and 38), so that hook is not built. Cost: none known.
17. **SCIM requests are limited to 1000 per 10 seconds per address and path** [12]. Better Auth's default of 100 stopped the research's run. Cost: none known.
18. **Both plugins are always registered,** so every database has the same tables, standalone included. A switch decides whether the paths answer. Cost: unused tables.

**Providers in the UI**

19. **An owner adds SAML providers only.** OpenID Connect providers stay in the deployment, where the client secret is a mounted file. A stored one would keep its secret as plain text in the database and in every backup [15]. Cost: an organization with an OpenID Connect provider and no access to its deployment cannot add it.
20. **A deploy-time provider wins, and the server refuses to start when a stored provider has the same id** [13]. Cost: a naming clash takes the site down until one is renamed.
21. **The plugin's seven provider paths are closed over HTTP.** Our own owner-only routes call the plugin [14]. `providersLimit` is 0 for anyone but an owner, as a second layer. A third, the mutation guard, is added only if its spike passes. Cost: none known.
22. **Removing a stored provider signs out everyone who signed in through it, and ends their connections and their passkeys.** The owner who removes it keeps the one session the request came in on, and nothing else of theirs is touched but their other sessions. The sessions, grants and passkeys go first and the provider last, so a failure part way leaves a provider that can be removed again, never live sessions whose owners can no longer be found (review). Cost: one click signs many people out and costs them their passkeys. The page says so first. A removal that fails part way has already signed people out.

**Passkeys**

23. **`AUTH_PASSKEYS`, off by default** [16]. A passkey signs in without the identity provider. Cost: an organization must opt in.
24. **The relying party is `PUBLIC_URL`'s host, and the only accepted origin is `PUBLIC_URL`'s.** The research said to leave `origin` unset [17]. It is set here because our `trustedOrigins` lists every provider's origin, which the plugin would otherwise accept. User verification and a discoverable credential are required. Cost: a security key with no PIN cannot be used.
25. **"Fresh" becomes 10 minutes** (`session.freshAge: 600`), so adding a passkey needs a recent sign-in. The same setting is read by `/unlink-account` and by `/delete-user`, which is off. Cost: a person signs in again to add a passkey.
26. **A password change, a reset by mail and an administrator's reset each remove the person's passkeys,** as each already ends their connections. Whoever knew the old password may have added one. **An administrator may also remove a member's or an editor's passkeys, and only an owner may remove an owner's or an administrator's.** *Decided by the owner, 2026-12-02 (D4).* That is the rule every administrator action already keeps. Nobody uses it on themselves: a self-reset is refused today because a stolen session could otherwise change the account, and the Passkeys page is the person's own way. Each removal is audited, and the person is told in the app, and by mail where mail is set up. Cost: the person registers again. A removal here leaves the passkey on the person's device, where it no longer works.
27. **No rate-limit rule and no per-account count for passkey paths.** None is tight by default, and none checks a password. A test pins that four quick starts are not refused.
28. **The desktop app.** In connect mode sign-in happens in the system browser at the server's own address, so SAML and passkeys work there (read, "Checked for this plan"; not run). The desktop window itself cannot run a passkey ceremony (the research ran it on macOS), so the passkey controls are hidden there. Standalone has no sign-in screen and so none of this.

**The whole**

29. **Four pull requests:** SAML, SCIM, passkeys, providers in the UI. See "Landing Order".
30. **The guide is `deploy/IDENTITY.md`,** beside `KUBERNETES.md`. `deploy/README.md` gets the table rows and a pointer.
31. **The chart gets two optional Secrets,** `secrets.saml` (key `auth_saml_providers`) and `secrets.scim` (key `auth_scim_tokens`), and two `env` names, `AUTH_SCIM_PROVIDER` and `AUTH_PASSKEYS`.

**From the review of 2026-12-02**

32. **A provider may claim an invitation only for an address in its domains, or one it verified.** Today the invite branch tests no domain, and a trusted provider needs no verified address, so a trusted provider can claim any pending invitation at any address, with its role, which may be `admin`. That holds today for a trusted OpenID Connect provider, and would hold for every SAML provider. Task 1 closes it for both. It narrows the spec's sentence that a provider's users "still need an invitation": the invitation must also be at an address the provider owns or verified. Task 10 updates the spec. Cost: a person invited at an outside address cannot accept through a SAML provider. They accept with a password or through another provider.
33. **A person an administrator removed stays out when the directory pushes them.** The push answers 201 and makes no `member` row (Task 4). This narrows the settled SCIM decision, "a person the directory pushes becomes a member at once", for that one case. The reason is that an administrator's removal is a deliberate act and the directory's push is a sync. Cost: the directory shows the person as provisioned though they cannot sign in, until an administrator restores them by hand, and no route restores them today (searched `apps/server/src` for `banned: false`: none, and `/admin/unban-user` is among the closed paths in `auth.ts`). It is in "For the owner" as a proposed exception.
34. **A pushed person is matched to their sign-in by email.** [8] recommends a key both sides send: the NameID for SAML, the `oid` claim for Entra's OpenID Connect. This plan matches by email and then asks the plugin whether that person's directory row is active, because the `externalId` a directory sends is often neither of those (Entra fills it from `mailNickname` by default, as the research records). One guard: a person who already has an `account` from the paired provider under another NameID keeps `ACCOUNT_EXISTS` (Task 4). Cost: whoever controls an address at the paired provider signs in as the pushed person with that address. That is what `trusted` already grants on the provider's domains. Since D1 an owner or an administrator is never matched this way (call 37), and the directory cannot move anyone's address (call 38).
35. **The audit log names what the directory and an owner changed, and holds no address.** `directory.linked` when an existing person is linked. `directory.refused` when the last owner's deactivation is refused. `directory.released` when an administrator releases an address. `provider.changed` with the changed field names and the SHA-256 fingerprints of the certificates. No audit row holds an address today ("Checked for this plan"), so none is added, hashed or plain: a hash of an address can be guessed. A fingerprint is public and is not the certificate. A refused SCIM token is one log line, never an audit row and never the token. Cost: the log names no address. The directory's own log has them.

**From the owner's decisions of 2026-12-02**

36. **With SCIM on, the paired provider admits only people the directory has sent.** *Decided by the owner, 2026-12-02 (D3).* Anyone else ends at the sign-in page with `DIRECTORY_NOT_PROVISIONED`: a new person, an invited person, and an existing member nobody assigned in the directory. Other providers, passwords and passkeys are unaffected, and the Members page shows who is not managed. **One exception is ours, not the owner's: an owner or an administrator who holds no directory record is not refused.** They sign in at the paired provider as they did before SCIM was on. Without it, switching SCIM on could lock the only owner out of the only sign-in method, and call 37 would leave them no way to get a record. Cost of the rule: D3's accepted costs. Cost of the exception: an owner or administrator the directory never linked keeps signing in through the paired provider, and the directory cannot end their access. In "For the owner".
37. **An owner or an administrator is matched by the id they sign in with, never by address, in every link this plan adds.** *Decided by the owner, 2026-12-02 (D1), with one limit.* The id is the `accountId` of the `account` row a provider sign-in wrote, which for SAML is the NameID. It is not the directory record's `externalId` alone, because whoever holds the token can rewrite that with a PATCH. So a push links them only when its `externalId` equals an `accountId` they hold from the paired provider, the paired sign-in admits them only through an `account` row they already have, and call 5's no-account link never applies to them. The limit: the spec's own password-account link stays for them ("Account linking": a trusted provider that vouches for an address is linked to its password account). It is the only way an owner made at setup gets a provider account at all. A token holder cannot use it: they can neither make the provider send the owner's address nor move that address. Costs: before an owner or administrator can be linked, the directory's `externalId` and the provider's NameID must come from one attribute. For Entra that is `objectId`, as `identity.md` recommends for `externalId`; that Entra can send it as the NameID is from memory, not run. Under a paired OpenID Connect provider at Entra the two are never equal (`identity.md`, the row on `sub`), so no owner or administrator is ever linked there. A person raised to administrator before their first sign-in cannot sign in at the paired provider until an owner lowers them again. In "For the owner".
38. **The directory writes nobody's email or name, the people it created included.** D1 says "an existing person". The plugin always manages the profile of a person it creates, and an owner can later raise that person to administrator. Whoever holds the token could then move an administrator's address and have a password reset mailed to it. So `identity.reconcileUser` clears the plugin's profile claim on every write (Task 4), and every person is in the plugin's preserve mode. A directory change of an address or a name answers 200, is kept on the directory's own record, and is ignored for the account. RFC 7644 section 3.5.1 allows a provider to ignore a read-only value. Cost: a renamed person keeps their old name and address here, and nothing in AIOS changes an address. They still sign in, by their NameID. One who never signed in before the change cannot: the directory deactivates them, an administrator releases the address, and the directory sends them again. The clear writes one column of a plugin table, as the plugin's own `clearProfileSource` does. It was not run: Task 4's spike. In "For the owner", because it goes further than he decided.
39. **Releasing an address is new.** D2 refuses a reused address "until an administrator purges or releases the old account". Purge deletes the personal notes and keeps the `user` row with its address, and no route frees an address ("Checked for this plan"). Task 5 adds one. Purge stays as it is, by hand. Cost: one more administrator action, and a released account can come back only under a placeholder address.

## Global Constraints

- **Settled, not to be reopened:** Better Auth. Only an owner may add or change an identity provider. A person the directory pushes becomes a member at once, with the default role, whatever the provider's join rule says. Purge stays by hand, at an administrator's choice. A passphrase is the dependable unlock, and a passkey here is for sign-in only. Standalone has no sign-in screen. One organization, one replica. Sign-in is configurable at deploy time through `NAME` or `NAME_FILE`.
- **A valid session alone never releases a key.** Nothing in this plan unlocks a personal space.
- **The key is dropped** "on session revocation, ban, removal from the organization, and any password or email change" (spec). A directory's deactivation is on that list. The directory changes no email (call 38).
- **Deprovisioning** "revokes sessions, OAuth grants" and disables the account. The person's "personal ciphertext is kept until an administrator explicitly purges it" (spec).
- **Versions.** `@better-auth/scim` and `@better-auth/passkey` exactly `1.7.29`. `samlify` exactly `2.15.1`, held by `overrides` in `pnpm-workspace.yaml`. `@simplewebauthn/browser` and `@levischuck/tiny-cbor` at the versions `pnpm-lock.yaml` resolves for the passkey package (13.3.0 and 0.2.13 in the scratch install).
- **This plan adds no table of our own.** Every new table is Better Auth's, in schema `auth`, made by `authMigrationsFor` and checked by `EXPECTED`. So no row-level security policy and no grant of `aios_app` changes, and `catalogSuite` is untouched. A test per plugin shows `aios_app` cannot read the new tables.
- **Nothing secret in a log, an audit row or an error message:** no SCIM token, no SAML response, no certificate, no passkey challenge or key.
- **Never on the owner's Mac for this plan:** a container other than the test database `aios-test-pg`, `sudo`, opening `deploy/secrets/` or `deploy/.env`, touching the volumes `aios_*`.
- **Names in examples are generic:** `aios.example.com`, `idp.example.com`, `example.com` addresses.
- **Every statement in `deploy/IDENTITY.md` says how it is known:** checked by a named test, tested against Keycloak in CI, read in a named file, inferred from a named page, or not run.
- **Every rule in `.claude/rules/server.md` and in phases 1 to 3's Global Constraints still holds.**

## Conventions for every task

- **Branches:** one per pull request, from `main` after the one before it has merged: `phase-4-identity-saml`, `phase-4-identity-scim`, `phase-4-identity-passkeys`, `phase-4-identity-providers`. `main` is protected: a pull request, the checks `check` and `browser`, signed commits. The owner merges by his word. Open each pull request ready for review.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, see them pass, run the whole suite, commit. Stage only the files the task names.
- **Run commands:** `docker start aios-test-pg`, then `TEST_PG_URL=postgres://postgres:test@localhost:54329/postgres pnpm --filter @aios/server test <pattern>` (and `@aios/core`, `@aios/web`), `pnpm turbo run typecheck`, `set -o pipefail; RTK_DISABLED=1 pnpm lint`, `KUBECONFIG=/dev/null node deploy/chart/check.mjs`. One suite at a time. Do not set `CI` locally.
- **This plan adds no workflow and no dispatch input.** Every CI check here runs in job `check` or `browser` of a pull request, or in the `render` job of workflow `kubernetes`, which runs when `deploy/**` changes. So each can run before its code is on `main`.
- **Browser tests that need Keycloak run in CI only.** No container is started on this Mac for them. Push, and read job `browser` with `gh run view <id> --log-failed`. Such a check counts as run only when a run shows it, and its run id is in the research record.
- **A behaviour's test must fail when the behaviour is removed.** Remove it once and watch the test fail before the commit. For a CI-only check that is one pushed commit that breaks it, with the failing run id recorded.
- **Test lists.** Each test is a name and the exact result it asserts. Server tests run on both engines through `forEachServerEngine` unless the task says otherwise.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use.
- **Spikes** are recorded in the research record under `### Identity plan, Task <n>` with "Ran it" and, for CI, the run id. A spike's outcome that the task does not name is a stop: report before going on.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **The directory deactivates the organization's only owner.** It is refused with an error the directory logs, the owner keeps access, and an audit row records the attempt. With a second owner, the same request ends the first owner's access. Task 5.
2. **An organization that already has members connects its directory.** The first sync pushes people who exist. They are linked and keep their roles, names and addresses, and a later deactivation works on them. An owner or an administrator is linked only by the id they sign in with. People nobody assigned are refused at the paired provider with a page that says why, and the owner is not locked out. Task 4.
3. **The identity provider sends no usable email:** the attribute has another name, and the NameID is an opaque id. The sign-in is refused with a code the page explains, and no account is made with a NameID as its email. Task 1.
4. **The identity provider's signing certificate changes.** Two certificates are accepted side by side, a text that is no certificate fails at start and not at the first sign-in, and an owner can replace a stored provider's certificate while people are linked to it. Tasks 1 and 8.
5. **An account was taken over and the intruder added a passkey.** The password reset that follows removes it. For a person with no password, an administrator removes it. Task 6.
6. **A person leaves, and a new person gets their address.** The directory's push for the new person is refused until an administrator releases the address, so nobody lands in the old account beside its encrypted notes. Task 5.

## Landing Order

```
Pull request 1, SAML:                 1 → 2
Pull request 2, SCIM:                 3 → 4 → 5
Pull request 3, passkeys:             6 → 7
Pull request 4, providers in the UI:  8 → 9 → 10
```

**Changed by the owner, 2026-12-02: one pull request.** He approved the plan and every item of "For the owner" as written, and asked for as few pull requests as possible, to save CI runs. All ten tasks are built in this order on one branch, `phase-4-identity`, and land as one pull request. Each task's own branch and "open pull request" step is void, and a push is made only when a check that runs in CI alone needs it. The four groups below are kept as the build order.

They land in that order, each after the one before has merged. Each is useful by itself and carries its own settings and guide section. Pull request 2 needs Task 1's join rule. Pull request 3 is built after pull request 2 has merged: its test of a deprovisioned person's passkey needs `config.scim` (Task 6, Step 1). Pull request 4 needs Task 1's parser, and its page reads the settings of Tasks 3 and 6. Tasks 3 and 4 must never land without Task 5: a directory that can create people and cannot remove them is worse than none.

## File Structure

```
packages/core/src/config/providers.ts     JoinRule, SamlProvider, parseSamlProvider(s)
packages/core/src/config/config.ts        samlProviders, scim, passkeys
packages/core/src/config/env.ts           ConfigError gains `fields`
packages/core/src/audit/audit.ts          ten new audit types
pnpm-workspace.yaml                       the samlify override
apps/server/src/auth/sso-rules.ts         one join rule; the directory's people; stored providers
apps/server/src/auth/scim.ts              the SCIM plugin's options and the route in front of it
apps/server/src/auth/membership.ts        endAccess, releaseAddress, adminRemovePasskeys
apps/server/src/auth/passkeys.ts          the plugin's options, removePasskeys
apps/server/src/auth/providers.ts         stored providers: list, add, change, remove
apps/server/src/auth/auth.ts              plugins, closed paths, hooks, the SCIM rate rule
apps/server/src/http/routes/providers.ts  /api/admin/providers, owner only
apps/server/src/http/app.ts               mounts the SCIM route before /api/auth/*
apps/server/src/testing/mock-saml.ts      a SAML identity provider for tests
apps/server/src/testing/soft-authenticator.ts   a passkey in software for tests
apps/web/src/pages/SignIn.tsx             new codes, the passkey button
apps/web/src/pages/Passkeys.tsx           a person's own passkeys
apps/web/src/pages/Identity.tsx           the owner's page
apps/web/src/pages/Members.tsx            "Managed by the directory", "Release the address", "Remove passkeys"
apps/web/src/pages/Audit.tsx              labels and the data keys shown
apps/server/src/http/routes/admin.ts      `directory` on each listed person; the release and passkey routes
apps/web/e2e/keycloak/aios-realm.json     two SAML clients and their users
apps/web/e2e/keycloak/descriptor.ts       keycloakSaml, for Tasks 2 and 9
apps/web/e2e/saml.spec.ts  directory.spec.ts  passkey.spec.ts  identity.spec.ts
deploy/IDENTITY.md                        SAML, SCIM, passkeys, providers in the UI
deploy/chart/                             secrets.saml, secrets.scim, two env names
```

---

### Task 1: SAML providers from the deployment

**Files:**
- Create: `apps/server/src/testing/mock-saml.ts`, `apps/server/src/auth/saml.test.ts`, `deploy/IDENTITY.md`
- Modify: `packages/core/src/config/env.ts`, `providers.ts`, `providers.test.ts`, `config.ts`, `config.test.ts`, `packages/core/src/index.ts`, `pnpm-workspace.yaml` (`samlify: 2.15.1` under `overrides`), `apps/server/src/auth/sso-rules.ts`, `apps/server/src/auth/auth.ts`, `apps/server/src/auth/sso.test.ts` (one test, below), `apps/server/package.json` and `pnpm-lock.yaml` (dev dependency `samlify` `2.15.1`), `apps/web/src/pages/SignIn.tsx`, `deploy/README.md`, `deploy/KUBERNETES.md`, `deploy/chart/values.yaml`, `values.schema.json`, `templates/_helpers.tpl`, `templates/deployment.yaml`, `check.mjs`, and every file that builds a `Config` literal, each of which gains `samlProviders: []` (`apps/server/src/testing/kit.ts`, `packages/core/src/testing/engines.ts`; the typecheck names any other)

**Interfaces:**
- Consumes: `OidcProvider`, `parseProviders`, `isSecureUrl`, `ConfigError`; `buildSso`, `publicProviders`, `SsoDeps` in `sso-rules.ts`; `signInMethod` and the `/oauth2/authorize` branch of the after-hook in `auth.ts`; `startMockIdp` in `testing/mock-idp.ts` as the model for a test provider.
- Produces, in `providers.ts`, exported from `@aios/core`:
  ```ts
  export type JoinRule = { id: string; label: string; domains: string[]; join: "auto" | "invite"; defaultRole: "member" | "editor"; trusted: boolean };
  export type OidcProvider = JoinRule & { issuer: string; clientId: string; clientSecret: string }; // unchanged in shape
  export type SamlProvider = JoinRule & { trusted: true; entityId: string; ssoUrl: string; certificates: string[]; emailAttribute: string; nameAttribute: string };
  /** One provider, as the deployment or an owner gives it. Throws a ConfigError whose `fields` names each failing field, such as ["certificate"]. */
  export function parseSamlProvider(input: unknown, at?: string): SamlProvider;
  export function parseSamlProviders(json: string | undefined): SamlProvider[];
  ```
  `Config.samlProviders: SamlProvider[]`, also in `MigrationConfig`.
- Produces, in `env.ts`: `export class ConfigError extends Error { constructor(message: string, readonly fields: string[] = []) }`. Today it is a bare `Error` (read, `env.ts:3-5`), so every existing `new ConfigError(message)` still compiles. Task 8 reads `fields[0]`.
- Produces, in `sso-rules.ts`:
  ```ts
  export const samlEntityId = (publicUrl: string, id: string): string; // `${publicUrl}/saml/${id}`
  export const samlAcsUrl = (publicUrl: string, id: string): string;   // `${publicUrl}/api/auth/sso/saml2/sp/acs/${id}`
  /** The plugin's settings for one SAML provider. Task 8 stores what this returns. */
  export function samlConfigOf(publicUrl: string, p: SamlProvider): SAMLConfig;
  ```
- Produces, in `testing/mock-saml.ts`:
  ```ts
  export type MockSaml = { entityId: string; ssoUrl: string; certificate: string; otherCertificate: string };
  export function startMockSaml(): MockSaml; // two key pairs made with `openssl req -x509` into a temporary folder
  /** Starts at /sign-in/sso as the page does (`errorCallbackURL: "/sign-in"`) and posts the provider's answer to our ACS. Returns the ACS response. */
  export function runSamlLogin(kit: Kit, saml: MockSaml, providerId: string, user: { nameId: string; attributes?: Record<string, string> },
    opts?: { signedBy?: "other"; sign?: "assertion" | "response-only"; algorithm?: "sha256" | "sha1"; omitConditionTimes?: boolean; mutate?(xml: string): string; unsolicited?: boolean; replay?: boolean; expiredAgoMs?: number; callbackURL?: string; oauthQuery?: string }): Promise<Response>;
  // `sign` defaults to "assertion" and `algorithm` to "sha256". `mutate` runs on the XML after it is signed. `replay` sends the same signed answer a second time.
  ```
- Setting `AUTH_SAML_PROVIDERS`: a JSON array. Each entry: `id`, `label` (default: the id), `domains`, `join`, `defaultRole` (default `member`), `trusted` (must be `true`), `entityId`, `ssoUrl`, `certificate` (one PEM text or an array of them), `emailAttribute` (default `email`), `nameAttribute` (default `displayName`).

Decisions:
- `parseSamlProvider` refuses: an `id` outside `/^[A-Za-z0-9_-]+$/`; `trusted` that is not `true`; an `ssoUrl` that fails `isSecureUrl`; an empty `entityId`; any certificate that `new X509Certificate(pem)` (`node:crypto`) cannot read. The message is `Invalid AUTH_SAML_PROVIDERS[<i>][<field>]`, built from paths only, as `parseProviders` does. Duplicate ids are refused. An id in both lists throws `Provider id "<id>" is in both AUTH_OIDC_PROVIDERS and AUTH_SAML_PROVIDERS`.
- The "no sign-in method" check counts SAML providers.
- `buildSso` gives the plugin both lists in `defaultSSO`, and `saml: { requireTimestamps: true, algorithms: { onDeprecated: "reject" } }`. `samlConfigOf` returns `issuer: samlEntityId(...)`, `entryPoint: p.ssoUrl`, `cert: p.certificates`, `idpMetadata: { entityID: p.entityId }`, `wantAssertionsSigned: true`, `callbackUrl: "/sign-in"`, `spMetadata: {}` and `mapping: { email: p.emailAttribute, name: p.nameAttribute }`. Nothing else is set, so identity-provider-started sign-in and single logout keep their off defaults. Single logout's path, `/sso/saml2/sp/slo/<id>`, has a parameter, so `disabledPaths` cannot close it. It is closed by never setting `saml.enableSingleLogout`: the plugin then answers 400 `SINGLE_LOGOUT_NOT_ENABLED` (read, `sso:4294-4303`; the test below runs it).
- `resolveUser` looks the provider up in one map of `JoinRule` built from both lists. For `protocol: "saml"`, `emailVerified` is false. An address that `z.email()` refuses gives `EMAIL_MISSING`, for both protocols. The link test becomes: the provider is trusted, the address is in its domains, the address is vouched for (SAML: always; OpenID Connect: verified, as today), and the person has a password account or no `account` row at all. One more line changes, for both protocols (call 32): in the branch for a person who is not yet a member, a provider whose `join` is `invite` is refused with `DOMAIN_NOT_ALLOWED` unless the address is in its domains or `emailVerified` is true. Every other line of the rule is unchanged.
- `provisionUser` reads the same map of `JoinRule`. Today it reads the OpenID Connect map (read, `sso-rules.ts:196`), so a SAML auto-join sign-in would get a session and no `member` row.
- `signInMethod`: a path that starts `/sso/saml2/sp/acs` gives `{ method: "sso", providerId }`, as `/sso/callback` does.
- `publicProviders` lists the OpenID Connect providers, then the SAML ones.
- The after-hook gains one branch for a path that starts `/sso/saml2/sp/acs`: a redirect to `<baseURL>/error?error=<code>` becomes a 302 to `<PUBLIC_URL>/sign-in?error=<code>`, with the same three lines the `/oauth2/authorize` branch uses to replace a `location`. The research did not run `errorCallbackURL`. If it already sends every refusal to `/sign-in`, the branch stays for a response that arrives with no usable RelayState.
- `SignIn.tsx`, `PROVIDER_ERRORS` gains: `EMAIL_MISSING` "Your identity provider did not send an email address. Ask an administrator."; `saml_error` "Your identity provider's answer could not be checked. Its certificate may have changed. Ask an administrator."; `unsolicited_response` "Start here: this server does not accept a sign-in started from your identity provider's own page."; `invalid_saml_response` "That sign-in took too long or was used twice. Try again."
- **Spike first:** an app's authorize request through a SAML sign-in. `runSamlLogin` with `oauthQuery` from a real `/oauth2/authorize` redirect (as `testing/oauth.ts:109` builds one). Expected: the ACS answers with a redirect to `/consent?`. If it goes to the callback URL with no authorize request kept, `SignIn.tsx` passes `callbackURL: "/sign-in?" + oauthQuery` for a provider sign-in, and on arriving signed in with a signed query posts `/api/auth/oauth2/continue` with `{ postLogin: true, oauth_query }` and follows the `url` it returns. Record which.
- The chart: `secrets.saml` names a Secret with key `auth_saml_providers`, mounted like `secrets.oidc` and passed as `AUTH_SAML_PROVIDERS_FILE` to both containers. `deploy/KUBERNETES.md` gets its row under "Optional Secrets".
- `deploy/IDENTITY.md` starts here, with its "SAML" section: the entry's fields; the three values to give the provider (`samlEntityId`, `samlAcsUrl`, and the metadata address `<PUBLIC_URL>/api/auth/sso/saml2/sp/metadata?providerId=<id>`); what is fixed (call 4); that `trusted` means the provider can sign in as anyone with an address in its domains; a persistent NameID and the email as an attribute; rotating a certificate by listing both; the codes above. `deploy/README.md`: a table row for `AUTH_SAML_PROVIDERS`, rule 4 of "Single sign-on" reworded for the no-account case, and a pointer.

Tests:
- `providers.test.ts`: `a SAML provider needs trusted true` (`trusted: false` and a missing `trusted` each throw `Invalid AUTH_SAML_PROVIDERS[0][trusted]`). `a certificate that is not one is refused` (`"certificate": "not a certificate"` throws `...[0][certificate]`). `an http sign-in URL is refused off localhost`. `one certificate or a list` (a string gives `certificates` of length 1, an array of two gives 2). `the label defaults to the id`.
- `config.test.ts`: `an id in both provider lists is refused` (the message above). `a SAML provider alone is a sign-in method` (`AUTH_PASSWORD_LOGIN=false` with one SAML provider loads).
- `saml.test.ts`, with one auto-join and one invite provider on `example.com`:
  - `an auto-join SAML provider signs a new person in as a member`: 302 to `/`, a session cookie, `orgRoleOf` `"member"`, an `account` row with `providerId` the provider's id and `accountId` the NameID, and a `sign-in` audit row with `data` `{ method: "sso", providerId }`.
  - `an invite-only SAML provider refuses an uninvited person and creates no account`: `location` ends `error=INVITATION_REQUIRED`, `countUsersWithEmail` 0.
  - `an invited person joins with the invited role`: invited at an `example.com` address.
  - `an invite-only SAML provider refuses an invited address outside its domains`: an invitation with role `admin` for `eve@elsewhere.test`, and a response with that address: `error=DOMAIN_NOT_ALLOWED`, `countUsersWithEmail` 0, the invitation still `pending`.
  - `an auto-join SAML provider refuses an address outside its domains`: `DOMAIN_NOT_ALLOWED`.
  - `a password account on the provider's domain is linked`: one user, two accounts.
  - `an account another provider made is not linked`: `ACCOUNT_EXISTS`.
  - `a person with no account at all is linked`: a `user` row made with the adapter and no `account` row signs in, and `countUsersWithEmail` stays 1.
  - `a removed member is refused`: `ACCOUNT_DISABLED`.
  - `a NameID that is not an address, with no email attribute, is refused`: NameID `a1b2c3`, no attributes: `error=EMAIL_MISSING`, `countUsers` unchanged.
  - `the email comes from the configured attribute`: provider `emailAttribute` `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`, NameID `a1b2c3`, that attribute `dana@example.com`: the user's email is `dana@example.com` and `accountId` is `a1b2c3`.
  - `a response signed by another key ends at the sign-in page`: `location` is our sign-in page (`/sign-in?` or `http://localhost:8787/sign-in?`) and holds `error=saml_error`. It never starts `http://localhost:8787/api/auth/error`. No session.
  - `an unsigned response is refused`, `a NameID changed after signing is refused`: the same location.
  - `a second certificate is accepted`: a provider with `[otherCertificate, certificate]` accepts a response signed by either key.
  - `the same response twice is refused the second time`: `error=invalid_saml_response`, one session only.
  - `a response nobody asked for is refused`: no session, and `location` is our sign-in page with `error=unsolicited_response`.
  - `a response made for one provider is refused at another's address`.
  - Call 4's settings, each with no session and `location` our sign-in page: `a response signed on the Response only is refused` (`sign: "response-only"`). `a SHA-1 signature is refused` (`algorithm: "sha1"`). `an assertion with no Conditions times is refused` (`omitConditionTimes: true`). `a forged assertion beside the signed one is refused` (`mutate` adds a second, unsigned `Assertion` for `owner@example.com` before the signed one).
  - `an XML comment inside the NameID does not shorten it`: signed with NameID `dora@example.com.elsewhere.test` and no email attribute, then `mutate` puts `<!---->` before `.elsewhere.test`. No session is made for `dora@example.com`, and no `account` row has `accountId` `dora@example.com`.
  - `the same signed assertion sent twice is refused the second time`: `replay: true` on a sign-in whose root element is `Response`: the second answer makes no session. This is the assertion-id record. The test above it may pass on the request-id record alone ("Not verified").
  - `single logout ends no session`: with dora signed in, `POST /api/auth/sso/saml2/sp/slo/<id>` answers 400, and her cookie still answers 200 at `/api/me`.
  - `an assertion that expired 15 minutes ago is refused, and one that expired 3 minutes ago is accepted`: `expiredAgoMs` sets the test provider's clock back (`vi.setSystemTime`, around the signing only) so the assertion's `NotOnOrAfter` is that far past. The first gets no session. The second signs in, inside the 5 minutes of call 4.
  - `an app's authorize request continues after a SAML sign-in`: as the spike settled.
  - `our metadata names us and asks for signed assertions`: GET the metadata address answers 200 with `entityID="http://localhost:8787/saml/<id>"` and `WantAssertionsSigned="true"`.
- `sso.test.ts`: `two providers are offered` becomes `providers of both kinds are offered`: `publicProviders` gives the OpenID Connect ids, then the SAML ids. New: `a trusted provider cannot claim an invitation at an unverified address outside its domains`: the trusted invite-only mock provider, an invitation for `eve@elsewhere.test`, `email_verified` false: `DOMAIN_NOT_ALLOWED`. With `email_verified` true the same person joins with the invited role.
- `check.mjs`: `the SAML Secret reaches both containers`: with `secrets.saml=aios-saml`, both have `AUTH_SAML_PROVIDERS_FILE=/run/secrets/saml/auth_saml_providers` and mount `saml`.

- [ ] **Step 1:** `git switch -c phase-4-identity-saml main`. Add `samlify`. Write `mock-saml.ts` and the tests. Run `@aios/core`, then `@aios/server`. Expected: fail, `parseSamlProviders` is not exported.
- [ ] **Step 2:** Implement the configuration and the rule. Run both packages on both engines.
- [ ] **Step 3:** Run the spike, apply its outcome, record it.
- [ ] **Step 4:** Remove one behaviour at a time (the `EMAIL_MISSING` check, `wantAssertionsSigned`, `requireTimestamps`, `onDeprecated: "reject"`, the no-account link, the domain test of the invite branch, the map in `provisionUser`, the ACS branch of the after-hook, and `enableSingleLogout: true` set once) and see the matching test fail. The forged-assertion and comment tests pin `samlify` and have nothing of ours to remove. Put each back.
- [ ] **Step 5:** The chart, the guide and the README. `KUBECONFIG=/dev/null node deploy/chart/check.mjs` prints `chart ok`. Whole suite, typecheck, lint. Commit: "Sign in through SAML providers set at deploy time".

### Task 2: SAML through Keycloak in the browser tests

The server tests use a provider we wrote. This task signs in through Keycloak's real SAML form in Chromium, in CI.

**Files:**
- Create: `apps/web/e2e/saml.spec.ts`, `apps/web/e2e/keycloak/descriptor.ts`
- Modify: `apps/web/e2e/keycloak/aios-realm.json`, `apps/web/e2e/global-setup.ts`, `deploy/IDENTITY.md`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `AUTH_SAML_PROVIDERS` (Task 1); `oidcEnv` and `keycloakProviders` in `global-setup.ts`; `startSignIn` and `keycloakLogin` in `sso.spec.ts` as models; `E2E_OIDC_ISSUER`, which already names the realm.
- Produces: SAML provider `kc-saml`, label `Keycloak SAML`, domain `saml.example.com`, `join: "auto"`, in the browser tests' server whenever `E2E_OIDC_ISSUER` is set. Realm users `dora` and `erin` at `saml.example.com`, passwords `<name>-test-pass`. In a new file `apps/web/e2e/keycloak/descriptor.ts`: `keycloakSaml(issuer: string): Promise<{ entityId: string; ssoUrl: string; certificate: string }>`, which Task 9 uses again.

Decisions:
- No new variable and no workflow change: CI already mounts the realm file. `keycloakSaml` reads `<issuer>/protocol/saml/descriptor` and takes the entity ID, the redirect sign-in address and the certificate (wrapped as PEM) from it with three regular expressions, and `global-setup.ts` calls it. This is test code, so no XML parser.
- The realm gains a client with `protocol: "saml"`, `clientId` `http://localhost:8787/saml/kc-saml`, its ACS address as the only redirect, signed assertions, a persistent NameID, and two attribute mappers: the email as `email` and the full name as `displayName`.
- **Spike first,** in CI, since no container may start here: the exact client attributes and mapper names Keycloak 26.8.2 imports. They are written from memory, not verified. Settle them by the first pull request run: read Keycloak's log in the job when the import or the sign-in fails. Record the final client block's attribute names, the NameID format Keycloak sent and whether its default signature passed `wantAssertionsSigned`. If Keycloak cannot sign the assertion itself, stop and report: call 4 rests on it.
- `saml.spec.ts` is skipped without `E2E_OIDC_ISSUER`, as `sso.spec.ts` is. In CI `global-setup.ts` already throws when it is unset.

Tests (`saml.spec.ts`):
- `a person signs in at Keycloak's SAML form and joins as a member`: `dora`, then `/api/me` gives `dora@saml.example.com` and `orgRole` `member`.
- `signing in again finds the same person`: sign out, sign in, the same `user.id`.
- `the desktop approval page follows a SAML sign-in`: starting at `/sign-in?` with the desktop query that `desktop-sign-in.spec.ts` builds, `erin` ends on `/desktop-approve`.
- `the sign-in page with a SAML button has no accessibility violations`.

- [ ] **Step 1:** Write the realm client, the setup change and the spec. Push and open pull request 1. Read job `browser`.
- [ ] **Step 2:** Fix the realm block until the four tests pass. Record the spike with the run id.
- [ ] **Step 3:** Push one commit that gives `kc-saml` another valid certificate in place of Keycloak's (make one with `openssl req -x509 -newkey rsa:2048 -nodes -subj /CN=other -days 2`). Expected: `a person signs in...` fails with the page showing the `saml_error` sentence. Record the failing run id. Put it back.
- [ ] **Step 4:** In `deploy/IDENTITY.md`, mark each SAML statement that these tests show as "tested against Keycloak 26.8 in CI", and add "Entra, Okta and Google Workspace: not run". Commit: "Sign in through Keycloak's SAML form in the browser tests".

### Task 3: The SCIM endpoint and its tokens

**Files:**
- Create: `apps/server/src/auth/scim.ts`, `apps/server/src/auth/scim.test.ts`
- Modify: `apps/server/package.json` and `pnpm-lock.yaml` (`@better-auth/scim` `1.7.29`), `packages/core/src/config/config.ts`, `config.test.ts`, `apps/server/src/auth/auth.ts`, `apps/server/src/http/app.ts`, `deploy/compose.yaml`, `deploy/README.md`, `deploy/KUBERNETES.md`, `deploy/IDENTITY.md`, `deploy/chart/values.yaml`, `values.schema.json`, `templates/_helpers.tpl`, `templates/deployment.yaml`, `check.mjs`

**Interfaces:**
- Consumes: `pair` and the zod schema in `config.ts`; `SsoDeps` (`config`, `audit`, `auth`); the `rateLimit.customRules` block and the `app.all("/api/auth/*", ...)` line; the upgrade test of `connector/provider.test.ts:26-96`.
- Produces:
  - Settings `AUTH_SCIM_TOKENS` (one to five tokens, separated by commas or spaces) and `AUTH_SCIM_PROVIDER` (a provider id). Both or neither.
  - `Config.scim?: { tokens: string[]; providerId: string }`, also in `MigrationConfig`.
  - In `scim.ts`:
    ```ts
    export const SCIM_CONNECTION = "directory"; // never change it: every provisioned row is scoped by it
    /** What one SCIM request leaves for after its commit. */
    export type ScimStore = { events: Parameters<AuditSink>[0][]; users: Set<string>; linked: Set<string>; refused: Set<string> };
    /** The current SCIM request's store, or undefined outside one. */
    export function scimStore(): ScimStore | undefined;
    /** An error the plugin passes to the directory as it is: an APIError whose body is { schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status, detail, scimType }. */
    export function scimRefusal(status: "BAD_REQUEST" | "CONFLICT", scimType: "mutability" | "uniqueness", detail: string): APIError;
    export function buildScim(deps: SsoDeps & { keyBus: KeyBus }): BetterAuthPlugin;
    /** Runs Better Auth inside a store, then drops the keys of `users` and, when the answer is ok, writes `events`. Task 5 adds what it does with `refused`. */
    export function scimHandler(deps: Pick<ServerDeps, "auth" | "audit" | "keyBus" | "config" | "log">): (request: Request) => Promise<Response>;
    ```

Decisions:
- A token is at least 32 characters with no whitespace, and no two are equal. `AUTH_SCIM_PROVIDER` must name a provider in either deploy-time list whose `trusted` is true. Any failure throws `ConfigError("Missing or invalid: AUTH_SCIM_TOKENS")` or the same for `AUTH_SCIM_PROVIDER`: a name, never a value.
- The plugin is always in `createAuth`'s list (call 18). With `config.scim`: one connection, `SCIM_CONNECTION`, with credentials `t1`, `t2`, ... in order, each `scopes: ["scim.users.read", "scim.users.write", "scim.groups.read"]`. Without it: `connections: []` and `authentication: { verifyBearerToken: () => null }`.
- `app.ts` mounts `app.all("/api/auth/scim/v2/*", ...)` before `/api/auth/*`. Without `config.scim` it answers 404 `NOT_FOUND` and never calls Better Auth, so the discovery paths are closed too. With it, it calls `scimHandler`.
- `scimHandler` uses one module-level `AsyncLocalStorage<ScimStore>`. After `auth.handler` returns it calls `keyBus.dropUser` for every id in `users`, whatever the status. When `response.ok`, it awaits `audit` for each event in order. An audit failure is thrown, not swallowed (call 12). On a 401 it logs `scim: a request was refused for its token`, and nothing of the request (call 35).
- `rateLimit.customRules` gains `"/scim/v2/**": { window: 10, max: 1000 }`. Two stars: one star stops at a `/` and would leave `/scim/v2/Users/<id>` on the default of 100 ("Checked for this plan", ran it).
- This task wires no `identity` callbacks. Tasks 4 and 5 add them. Pull request 2 lands all three or none.
- `compose.yaml` passes `AUTH_SCIM_PROVIDER: ${AUTH_SCIM_PROVIDER:-}`, as it passes `AUTH_DESKTOP_SIGN_IN`. The token is a secret file, added as the README's three steps say, to `migrate` and to `app`: the migration applies the same configuration rules (read in `config.ts`, `loadMigrationConfig`), so a provider id without its tokens stops it. The chart: `secrets.scim` with key `auth_scim_tokens`, passed as `AUTH_SCIM_TOKENS_FILE` to both containers, and `AUTH_SCIM_PROVIDER` among the `env` names. `deploy/KUBERNETES.md` gets the Secret's row and the new name in its list of accepted `env` names.
- `deploy/IDENTITY.md`, "SCIM", first part: the address `<PUBLIC_URL>/api/auth/scim/v2`; making a token with `openssl rand -hex 32`; rotation and revocation as call 8, and that each is a restart which locks every personal space; that the token never reaches the database (read in this task's code).

Tests:
- `config.test.ts`: `a SCIM token needs its provider` (tokens alone throw `Set both AUTH_SCIM_TOKENS and AUTH_SCIM_PROVIDER, or neither`). `a short token is refused` (31 characters). `two equal tokens are refused`. `the paired provider must exist and be trusted` (an unknown id, and an OpenID Connect provider with `trusted: false`, each throw naming `AUTH_SCIM_PROVIDER`). `tokens split on commas and spaces`.
- `scim.test.ts`, kit made with `config.scim` of two tokens and a trusted provider `idp`:
  - `without a token the list is refused`: `GET /api/auth/scim/v2/Users` answers 401.
  - `a wrong token is refused`: 401.
  - `each configured token lists users`: both answer 200 with `totalResults` 0.
  - `a create through the app makes a user`: `POST /Users` with `content-type: application/scim+json`, no `Origin` and no cookie answers 201, and `countUsersWithEmail` is 1.
  - `the token cannot write groups and can list them`: `POST /Groups` 403, `GET /Groups` 200.
  - `discovery answers without a token`: `/ServiceProviderConfig` 200.
  - `150 creates in a row from one address are not rate limited`: no status is 429.
  - `150 reads of one person from one address are not rate limited`: 150 `GET /Users/<id>`: no status is 429.
  - `no token reaches the log`: `kit.log.text()` holds neither token.
  - `a refused token is logged without the token`: after the wrong-token request the log holds `refused for its token` and not the wrong token.
  - `with SCIM off every SCIM path answers 404`: a kit with no `config.scim`: `GET /Users`, `POST /Users` and `GET /ServiceProviderConfig` each 404.
- `scim.test.ts`, with `forEachEngine` as `provider.test.ts` does: `the auth migrations run on a database that already holds phase 3 data`: migrate with plugin `scim` filtered out, create a user, `migrateAll`: resolves, the seven tables `scimConnectionBinding`, `scimIdentityTombstone`, `scimSubject`, `scimUser`, `scimProjectionGrant`, `scimGroup`, `scimGroupMember` exist, the user is still there. `aios_app cannot read SCIM rows`: `select * from auth."scimUser"` through `withUser` rejects with `permission denied`.
- `check.mjs`: `the SCIM Secret reaches both containers`; `AUTH_SCIM_PROVIDER is an accepted env name`.

- [ ] **Step 1:** `git switch -c phase-4-identity-scim main`. Add the package. Write the tests. Run. Expected: fail, `Config` has no `scim`.
- [ ] **Step 2:** Implement. Run both packages on both engines. If `a create through the app makes a user` fails because something before the plugin reads the bearer token (the session gate calls `getSession` with every header), stop and report what answered.
- [ ] **Step 3:** Remove the rate rule once and see both 150-request tests fail. Write it with one star once and see only the per-person test fail. Remove the 404 branch once and see the discovery path answer. Put each back.
- [ ] **Step 4:** Compose (`docker compose --env-file /dev/null -f deploy/compose.yaml config` with `PUBLIC_URL=https://localhost:8443` renders), chart, guide. Whole suite, typecheck, lint. Commit: "Add the SCIM endpoint behind deploy-time tokens".

### Task 4: A pushed person is a member, and can sign in

**Files:**
- Create: `apps/web/e2e/directory.spec.ts`
- Modify: `apps/server/src/auth/scim.ts`, `scim.test.ts`, `apps/server/src/auth/sso-rules.ts`, `apps/server/src/http/routes/admin.ts`, `packages/core/src/audit/audit.ts`, `apps/web/src/pages/Audit.tsx`, `apps/web/src/pages/Members.tsx`, `apps/web/src/pages/SignIn.tsx`, `apps/web/e2e/global-setup.ts`, `apps/web/e2e/saml.spec.ts`, `apps/web/e2e/keycloak/aios-realm.json`, `deploy/IDENTITY.md`

**Interfaces:**
- Consumes: `buildScim`, `scimStore`, `scimRefusal`, `SCIM_CONNECTION` (Task 3); `reservedForOwner(memberRole: string, userRole: string | null | undefined): boolean` in `auth/access.ts`; `Config.scim`; the one map of `JoinRule` and the link test in `resolveUser` (Task 1); `runSamlLogin` (Task 1) and `runSsoLogin` (`testing/mock-idp.ts`); `acquireActiveSCIMUserLink(reference: { connectionId: string; externalId: string }, context: { database }): Promise<{ scimUserId: string; userId: string } | null>` from `@better-auth/scim`.
- Produces:
  - Audit types `directory.added` and `directory.linked`, each with `subjectId` the user and `data` `{ role, by: "directory" }`. Labels in `Audit.tsx`, `LABELS`: "Added by the directory", "Linked to the directory". `FIELDS` gains `["by", "by"]`: without it the page shows the role and not who acted (read, `Audit.tsx:36-49`).
  - `GET /api/admin/members`: each member and each removed person gains `directory: boolean`, true when the person has a `scimUser` row for `SCIM_CONNECTION`.
  - `export const DIRECTORY_BAN = "Deactivated by the identity provider"`, in `scim.ts`. Task 5 sets it. This task only reads it.
  - Sign-in code `DIRECTORY_NOT_PROVISIONED`.

Decisions:
- `identity.resolveUser`. The plugin calls it only when the pushed `externalId` matches no record and no tombstone of its own ("Checked for this plan"). Take `resource.primaryEmail`, lower-cased, and read with `context.database` the user who holds it and their `member` row. In this order:
  1. Nobody holds it: `{ action: "create" }`.
  2. The user is banned with `DIRECTORY_BAN`: throw `scimRefusal("CONFLICT", "uniqueness", "This address belongs to a deactivated account with another directory id. An administrator must release the address first.")` (D2). A push with the same id never reaches this callback, so this one carries another id or none.
  3. The address is outside the paired provider's `domains`: `{ action: "create" }`, which the plugin answers with 409.
  4. `reservedForOwner(member?.role ?? "", user.role)` is true: unless `resource.externalId` equals the `accountId` of an `account` row of theirs whose `providerId` is the paired provider, throw `scimRefusal("CONFLICT", "uniqueness", "An owner or administrator is linked only by the id they sign in with. See the guide.")` (call 37).
  5. Add the id to `scimStore().linked` and return `{ action: "link", userId, profile: "preserve" }`.
- `identity.reconcileUser`, in both branches, straight after the check for a store (below): when `state.profileSourceId` is set, clear it with `database.update({ model: "scimSubject", where: [{ field: "userId", value: state.userId }], update: { profileSourceId: null } })` (call 38). **Spike first,** on a bare instance and then through `createAuth`: after a create, a PATCH that replaces `emails` and `displayName` answers 200 and leaves `user.email` and `user.name`. A deactivation, a reactivation, a DELETE and a new push of the same `externalId` then each answer as "Checked for this plan" records for them. If any does not, stop and report: nothing else here keeps the directory from writing a created person's address.
- `identity.reconcileUser`, when `state.active`: read the `user` and `member` rows with the supplied `database`, and use no other adapter. If the user is banned for a reason that is not `DIRECTORY_BAN`, do nothing: an administrator's removal stands. If there is no `member` row, create one with `database.create` (`organizationId` of the one organization, `role` the paired provider's `defaultRole`, `createdAt` now) and push a `directory.added` event to `scimStore()`. If there is a `member` row and the id is in `scimStore().linked`, push `directory.linked` with the role they hold. If `scimStore()` is undefined, throw: a callback outside our route must fail closed, not write unaudited. The administrator's-removal line is call 33, a proposed exception. The inactive branch is Task 5's.
- `resolveUser` in `sso-rules.ts`, only for the provider that `config.scim.providerId` names, after the person and the ban check. Read the person's `member` row and their `scimUser` row for `SCIM_CONNECTION`, with `database`.
  - Nobody, or a person with no `scimUser` row: reject `DIRECTORY_NOT_PROVISIONED` (D3). A pending invitation changes nothing: an invited person accepts with a password or through another provider. The one exception is call 36: a person with no row for whom `reservedForOwner` is true goes on to the rule as it was before this task.
  - A row: call `acquireActiveSCIMUserLink` with the row's `externalId`. Unless it returns this same user, reject `ACCOUNT_DISABLED`. A person found by their `account` row then continues. A person found by address, with no `account` row for this NameID, is linked whatever the domain or the accounts they have, with two guards that each reject `ACCOUNT_EXISTS`: `reservedForOwner` is true for them (call 37), or they have an `account` row from this provider under another `accountId` (call 34).
  - The plugin's function also serializes the sign-in against a concurrent deactivation (its own description, read in `scim/dist/index.d.mts:377-386`; not run under load).
- `SignIn.tsx`, `PROVIDER_ERRORS` gains `DIRECTORY_NOT_PROVISIONED`: "Your organization's directory has not sent your account to this server yet. That can take up to 40 minutes after you are assigned. Ask an administrator."
- `deploy/IDENTITY.md`, "SCIM", second part: a pushed person is a member at once with the paired provider's default role, whatever its join rule says (owner decision); who is linked and who gets 409; that the directory must send an `externalId`; that the directory ends and restores access and never sets a name or an address, so a renamed person keeps the old ones here (call 38); what the token is and is not (call 11); what "Managed by the directory" on the Members page means: the directory has sent this person and can end their access. A part "Before you switch SCIM on": assign everyone in the directory first, because from that moment the paired provider refuses anyone it has not sent; expect Entra's wait of up to 40 minutes and use its "provision on demand" for a person who cannot wait (`identity.md`, "Four decisions, researched"; not run); keep two owners; an owner or administrator the directory has not linked still signs in and is shown as not managed. A part "Linking an owner or an administrator": they sign in through the provider once, the directory's `externalId` and the provider's NameID are mapped to one attribute (`objectId` for Entra, marked from memory and not run), then the directory's next push links them; under an Entra OpenID Connect provider they cannot be linked; raise a person to administrator only after their first sign-in.
- `Members.tsx` shows "Managed by the directory" beside each person whose `directory` is true. `global-setup.ts`, when `E2E_OIDC_ISSUER` is set, adds `AUTH_SCIM_PROVIDER: "kc-saml"` and `AUTH_SCIM_TOKENS` with one fixed 64-character test value that the spec file exports. From then on `kc-saml` refuses anyone not pushed, so `saml.spec.ts` posts `dora` and `erin` to `/api/auth/scim/v2/Users` with that token in a `beforeAll`, and its first test becomes `a person the directory sent signs in at Keycloak's SAML form`, with the same assertions. The realm gains user `hugo@saml.example.com`, password `hugo-test-pass`, whom nobody pushes.

Tests (`scim.test.ts`, paired provider `idp` with `defaultRole: "editor"`, `join: "invite"`, domains `["example.com"]`):
- `a pushed person is a member at once with the default role, whatever the join rule`: `POST /Users` for `dora@example.com` answers 201; `orgRoleOf` is `"editor"`; she is in `GET /api/admin/members`; one `directory.added` row with `data` `{ role: "editor", by: "directory" }`.
- `a pushed person signs in through the paired SAML provider`: `runSamlLogin` with a NameID that is not her `externalId`: 302 to `/`, a session, `countUsersWithEmail` 1, one `account` row.
- `a pushed person signs in through a paired OpenID Connect provider`: the same with `runSsoLogin` and an unverified email, in a second kit whose paired provider is the mock OpenID Connect one, trusted.
- `someone the directory has not sent is refused at the paired provider`: three people sign in with `runSamlLogin`: a new person, a person with a pending invitation at an `example.com` address, and a `newMember` with a password whom nobody pushed. Each `location` ends `error=DIRECTORY_NOT_PROVISIONED`, none gets a session, `countUsers` is unchanged and the invitation is still `pending`.
- `another provider still follows its join rule`: the same new person at a second, unpaired provider with `join: "auto"` joins as a member.
- `an owner and an administrator the directory has not sent still sign in at the paired provider`: the kit's owner and its `admin`, each with a password account on `example.com` and no `scimUser` row: each gets a session and one new `account` row.
- `an existing member on the provider's domains is linked and keeps their role, name and address`: push a `newMember` who is an `editor`, with another `displayName`: 201, `countUsersWithEmail` 1, role still `editor`, `user.name` unchanged, no `directory.added` row, one `directory.linked` row with `data` `{ role: "editor", by: "directory" }`. `GET /api/admin/members` gives `directory: true` for them, and `false` for a member nobody pushed.
- `an owner or administrator is linked only by the id they sign in with`: a push of the kit's `admin` with `externalId` `x1`, before any provider sign-in, answers 409 with `scimType` `uniqueness` and makes no `scimUser` row. After the admin signs in once through the paired provider with NameID `n-admin`, a push with `externalId` `x1` is still 409, and a push with `externalId` `n-admin` is 201 with one `directory.linked` row whose `data` is `{ role: "admin", by: "directory" }`. Then a sign-in with NameID `n-admin` gives a session, and one with NameID `n-other` and the admin's address gives `ACCOUNT_EXISTS`. The same four steps for the kit's owner.
- `rewriting a linked administrator's externalId lets nobody else in`: after the link above, a PATCH replaces `externalId` with `n-eve`. A sign-in with NameID `n-eve` and the admin's address gives `ACCOUNT_EXISTS` and no session, and the admin's own sign-in with `n-admin` still works.
- `an existing person outside the domains is not linked`: 409 with `scimType` `uniqueness`.
- `a member an administrator removed stays removed when the directory pushes them`: after `removeMember`, a push answers 201, the user is still banned and has no `member` row.
- `the directory cannot change a person's email or name`: for a linked editor and for dora, whom the directory created, both signed in and unlocked: a PATCH that replaces `emails` and `displayName`, then a PUT with both changed, each answer 200. `user.email` and `user.name` are unchanged, the cookie still answers 200 at `/api/me`, `unlock.has` is still true, the `scimSubject` row's `profileSourceId` is null, and `GET /Users/<id>` shows the directory's new values.
- `a person the directory created and an owner then made an administrator keeps their address`: dora's `member` role is set to `admin` with the adapter, then a PATCH replaces `emails`: `user.email` is unchanged.
- `a pushed person who has this provider's account under another NameID is not linked`: dora signs in once with NameID `n1`, then with NameID `n2`: `ACCOUNT_EXISTS`, one `account` row.
- `directory.spec.ts`, skipped without `E2E_OIDC_ISSUER`, CI only: `a pushed person is marked as managed by the directory`: the test posts `gina@saml.example.com` to `/api/auth/scim/v2/Users` with the test token, the administrator opens Members, gina's row shows "Managed by the directory" and the administrator's own row does not. `a person the directory has not sent sees why`: `hugo` signs in at Keycloak's SAML form and ends on `/sign-in`, which shows the `DIRECTORY_NOT_PROVISIONED` sentence, and `/api/me` answers 401.

- [ ] **Step 1:** Write the tests. Run. Expected: fail, the pushed person has no `member` row.
- [ ] **Step 2:** Implement. Run on both engines.
- [ ] **Step 3:** Remove the domain test in `identity.resolveUser` once and see `an existing person outside the domains is not linked` fail. Remove the `acquireActiveSCIMUserLink` call once and see the paired sign-in tests fail. Remove the other-NameID guard once and see its test fail. Then, one at a time, each with the test that must fail: the `DIRECTORY_NOT_PROVISIONED` reject (`someone the directory has not sent...`), its exception for `reservedForOwner` (`an owner and an administrator...still sign in`), step 4 of `identity.resolveUser` and the `reservedForOwner` guard of the paired sign-in (`...linked only by the id they sign in with`), the profile clear, and `"preserve"` written as `"manage"` (`the directory cannot change a person's email or name`). Put each back. The browser tests count when a CI run shows them, with the run id recorded.
- [ ] **Step 4:** Guide. Whole suite, typecheck, lint. Commit: "Make a pushed person a member and let them sign in".

### Task 5: Deprovisioning

The centre of this plan, and the skeleton's line: a user deactivated in the identity provider loses access and their unlocked key within one request.

**Files:**
- Create: `apps/server/src/auth/deprovision.test.ts`
- Modify: `apps/server/src/auth/membership.ts`, `apps/server/src/auth/scim.ts`, `apps/server/src/http/routes/admin.ts`, `packages/core/src/audit/audit.ts`, `apps/web/src/pages/Audit.tsx`, `apps/web/src/pages/Members.tsx`, `apps/web/e2e/directory.spec.ts`, `deploy/IDENTITY.md`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`

**Interfaces:**
- Consumes: `identity.reconcileUser`, `identity.resolveUser`, `scimStore`, `scimRefusal` and `scimHandler` (Tasks 3 and 4); `DIRECTORY_BAN` (Task 4); `runSamlLogin` (Task 1); `deleteGrants(adapter, where): Promise<number>` in `connector/grants.ts`; `removeMember` as the behaviour to match; the kit's `keyBus.droppedUsers`, `unlockAs`, `setupPersonal`, and the connected-app helpers of `testing/oauth.ts`.
- Produces, in `membership.ts`:
  ```ts
  /**
   * Ends a person's access with the given adapter only, so it commits or rolls back with the caller's transaction:
   * the ban, the grants, the team rows, the invitations they sent, every account row and the member row. Sessions and keys are the caller's.
   */
  export async function endAccess(adapter: DBTransactionAdapter, userId: string, banReason: string): Promise<{ role: string | null; connections: number }>;
  /** Frees the address of a person the directory deactivated, so the directory can send a new person with it. */
  export async function releaseAddress(deps: ServerDeps, caller: Caller, userId: string): Promise<void>;
  ```
  Route `POST /api/admin/users/:userId/release-address`, beside the purge route, answering 204. `GET /api/admin/members`: each removed person gains `byDirectory: boolean`, true when their `banReason` is `DIRECTORY_BAN`. Audit type `directory.removed`, `subjectId` the user, `data` `{ role, connections, by: "directory" }`. Label: "Removed by the directory". Audit type `directory.refused`, `subjectId` the user, `data` `{ reason: "last-owner", by: "directory" }`. Label: "The directory was refused". Audit type `directory.released`, actor the administrator, `subjectId` the user, no `data`. Label: "Released an address". `FIELDS` in `Audit.tsx` gains `["connections", "apps"]` and `["reason", "why"]`.

Decisions:
- `endAccess`, in this order: update the `user` row (`banned: true`, `banReason`, `banExpires: null`), `deleteGrants(adapter, [{ field: "userId", value: userId }])`, delete the `teamMember` rows, set every `invitation` row whose `inviterId` is the person and whose status is `pending` to `canceled`, delete every `account` row of the person (D2: the `credential` one, which holds the password, and each provider's), delete the `member` row. It returns the role the row held and the count `deleteGrants` gave. It reads and writes through `adapter` alone. Task 6 adds the passkeys.
- `removeMember` gains the same invitation line. Today a removed administrator's pending invitations stay usable, because accepting one reads nothing about the inviter ("Checked for this plan").
- `identity.reconcileUser` throws when `scimStore()` is undefined, in both branches, before it writes anything. The plugin's transaction then rolls back.
- `identity.reconcileUser`, when `state.active` is false: if the user is already banned, return. Otherwise lock the organization row, then find whether they are the only owner (the `member` rows whose role holds `owner`, as `removeMember` counts them). The lock is an update of the `organization` row through `database` that sets `name` to the value it has. On PostgreSQL a second deactivation then waits for the first to commit and counts after it (inferred from PostgreSQL's row locks under read committed; not run, and the parallel test below settles it). Without it, two owners deactivated at once each count two, and both go.
- The only owner (call 15): add the id to `scimStore().refused` and throw `scimRefusal("BAD_REQUEST", "mutability", "The only owner cannot be deactivated. Make a second owner first.")`, before any write. The plugin's transaction rolls back, so the directory's record stays active and the lock is released. After `auth.handler` returns, whatever the status, `scimHandler` awaits `audit` for each id in `refused` with type `directory.refused`, `subjectId` the id and `data` `{ reason: "last-owner", by: "directory" }`, and logs `scim: the directory tried to deactivate the only owner and was refused`. The same throw serves PATCH, PUT and DELETE, which all end in this callback.
- Anyone else: call `endAccess` with `DIRECTORY_BAN`. Add the user to `scimStore().users`, push the `directory.removed` event, and call `keyBus.dropUser(userId)` last. The plugin then deletes the sessions in the same transaction, and each delete drops that session's key after the commit through the existing `session.delete.after` hook.
- Reactivation, in the active branch from Task 4: a ban whose reason is `DIRECTORY_BAN` is lifted (`banned: false`, `banReason: null`). The new `member` row's role is the default role, whatever the person held before. Teams, the password, the passkeys and the provider accounts are not restored (call 14).
- No hook on `user.update` is added (call 16), and there is no `directory.changed` row: no SCIM write changes a `user` row's email or name (Task 4's test).
- `releaseAddress` (call 39). The caller's `member` row must hold `owner` or `admin`, read as `targetOf` reads it, else `FORBIDDEN`. The target must be banned with `DIRECTORY_BAN` and have no `member` row, else `NOT_FOUND`. If they still have a `scimUser` row, send `DELETE /api/auth/scim/v2/Users/<that row's id>` through `scimHandler` with `config.scim.tokens[0]`, so the plugin removes its own rows and frees the `userName` it refuses to give twice. Then set `user.email` to `released-<userId>@released.invalid` and `emailVerified` to false, and audit `directory.released`. The notes stay until a purge. A later push of the old directory id still returns to the old account, under the placeholder address (the plugin's tombstone). **Spike first:** that the server's own DELETE through `scimHandler` runs the plugin's delete and leaves the banned person banned. If not, stop and report.
- `Members.tsx`, under "Removed members": a person whose `byDirectory` is true gets "Release the address", after a confirmation that says: "The directory can then send a new person with this address. This account keeps its notes until you delete them."
- **Spike first:** the first test below is the research's unrun spike, the removal through `createAuth` with the connector's tables on both engines. If on PostgreSQL the ban or the deletes are not rolled back with the plugin's transaction, stop and report: the design rests on one transaction.
- `deploy/IDENTITY.md`, "SCIM", third part, each line naming its test: what one deactivation ends; that Entra sends `active` false for an unassigned, deleted or blocked user (inferred from Microsoft's page, as the research records); reactivation and what it does not restore, the password and passkeys included; that the only owner is never deactivated, that two owners are advised, and what a refused deactivation looks like in the directory (the `detail` text above in Entra's provisioning log and in Okta's task list: inferred, not run, and whether each retries is not known); that a reused address is refused until an administrator releases it, and where; that the person's personal notes stay until an administrator purges them by hand, in Members, under "Removed".

Tests (`deprovision.test.ts`; `alice` is a `newMember` with a password whom a push has linked, an `editor` in team `red`, signed in, unlocked, with one app connected through `connect` of `testing/oauth.ts`):
- `one request ends everything`: `PATCH /Users/<id>` with Entra's body `{"schemas":["urn:ietf:params:scim:api:messages:2.0:PatchOp"],"Operations":[{"op":"Replace","path":"active","value":"False"}]}` answers 200. Then, with nothing in between: `GET /api/me` with her old cookie is 401; `kit.deps.unlock.has` for her session is false and `kit.keyBus.droppedUsers` holds her id; her refresh token at `/api/auth/oauth2/token` is refused with `invalid_grant`; a call to `/mcp` with her unexpired access token is refused, as `a removed member's unexpired token stops on the next call` in `connector/mount.test.ts` asserts for a removal; the user is banned with `banReason` `DIRECTORY_BAN`; she has no `member`, no `teamMember` and no `account` row; a password sign-in is refused and makes no session; one `directory.removed` row with `data` `{ role: "editor", connections: 1, by: "directory" }`; she is under `removed` in `GET /api/admin/members`; a pending `invitation` row made with the adapter, whose `inviterId` is hers, has status `canceled`; her `app.user_keys` row and her personal notes' rows are still there.
- `Okta's body does the same`: `{"op":"replace","value":{"active":false}}`.
- `a PUT with active false does the same`. `a DELETE does the same`: 204.
- `a deactivation that fails changes nothing`: with `kit.keyBus.dropUser` made to throw once, the PATCH answers 500; she is not banned, is still a member of team `red`, her cookie still works, her refresh token still works, her password still signs her in, `scimUser.active` is true, and there is no `directory.removed` row. The same PATCH again answers 200 and ends everything. Do not assert `unlock.has` is true after the failed request: `scimHandler` drops the keys of every touched person whatever the status (Task 3), so her unlocked key is gone though nothing else changed. Assert it is false.
- `the same deactivation twice writes one audit row`.
- `a removed member and a deprovisioned one are left alike`: for one of each, the tuple (banned, sessions, member rows, team rows, live refresh tokens, pending invitations they made, key held) is equal.
- `reactivation brings the person back with the default role, no teams and no credentials`: `active` true: not banned, role the default, `teamIdsOf` empty, her old cookie still 401, one `directory.added` row, still no `account` row, and her old password answers `INVALID_EMAIL_OR_PASSWORD`. Then `runSamlLogin` through the paired provider gives a session and exactly one `account` row.
- `reactivation does not undo an administrator's removal`: banned by `removeMember`, then `active` true: still banned, no `member` row.
- `the only owner is not deactivated`: the kit's one owner, linked as Task 4's test links one (signed in with NameID `n-owner`, pushed with that `externalId`), signed in and unlocked. The PATCH, the PUT with `active` false and the DELETE each answer 400 with `scimType` `mutability` and `detail` `The only owner cannot be deactivated. Make a second owner first.` After each: not banned, `orgRoleOf` `"owner"`, the cookie still 200 at `/api/me`, `unlock.has` true, `scimUser.active` true, no `directory.removed` row, one more `directory.refused` row with `data` `{ reason: "last-owner", by: "directory" }`, and the log holds `was refused`.
- `one of two owners is deactivated, and returns with the default role`: with a second owner, the same PATCH answers 200 and ends everything. Reactivated: `orgRoleOf` is the default role, not `"owner"`.
- `two owners deactivated at once leave one owner`: PostgreSQL only. Two owners, both linked, two PATCHes sent together with `Promise.all`: one answers 200 and one 400, and exactly one `member` row holds `owner`.
- `a reused address with another directory id is refused until it is released`: alice, pushed with `externalId` `a1`, is deactivated. A push of her address with another `userName` and `externalId` `b2` answers 409 with `scimType` `uniqueness`, and `countUsersWithEmail` stays 1. The same after a DELETE of her record. An editor's `POST /api/admin/users/<alice>/release-address` is refused. An administrator's answers 204 and leaves one `directory.released` row. Then the push with `b2` answers 201 with a new user id, alice's `user` row is still banned, and her `app.user_keys` row and her notes' rows are still there.
- `an address is released only for a person the directory deactivated`: for a member, and for a person an administrator removed, the route answers 404 and the address stays.
- `directory.spec.ts`, CI only: `an administrator releases a deactivated person's address`: gina, pushed in Task 4's test, is deactivated through SCIM. The administrator opens Members, uses "Release the address" on her row under "Removed members" and confirms: the row no longer shows her address.
- `a callback outside a SCIM request is refused`: `POST /api/auth/scim/v2/Users` with a valid token, sent to `kit.deps.auth.handler` directly and not through `scimHandler`, answers 500, and `countUsersWithEmail` is 0.

- [ ] **Step 1:** Write `one request ends everything` and `a deactivation that fails changes nothing`. Run on both engines. Expected: fail, she is still a member. Implement `endAccess` and the inactive branch until both pass on both engines. Record the spike.
- [ ] **Step 2:** Write the rest of the tests, the reactivation and owner branches and `releaseAddress`, running its spike first. Run.
- [ ] **Step 3:** Remove one behaviour at a time and see its test fail: `deleteGrants` in `endAccess`, the invitation line in `endAccess` and in `removeMember`, the `account` delete in `endAccess`, the `keyBus.dropUser` call, the only-owner throw, the organization lock (on PostgreSQL), step 2 of `identity.resolveUser`, the email change in `releaseAddress`, the throw for a missing store. Put each back.
- [ ] **Step 4:** Guide. Whole suite, typecheck, lint. Commit: "End a person's access in the one request that deactivates them". Open pull request 2.

### Task 6: Passkey sign-in on the server

**Files:**
- Create: `apps/server/src/auth/passkeys.ts`, `apps/server/src/auth/passkeys.test.ts`, `apps/server/src/testing/soft-authenticator.ts`
- Modify: `apps/server/package.json` and `pnpm-lock.yaml` (`@better-auth/passkey` `1.7.29`; dev `@levischuck/tiny-cbor`), `packages/core/src/config/config.ts`, `config.test.ts`, `packages/core/src/audit/audit.ts`, `apps/server/src/auth/auth.ts`, `apps/server/src/auth/membership.ts`, `apps/server/src/http/routes/admin.ts`, `apps/server/src/http/routes/me.ts`, `apps/server/src/http/routes/setup.ts`, `apps/server/src/http/app.test.ts`, `apps/server/src/auth/attempt-limits.test.ts`, `apps/server/src/auth/desktop.test.ts`, `apps/server/src/standalone.test.ts`, `apps/web/src/pages/Audit.tsx`, `deploy/compose.yaml`, `deploy/README.md`, `deploy/KUBERNETES.md`, `deploy/IDENTITY.md`, `deploy/chart/values.schema.json`, `check.mjs`, and every `Config` literal (`passkeys: false`)

**Interfaces:**
- Consumes: `endConnections` in `connector/grants.ts` as the model for `removePasskeys`; the `USER_CHANGES` branch of the after-hook, `onPasswordReset`, `signInMethod`, `disabledPaths`, `session` and the `mustChangePassword` additional field in `auth.ts`; `adminResetPassword`, `targetOf` and `endAccess` (Task 5) in `membership.ts`; `deps.mail`, which is undefined without SMTP; the software authenticator in `docs/superpowers/research/phase-4/scripts/identity/p4-passkey.mjs:33-57`, to port.
- Produces:
  - Setting `AUTH_PASSKEYS`, `true` or `false`, default `false`. `Config.passkeys: boolean`.
  - In `passkeys.ts`:
    ```ts
    export const PASSKEY_PATHS: readonly string[]; // the plugin's seven, each starting "/passkey/"
    export function passkeyOptions(config: MigrationConfig): PasskeyOptions;
    /** Deletes the person's passkeys, audited when any went. Returns how many. */
    export async function removePasskeys(deps: Pick<ServerDeps, "auth" | "audit">, userId: string, by: "password" | "reset" | "admin", actorId: string): Promise<number>;
    ```
  - In `membership.ts`: `export async function adminRemovePasskeys(deps: ServerDeps, caller: Caller, userId: string): Promise<{ passkeys: number }>`. Route `DELETE /api/admin/users/:userId/passkeys`, beside the reset route, answering 200 with that object.
  - A `user` additional field `passkeysRemoved`, a boolean, default false, `input: false`, declared as `mustChangePassword` is. `GET /api/me` gains `passkeysRemoved: boolean`.
  - `softAuthenticator(rpId: string): { register(challenge: string, origin: string): object; assert(challenge: string, origin: string, opts?: { userVerified?: boolean }): object }` in `testing/soft-authenticator.ts`.
  - `GET /api/sign-in-options` gains `passkey: boolean`.
  - Audit types `passkey.added` (actor the person) and `passkey.removed` (`data` `{ by: "self" | "password" | "reset" | "admin", passkeys: number }`, actor whoever removed them). Labels: "Added a passkey", "Removed a passkey". The key is `passkeys`, not `count`, because `Audit.tsx` labels `count` "files" (read, `Audit.tsx:47`). `FIELDS` gains `["passkeys", "passkeys"]`. `["by", "by"]` is there from Task 4.

Decisions:
- The plugin is always in the list (call 18). With `config.passkeys` false, `disabledPaths` gains all of `PASSKEY_PATHS`.
- `passkeyOptions` returns `rpName: "AIOS"`, `origin: new URL(config.publicUrl).origin`, `authenticatorSelection: { residentKey: "required", userVerification: "required" }`. No `rpID`, so it is `PUBLIC_URL`'s host. No attestation.
- `session.freshAge: 600` (call 25).
- `signInMethod`: `/passkey/verify-authentication` gives `{ method: "passkey" }`.
- The after-hook audits `passkey.added` on a successful `/passkey/verify-registration` and `passkey.removed` with `{ by: "self", passkeys: 1 }` on a successful `/passkey/delete-passkey`.
- `removePasskeys` is called beside every `endConnections(..., "password", ...)` and `(..., "reset", ...)` call: in `onPasswordReset`, in the `/change-password` branch, and in `adminResetPassword`. An administrator's removal of a member does not delete passkeys: the ban already refuses them. A directory deactivation does (D2, call 14): `endAccess` gains the delete of the person's `passkey` rows, beside its `account` delete.
- `adminRemovePasskeys` (D4, call 26): `targetOf(deps, caller, userId)` first, so an administrator is `FORBIDDEN` for an owner's or an administrator's and anyone is `NOT_FOUND` for a non-member. Then `FORBIDDEN` when `userId` is the caller's. Then `removePasskeys(deps, userId, "admin", caller.actor.userId)`. When any went: set the person's `passkeysRemoved` to true, and when `deps.mail` is set send to their address the subject "Your passkeys were removed" and the text "An administrator removed the passkeys on your AIOS account at <PUBLIC_URL>. Sign in another way and add one again. If you did not expect this, ask an owner." A mail that fails is logged and not thrown: the removal stands. Sessions are not ended: removing the member is the tool for that.
- The after-hook sets `passkeysRemoved` to false on a successful `/passkey/verify-registration`. "Told in the app" is Task 7's notice, read from `/api/me`. A flag on the `user` row is used because a plain member can read no audit row about themselves ("Checked for this plan").
- No `rateLimit.customRules` entry and no `WRONG_PASSWORD` entry (call 27). Add one comment line at `WRONG_PASSWORD` saying the passkey paths check no password.
- A person held for a password change who signs in with a passkey gets a session and is still held by `sessionGate`, which is unchanged.
- **Spike first:** an app's authorize request through a passkey sign-in. Send `oauth_query` in the body of `/passkey/verify-authentication`. Expected: the answer carries a `url` to `/consent?`, as `/sign-in/email` does. If the plugin's body check refuses or drops the field so nothing is kept, the web UI (Task 7) instead posts `/api/auth/oauth2/continue` with `{ postLogin: true, oauth_query }` after the sign-in. Record which, for Task 7.
- `compose.yaml` passes `AUTH_PASSKEYS: ${AUTH_PASSKEYS:-}`. The chart's `env` accepts `AUTH_PASSKEYS`, and `deploy/KUBERNETES.md` lists it. `deploy/README.md` gets the table row.
- `deploy/IDENTITY.md`, "Passkeys": the switch; that a passkey signs in without the identity provider, so an organization that relies on its provider's rules leaves it off; that a passkey is bound to `PUBLIC_URL`'s host and changing the host makes every passkey useless (the WebAuthn rule, not run); what removes passkeys, a directory deactivation included; that a passkey never unlocks a personal space; that the desktop app's own window offers none and connect mode signs in in the browser; that a lost passkey is removed by signing in another way and removing it on the Passkeys page, or by an administrator in Members (an owner, for an owner's or an administrator's), that the person is told, and that the passkey stays on their device, where it no longer works; that a passkey on a lost device still needs that device's own unlock.

Tests (`passkeys.test.ts`, kit with `config.passkeys: true`; `RP` is `localhost`, the origin `http://localhost:8787`):
- `with passkeys off every passkey path answers 404, and sign-in options say so`: a default kit: each of `PASSKEY_PATHS` is 404 and `passkey` is `false`.
- `a signed-in person registers a passkey and signs in with it`: options, `register`, verify 200; sign out; options, `assert`, verify 200 with a session cookie; `GET /api/me` 200; one `passkey.added` row; the `sign-in` row has `data` `{ method: "passkey" }`.
- `registering without a session is refused`: 401.
- `registering needs a sign-in from the last ten minutes`: with the session row's `createdAt` set 11 minutes back, the options call answers 403 `SESSION_NOT_FRESH`.
- `a passkey that did not verify the user is refused`: `assert(..., { userVerified: false })` answers 400 `AUTHENTICATION_FAILED`, no session.
- `a ceremony from a provider's origin is refused though that origin is trusted`: a kit whose OpenID Connect issuer is `https://idp.example.com`; an assertion with that origin and an `Origin` header to match gets no session.
- `a banned person's passkey is refused`: after `removeMember`, `BANNED_USER`.
- `a deprovisioned person's passkey is gone and stays gone`: with `config.scim` set, after a SCIM deactivation the person has no `passkey` row. After `active` true, an assertion with the old passkey answers 401 `PASSKEY_NOT_FOUND` and makes no session.
- `an administrator removes a member's passkeys, and the member is told`: a member who signs in only through a provider and has no password account, with one passkey, in a kit with mail: the route answers 200 `{ passkeys: 1 }`; she has no `passkey` row; one `passkey.removed` row with `data` `{ by: "admin", passkeys: 1 }` and the administrator as actor; her `GET /api/me` has `passkeysRemoved: true`; one mail went to her address with the subject above; her session still works. After she registers a passkey again, `passkeysRemoved` is false.
- `only an owner removes an owner's or an administrator's passkeys`: an administrator gets 403 for an owner's and for another administrator's, and the rows stay. An owner gets 200 for an administrator's.
- `nobody uses the administrator's route on their own passkeys`: an owner and an administrator each get 403 for their own id, and the row stays.
- `an editor and a member cannot remove anyone's passkeys`: each is refused, and the row stays.
- `a removal with nothing to remove tells nobody`: 200 `{ passkeys: 0 }`, no audit row, no mail, `passkeysRemoved` false.
- `a held person who signs in with a passkey is still held`: with `mustChangePassword` set on the row, the sign-in is 200 and `GET /api/notes` is 403 `PASSWORD_CHANGE_REQUIRED`.
- `changing the password removes the passkeys`, `a reset by mail removes them`, `an administrator's reset removes them`: afterwards no `passkey` row for the person and one `passkey.removed` row with `data` `{ by: "password", passkeys: 1 }` (or `"reset"`).
- `a person removes their own passkey and cannot remove another's`: 200 and a `passkey.removed` row with `data` `{ by: "self", passkeys: 1 }`; the other's id is refused and its row stays.
- `a passkey sign-in continues an app's authorize request`: as the spike settled.
- `the auth migrations run on a database that already holds phase 3 data` (plugin `passkey` filtered out first; the table `passkey` appears, the user stays; the first auth is also built without the `passkeysRemoved` field, and afterwards `auth."user"` has the column, false for that user) and `aios_app cannot read passkeys`.
- `attempt-limits.test.ts`: `four passkey sign-in starts in 10 seconds from one address are not rate limited`.
- `desktop.test.ts`: `a passkey sign-in that carries the desktop query is refused` with `DESKTOP_APPROVAL_REQUIRED`. The existing walk `every open Better Auth path but the approval and the exchange refuses the desktop query` runs with passkeys on.
- `standalone.test.ts`: `standalone has no passkey paths`: `/api/auth/passkey/generate-authenticate-options` answers 404.
- `app.test.ts`: the `/api/sign-in-options` shape gains `passkey: false`.
- `check.mjs`: `AUTH_PASSKEYS is an accepted env name`: `--set-string env.AUTH_PASSKEYS=true` renders, and both containers have it.

- [ ] **Step 1:** `git switch -c phase-4-identity-passkeys main`, after pull request 2 has merged. Add the packages. Port the authenticator. Write the tests. Run. Expected: fail, `Config` has no `passkeys`.
- [ ] **Step 2:** Implement. Run on both engines. Run the spike and record it.
- [ ] **Step 3:** Remove one at a time and see the test fail: `userVerification: "required"`, `origin`, `freshAge`, each `removePasskeys` call, the `disabledPaths` lines, the `passkey` delete in `endAccess`, the `targetOf` call and the self check in `adminRemovePasskeys`, the `passkeysRemoved` write. Put each back.
- [ ] **Step 4:** Compose render, chart check, guide. Whole suite, typecheck, lint. Commit: "Add passkey sign-in behind a deploy-time switch".

### Task 7: Passkeys in the web UI

**Files:**
- Create: `apps/web/src/pages/Passkeys.tsx`, `apps/web/src/passkey.ts`, `apps/web/src/passkey.test.ts`, `apps/web/e2e/passkey.spec.ts`
- Modify: `apps/web/package.json` and `pnpm-lock.yaml` (`@simplewebauthn/browser`, exact), `apps/web/src/pages/SignIn.tsx`, `apps/web/src/main.tsx`, `apps/web/src/pages/Shell.tsx`, `apps/web/src/pages/Members.tsx`, `apps/web/e2e/global-setup.ts` (`AUTH_PASSKEYS: "true"` in `BASE_ENV`), `deploy/IDENTITY.md`

**Interfaces:**
- Consumes: `/api/sign-in-options` with `passkey` (Task 6); `DELETE /api/admin/users/:userId/passkeys` and `passkeysRemoved` on `/api/me` (Task 6); the notice in `PersonalNotes.tsx` (`<aside className="notice">`) and the confirm-then-notice idiom of `Members.tsx` as models; the plugin's paths: `GET /api/auth/passkey/generate-register-options`, `POST /api/auth/passkey/verify-registration` with `{ response, name }`, `GET /api/auth/passkey/generate-authenticate-options`, `POST /api/auth/passkey/verify-authentication` with `{ response }`, `GET /api/auth/passkey/list-user-passkeys`, `POST /api/auth/passkey/delete-passkey` with `{ id }`; how Task 6's spike says an authorize request continues; `api`, `post`, `ApiError` in `api/client.ts`; `Connections.tsx` as the model page.
- Produces, in `passkey.ts`:
  ```ts
  /** Whether this window can run a passkey ceremony. The desktop app's window, on app://, cannot. */
  export const passkeysWork = (protocol: string, hasApi: boolean): boolean => protocol !== "app:" && hasApi;
  export async function signInWithPasskey(oauthQuery?: string): Promise<{ url?: string }>;
  export async function addPasskey(name: string): Promise<void>;
  ```

Decisions:
- `SignIn.tsx` shows "Sign in with a passkey" when `options.passkey` and `passkeysWork(location.protocol, "PublicKeyCredential" in window)`. After it, the page goes where a password sign-in goes: the returned `url`, the approval page for a desktop request, else `/`. A ceremony the person cancels shows nothing. `BANNED_USER` shows the sentence the password form shows.
- `/passkeys` is a page for every member, linked beside "Connected apps" only when `/api/sign-in-options` says passkeys are on and `passkeysWork`. It lists each passkey's name and date, adds one after asking for a name, and removes one after a confirmation. `SESSION_NOT_FRESH` shows "Sign in again to add a passkey." with a link to `/sign-in`.
- `Members.tsx`, when the sign-in options say passkeys are on: each member's row but the viewer's own gets "Remove passkeys", after the confirmation "Remove <name>'s passkeys? They are told, and can add one again after signing in another way." The answer shows as the page's notice: "Removed <n> passkeys." or "<name> has no passkeys." A 403 shows "Only an owner can do this for an owner or an administrator."
- `Shell.tsx`, on every page while `me.passkeysRemoved` is true: `<aside className="notice">` with "An administrator removed your passkeys. You can add one again on the Passkeys page." and a link to `/passkeys`. It goes when the person adds one (Task 6).
- The browser test uses Chromium's virtual authenticator through a CDP session: `WebAuthn.enable`, then `WebAuthn.addVirtualAuthenticator` with a `ctap2`, `internal` authenticator that has resident keys and verifies the user. Written from memory of the protocol, not verified: the first run settles the option names.
- `deploy/IDENTITY.md`: "tested in Chromium with a virtual authenticator. Safari, Firefox and a real authenticator: not run."

Tests:
- `passkey.test.ts`: `the desktop window offers no passkey` (`passkeysWork("app:", true)` is false). `a browser without the API offers none` (`("https:", false)` false). `a browser with it does` (`("https:", true)` true).
- `passkey.spec.ts`: `a person adds a passkey, signs out and signs in with it`: ends on `/` with the navigation visible. `a removed passkey no longer signs in`: the page shows the sign-in error and stays on `/sign-in`. `a desktop sign-in with a passkey reaches the approval page`. `an administrator removes a member's passkeys and the member is told`: the member adds a passkey; the administrator uses "Remove passkeys" on her row in Members and sees "Removed 1 passkeys."; her passkey no longer signs in; after she signs in with her password every page shows the notice, and it is gone once she adds a passkey again. `the passkeys page has no accessibility violations`.

- [ ] **Step 1:** Write `passkey.ts`, its test and the pages. `pnpm --filter @aios/web test` passes.
- [ ] **Step 2:** Write the browser tests. Run them locally on PGlite (`pnpm --filter @aios/web e2e passkey`): they need no Keycloak. Expected: pass.
- [ ] **Step 3:** Break once: make `signInWithPasskey` skip the verify call. Expected: the first browser test fails. Put it back.
- [ ] **Step 4:** Guide. Whole suite, typecheck, lint. Commit: "Add passkeys to the sign-in page and a page to manage them". Open pull request 3.

### Task 8: Stored providers on the server

**Files:**
- Create: `apps/server/src/auth/providers.ts`, `apps/server/src/auth/providers.test.ts`, `apps/server/src/http/routes/providers.ts`
- Modify: `apps/server/src/auth/sso-rules.ts`, `apps/server/src/auth/sso.test.ts` (its call of `publicProviders`), `apps/server/src/auth/auth.ts`, `apps/server/src/http/session.ts`, `apps/server/src/http/app.ts`, `apps/server/src/http/routes/setup.ts`, `apps/server/src/main.ts`, `apps/server/src/connector/grants.ts` (`by` gains `"provider"`), `apps/server/src/auth/passkeys.ts` (`removePasskeys`'s `by` gains `"provider"`, and so does `passkey.removed`'s), `apps/server/src/auth/membership.ts` (export the type `Caller`, which is module-private today: read, `membership.ts:13`), `packages/core/src/audit/audit.ts`, `apps/web/src/pages/Audit.tsx`, `deploy/IDENTITY.md`

**Interfaces:**
- Consumes: `parseSamlProvider`, `SamlProvider`, `JoinRule` (Task 1); `samlConfigOf`, `samlEntityId`, `samlAcsUrl`, `publicProviders`, the one map of `JoinRule` (Task 1); `type Caller = { actor: Actor; headers: Headers }`, exported from `membership.ts` by this task; `ConfigError.fields` (Task 1); `removePasskeys` (Task 6); `requireFreshSession`, `requireAdmin`; `endConnections`; `runSamlLogin` and `MockSaml`; the plugin's `auth.api.registerSSOProvider`, `updateSSOProvider`, `deleteSSOProvider`.
- Produces:
  - `export const requireOwner: MiddlewareHandler<AppEnv>` in `session.ts`: after a member gate, anyone but an owner is answered 404, as `requireAdmin` answers.
  - In `providers.ts`:
    ```ts
    export type ProviderView = { id: string; label: string; kind: "oidc" | "saml"; source: "deployment" | "stored"; domains: string[];
      join: "auto" | "invite"; defaultRole: "member" | "editor"; invalid?: true; entityId?: string; ssoUrl?: string; certificateExpires?: string[];
      ours?: { entityId: string; acsUrl: string; metadataUrl: string } };
    export class ProviderError extends Error { constructor(readonly code: "INVALID" | "ID_TAKEN" | "NOT_FOUND" | "IN_USE", readonly field?: string) }
    export function listProviders(deps: ServerDeps): Promise<ProviderView[]>;
    export function addProvider(deps: ServerDeps, caller: Caller, input: unknown): Promise<ProviderView>;
    export function changeProvider(deps: ServerDeps, caller: Caller, id: string, input: unknown): Promise<ProviderView>;
    export function removeProvider(deps: ServerDeps, caller: Caller, id: string): Promise<void>;
    /** Throws ConfigError when a stored provider's id is also a deploy-time one. */
    export function assertNoShadowedProviders(deps: Pick<ServerDeps, "auth" | "config">): Promise<void>;
    ```
  - Routes, all behind `requireFreshSession` and `requireOwner`: `GET /api/admin/providers` (also returns `scim: { on: boolean; address: string; providerId?: string }` and `passkeys: boolean`, never a token), `POST /api/admin/providers`, `PUT /api/admin/providers/:id`, `DELETE /api/admin/providers/:id`.
  - `publicProviders(deps): Promise<{ id: string; label: string }[]>`, now reading stored providers too.
  - Audit types `provider.added`, `provider.changed`, `provider.removed`, actor the owner, `data` `{ providerId }`. A change adds `fields`, the changed input field names joined with `,`, and when a certificate changed `fingerprints`, the SHA-256 fingerprints (`X509Certificate.fingerprint256`) of the certificates now accepted, joined with `,`. A removal adds `accounts: <how many people had signed in through it>`. Labels: "Added an identity provider", "Changed an identity provider", "Removed an identity provider". `FIELDS` in `Audit.tsx` gains `["fingerprints", "certificates"]` and `["accounts", "people"]`. `providerId` and `fields` are shown already.

Decisions:
- A stored provider is SAML (call 19). Its input is one `AUTH_SAML_PROVIDERS` entry and passes `parseSamlProvider`, so an owner's input meets every check a deployment's does. A `ConfigError` becomes `ProviderError("INVALID", error.fields[0])`. `addProvider` calls `registerSSOProvider` with `issuer: samlEntityId(publicUrl, id)` at the top level of the body and `samlConfig: samlConfigOf(...)`. The body schema needs that top-level `issuer` and drops one inside `samlConfig` ("Checked for this plan"). `changeProvider` never sends `issuer`: the plugin treats a changed one as a change of identity.
- The row: `providerId` the id, `domain` the domains joined with `,`, `organizationId` the one organization, `samlConfig` what `samlConfigOf` returns, and three columns declared in `schema.ssoProvider.additionalFields`: `label`, `joinRule`, `defaultRole`, each a string, not required. A stored provider is always trusted, so there is no column for it (the planning script declared a fourth, `trusted`, which is not built). Both rule columns are checked on every read: a row whose `joinRule` is not `auto` or `invite`, or whose `defaultRole` is not `member` or `editor`, is no provider. A sign-in through it is `UNKNOWN_PROVIDER`, `publicProviders` leaves it out, and `listProviders` gives it `invalid: true`, with `join` `invite` and `defaultRole` `member`, so the owner can see and remove it. A missing value is refused the same way. A row is written to by anyone with the database, and `owner` in that column must not become a role.
- `providersLimit` becomes a function: 20 when the user's `member` row holds `owner`, else 0.
- `disabledPaths` gains the seven provider paths of "Checked for this plan".
- `resolveUser`, `provisionUser` and `publicProviders` find a rule in the deploy-time map first, then in the `ssoProvider` row. Inside `resolveUser` the row is read with the supplied `database`.
- `main.ts` calls `assertNoShadowedProviders` after `buildDeps`. The message is `Provider id "<id>" is set by the deployment and is also stored. Rename the deployment's.`
- `certificateExpires` is each certificate's `validTo`, read with `X509Certificate`. `ours` is set for every SAML provider.
- `changeProvider` may change the label, the domains, the join rule, the default role, the attributes, the sign-in URL and the certificates. The plugin refuses a changed entity ID while anyone is linked: that answer becomes `ProviderError("IN_USE")`, HTTP 409.
- `removeProvider`, in this order (call 22): read the user ids that have an `account` through it. For each of those users but the caller: `internalAdapter.deleteUserSessions`, `endConnections(deps, userId, "provider", caller.actor.userId)` and `removePasskeys(deps, userId, "provider", caller.actor.userId)`. For the caller: delete every session of theirs but `caller.actor.sessionId`. Then delete the provider through the plugin, which deletes those accounts. Audit last. A failure before the last step leaves the provider and its accounts in place, so the removal can be run again. After Task 1's rule, a person left with no account is linked again by a later trusted provider on their domain.
- **Spike first,** recorded before any other step. Three questions on a bare instance and then through `createAuth`:
  1. Do the three extra columns go in through `registerSSOProvider`'s body and come back on the row? Read at `sso:3334` that they are parsed. If they do not arrive, write them with one `adapter.update` straight after the register, and keep the "missing means invite" rule above.
  2. Does a store of our own `AsyncLocalStorage`, set around the `updateSSOProvider` and `deleteSSOProvider` calls, reach `guardProviderMutation`, and does a throw there answer 409 `SSO_PROVIDER_MUTATION_REJECTED` with the row unchanged? If yes, add the guard: it throws unless the store says an owner's route is calling. If no, add no guard, and the tests below on the closed paths are the only second layer.
  3. With one account linked, does an update that replaces only the certificate succeed, and one that changes the entity ID answer 409? Read at `sso:2376-2427`. If the certificate change is refused too, `changeProvider` refuses certificates with `IN_USE`, and the guide says a certificate is rotated by adding a second provider. Report it: Review Focus 4 then holds for deploy-time providers only.
- `deploy/IDENTITY.md`, "Providers in the UI": only an owner; SAML only and why; that a stored provider is in the database and its backups, and holds no secret; that a deploy-time provider wins and a clash stops the server; what a removal does, passkeys included; that a certificate past its date is marked "expired" on the page and is not refused by our check (read in Task 1's parser; whether `samlify` refuses one was not run).

Tests (`providers.test.ts`):
- `an owner adds a SAML provider and people sign in through it`: 201; `GET /api/sign-in-options` lists it; `runSamlLogin` through it gives a member with the stored default role; one `provider.added` row whose `data` is `{ providerId }` and holds no certificate. The stored row's `issuer` and its `samlConfig.issuer` are both `samlEntityId(publicUrl, id)`.
- `an administrator, an editor and a member are told the routes are not there`: each of the four routes answers 404 for each role.
- `the plugin's own provider paths are closed`: each of the seven answers 404 with an owner's cookie.
- `an administrator cannot register through the plugin even server-side`: `auth.api.registerSSOProvider` with an admin's headers rejects with 403.
- `a stored provider's rule is the one it was saved with`: saved with `join: "invite"`, an uninvited person gets `INVITATION_REQUIRED`.
- `a deploy-time id cannot be stored`: 409 `ID_TAKEN`.
- `a bad certificate is refused with its field`: 400, `field` `certificate`.
- `the certificate can be replaced while people are linked`: after one sign-in, a `PUT` with `otherCertificate`: 200, a response signed by the other key signs the same person in, and the `provider.changed` row has `fields` `"certificate"` and `fingerprints` equal to that certificate's `fingerprint256`.
- `a stored rule the server did not write is refused`: with the row's `defaultRole` set to `owner` through the adapter, a sign-in through it is `UNKNOWN_PROVIDER`, no `member` row is made, and the sign-in options leave it out. The same with `joinRule` set to `anyone`.
- `the entity ID cannot change while people are linked`: 409 `IN_USE`.
- `removing a provider signs its people out and keeps the owner in`: two people signed in through it, one of them the owner who removes it: the other's cookie is 401, their refresh token is refused and they have no `passkey` row; the owner's cookie still works and a second session of the owner's answers 401; the `provider.removed` row has `accounts: 2`; the sign-in options no longer list it. `a removal that fails leaves the provider`: with `deleteSSOProvider` made to throw once, the route answers 500, the `ssoProvider` row and both `account` rows are still there, and a second `DELETE` answers 200.
- `a person whose provider was removed signs in through its replacement`: a new stored provider on the same domain links them: `countUsersWithEmail` 1.
- `the server refuses to start with a stored id the deployment also sets`: `assertNoShadowedProviders` rejects with the message above.
- `the auth migrations add the provider columns to a database that holds data`: migrate first with an auth whose single sign-on plugin declares no extra columns, add a user, then `migrateAll`. The first auth is built as `phase1Auth` is in `connector/provider.test.ts:26-40`, with a `map` in place of the `filter`: `plugins: options.plugins.map((p) => (p.id === "sso" ? sso({ providersLimit: 0 }) : p))`, a bare `sso` from `@better-auth/sso` with no `schema` option. Filtering the plugin out is not the recipe: it removes the whole `ssoProvider` table, and the test would then pass on a table being created, not on columns being added to one that exists. Expected: resolves, `auth."ssoProvider"` has `label`, `joinRule` and `defaultRole`, the user is still there.

- [ ] **Step 1:** `git switch -c phase-4-identity-providers main`. Run the spike. Record its three answers and apply the decision each leads to.
- [ ] **Step 2:** Write the tests. Run. Expected: fail, the routes answer 404 for an owner too.
- [ ] **Step 3:** Implement. Run on both engines.
- [ ] **Step 4:** Remove one at a time and see the test fail: `requireOwner`, the seven `disabledPaths` lines, the owner test in `providersLimit`, the session deletes and the `removePasskeys` call in `removeProvider`, the check of the two rule columns. Put each back.
- [ ] **Step 5:** Guide. Whole suite, typecheck, lint. Commit: "Let an owner store SAML providers".

### Task 9: The identity page

**Files:**
- Create: `apps/web/src/pages/Identity.tsx`, `apps/web/e2e/identity.spec.ts`
- Modify: `apps/web/src/main.tsx`, `apps/web/src/pages/Shell.tsx`, `apps/web/e2e/keycloak/aios-realm.json`, `apps/web/e2e/global-setup.ts`, `deploy/IDENTITY.md`

**Interfaces:**
- Consumes: the four routes and `ProviderView` (Task 8); `Me.orgRole` in `Shell.tsx`; `Members.tsx` for the page's form and list idioms; the realm's SAML client block as Task 2 settled it; `keycloakSaml` (Task 2) for the three values the test types into the form; `keycloakLogin` in `sso.spec.ts`; the seeded owner of `apps/web/e2e/seed.ts` (add the owner to what the seed hands the tests if only the administrator is there).
- Produces: page `/identity`, linked as "Identity" in the administration group for an owner only. A second realm client, `http://localhost:8787/saml/kc-ui`, and realm user `finn@ui.example.com`.

Decisions:
- The page has three parts. "Sign-in methods": whether passwords and passkeys are on, each "set by the deployment". "Provisioning": whether SCIM is on, its address and its paired provider, never a token. "Identity providers": every provider, deploy-time ones marked "set by the deployment" with no controls, stored ones with Change and Remove.
- The add form has the fields of one `AUTH_SAML_PROVIDERS` entry, with the certificate as a text area, and a required checkbox whose label is: "Whoever controls this provider can sign in as anyone with an address in these domains." Once saved, the page shows the three values to give the provider: our entity ID, our ACS address and our metadata address.
- A provider's certificate dates are shown, and one already past is marked "expired".
- Remove asks first, saying how it differs from other removals: "Everyone who signed in through this provider is signed out, their connected apps are disconnected and their passkeys are removed. You stay signed in here, and are signed out everywhere else."
- A refusal shows the server's field: `certificate` reads "That is not a certificate. Paste the PEM text, from BEGIN CERTIFICATE to END CERTIFICATE."
- Anyone but an owner who opens `/identity` sees the not-found page, as Members does for a member.

Tests (`identity.spec.ts`, skipped without `E2E_OIDC_ISSUER`):
- `an owner adds Keycloak as a SAML provider and a person signs in through it`: the owner fills the form for `kc-ui`, label `Keycloak UI`, domain `ui.example.com`, auto-join; the sign-in page then shows "Sign in with Keycloak UI"; `finn` signs in there and `/api/me` gives `finn@ui.example.com` and `orgRole` `member`.
- `the owner removes it and the button is gone`.
- `an administrator has no Identity link and gets the not-found page`.
- `the identity page has no accessibility violations`.

- [ ] **Step 1:** Write the page and the tests. Push. Read job `browser`.
- [ ] **Step 2:** Fix until the four pass. Record the run id.
- [ ] **Step 3:** Push one commit that leaves `trusted` out of the page's request. Expected: the first test fails at the save, the page showing the refusal for the field `trusted`. Record the failing run id. Put it back.
- [ ] **Step 4:** Guide: mark what these tests show. Whole suite, typecheck, lint. Commit: "Add the owner's identity page".

### Task 10: The record, and what was not run

**Files:**
- Modify: `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md` ("Phases" paragraph, "### Sign-in and membership", "Open and unverified"), `docs/superpowers/plans/completed/phase-4-hardening.skeleton.md`, `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, `deploy/IDENTITY.md`, `README.md` (one line), this plan (a "Revision after building" section)

**Interfaces:**
- Consumes: every task's spike results, run ids and the names of the tests the guide cites.

Decisions:
- The spec's "Phases" paragraph says the identity plan was built and names `one request ends everything` in `apps/server/src/auth/deprovision.test.ts` as the proof of the skeleton's line. "### Sign-in and membership" says what a deployment and an owner can each configure, and that a directory's deactivation runs the same revocation as a removal. The sentence that a provider's users "still need an invitation" gains call 32's condition: the invited address is in the provider's domains or verified by it. The four rows of 2026-12-02 are in the table already. The sentences they overtake are rewritten here: that a provider's users join by its join rule (D3 at the paired provider), "Account linking" (call 37 for owners and administrators) and "Leaving" (the last owner, and what a directory deactivation removes). The SCIM row is changed only as the owner answers call 33. "Open and unverified" gains the list below.
- The skeleton's Identity block is marked built, with this plan's path, and its done-when line is marked met, naming the test and the CI run.
- `deploy/IDENTITY.md` ends with "What was run, and what was not". Run: the server tests by name, Keycloak 26.8 in CI for SAML sign-in, Chromium's virtual authenticator for passkeys. Not run, each with the steps to run it by hand:
  - **Entra.** A test tenant, a non-gallery application and a public `https` address for the server. SAML sign-in; SCIM with "provision on demand"; block the user and note what arrives and when; whether "Test Connection" passes with a token that cannot write groups; `objectId` as both the NameID and `externalId`, and an owner linked that way; what the provisioning log shows, and whether Entra retries, when the only owner's deactivation and a reused address are refused; how long a newly assigned person waits. This is the owner's to run or to ask for.
  - **Okta, Google Workspace, Authentik.** Okta's request bodies in the tests are from memory.
  - **A first SCIM sync of hundreds of people on PostgreSQL.**
  - **Passkeys in Safari and Firefox, with a platform authenticator, behind the proxy.**
  - **SAML or a passkey from the desktop app's connect mode,** end to end.
  - **Signed requests, encrypted assertions, single logout.** Not built.
- The research record gains "Identity plan: results" with every spike and run id.

- [ ] **Step 1:** Write the record changes and the guide's last section. Whole suite, typecheck, lint, `check.mjs`.
- [ ] **Step 2:** Two reviewers read the four pull requests' sum: one for security (the join rule, the SCIM transaction, the closed paths, what reaches a log), one for whether an administrator could follow `deploy/IDENTITY.md`. Check each finding against the code or a run before folding it in.
- [ ] **Step 3:** Commit: "Record the identity plan's build and what was not run". Open pull request 4.

## Left out, on purpose

- **SCIM groups as teams.** The skeleton asks for users created and deactivated. Mapping groups to teams is a later design.
- **Tokens made in the UI.** See call 8. The plugin's stored tokens need a new secret, three more tables and an expiry on every token.
- **OpenID Connect providers in the UI.** See call 19.
- **A second directory, or a directory paired with a stored provider.**
- **Sign-in started at the identity provider, single logout, signed requests, encrypted assertions.** Each is off. Single logout would also need a change to the content security policy (read in `identity.md`).
- **Domain verification by DNS.** One organization per deployment, and an owner we already trust.
- **Passkey unlock of the personal space.** The spec keeps the passphrase. Nothing here derives a key from a passkey.
- **Passkeys in the desktop window and in standalone.** See call 28.
- **Signing a person out when an administrator removes their passkeys.** D4 removes passkeys. Removing the member ends sessions.
- **Linking an owner to a provider while they are signed in, with no address match.** It would close call 37's limit. The single sign-on plugin has no endpoint for it (read: the `/sso/*` paths of `sso:` 1.7.29, lines 2215 to 4398).
- **Following a directory's change of a name or an address.** See call 38.
- **Purge freeing an address.** Release does (call 39), and purge stays as the owner decided.
- **Restoring teams, a role or credentials on reactivation.** See calls 14 and 15.
- **Ending a live assistant sandbox, an Automation key or schedules on deactivation.** Phases 5 and 6. `endAccess` is where they go.
- **A retention period for a deprovisioned person's notes.** The owner decided purge stays by hand.

## Not verified when this plan was written

- Anything through `createAuth`, its hooks and PostgreSQL. Every run was a bare Better Auth on PGlite. Tasks 1, 3, 5 and 6 run each fact through the server on both engines first.
- That a SCIM request with a bearer token passes the session gate and Better Auth's own checks when it comes through `app.ts`. Task 3, the test `a create through the app makes a user`.
- That an after-hook can replace the `location` of a refused SAML response. It is the technique of the `/oauth2/authorize` branch. Task 1.
- That an app's authorize request continues through a SAML sign-in, and through a passkey sign-in. Tasks 1 and 6, each a spike with its fallback.
- Keycloak as a SAML provider: its client attributes, its NameID, its signature. Task 2.
- That `acquireActiveSCIMUserLink` serializes a sign-in against a deactivation. Its description says so. It ran here with no concurrency.
- That the plugin accepts two certificates. Read in its types. Task 1, the test `a second certificate is accepted`.
- Stored providers: the extra columns through the register call, the guard, a certificate change with linked accounts. Task 8's spike.
- Chromium's virtual authenticator options. Task 7.
- What Entra and Okta send, beyond the bodies the research ran against the plugin. Entra's are from Microsoft's pages as the research read them. Okta's are from memory. Whether Entra's "Test Connection" passes with our scopes. Task 10 lists the run by hand.
- That a host change orphans passkeys. It is the WebAuthn rule.
- That the upgrade of a PostgreSQL database that holds data adds the new tables. The statements passed `EXPECTED` on PGlite. Tasks 3, 6 and 8 each run the upgrade test on both engines.

From the review of 2026-12-02, each unconfirmed and not run:

- That an update of the `organization` row makes a second deactivation wait, so two owners deactivated at once leave one marked. Task 5, `two owners deactivated at once leave one owner`, on PostgreSQL.
- That a cross-site form cannot sign a browser in as someone else. The ACS skips the state cookie check (read, `sso:2664`), so what stops it is the request record alone. Task 1, `a response nobody asked for is refused`. If a response whose request was started in another browser is accepted, stop and report.
- That the assertion-id replay record works. It is written only when the verified content's root is `Response` (read, `sso:2802-2810`). Task 1, `the same signed assertion sent twice is refused the second time`.
- That `samlify` 2.15.1 refuses a forged second assertion and does not cut a NameID at a comment. Task 1's two tests.
- Whether `samlify` refuses a certificate past its date. No task runs it. The guide says so.
- Why a directory would need `scim.groups.read` (call 10). Task 10's Entra run.

From the owner's decisions of 2026-12-02. Each was read in the plugin and none was run:

- That clearing `scimSubject.profileSourceId` in our callback keeps the plugin from writing anyone's email or name, and breaks nothing after it. Task 4's spike. The review's open question, whether `reconcileUser` sees a row before the plugin writes it, is answered by reading: after (`scim:7325`, then `:7365`). Nothing rests on it now.
- That an `APIError` thrown in `identity.reconcileUser` or `identity.resolveUser` reaches the directory with our status, `scimType` and `detail`, and rolls the plugin's transaction back. Tasks 4 and 5, the 409 and 400 tests.
- That a reactivated person whose `account` rows were deleted signs in through the paired provider. Inferred from the run of a newly pushed person. Task 5, `reactivation brings the person back...`.
- That a password sign-in for a person with no password account answers `INVALID_EMAIL_OR_PASSWORD`. From memory. The same test.
- That the server's own DELETE through `scimHandler` works for a release. Task 5's spike.
- What Entra and Okta show, and whether they retry, when a deactivation or a push is refused. That Entra can send `objectId` as the NameID. Entra's 40-minute interval and "provision on demand" are from Microsoft's pages (`identity.md`, "Four decisions, researched"). Task 10's Entra run.

## Decided by the owner (2026-12-01)

Two decisions of 2026-12-01, in the spec's "Owner decisions" table, bind this plan directly: only an owner may add or change an identity provider, and a person the directory pushes becomes a member at once with the default role. The plan builds the first as written. It builds the second with one proposed exception, call 33, in "For the owner". Three more bind what happens after a deactivation: purge stays by hand, custodians may never recover the space of someone who has left (the recovery plan's to build), and standalone has no sign-in screen.

## Decided by the owner (2026-12-02)

The review raised four decisions, O1 to O4. Each was researched (`docs/superpowers/research/phase-4/identity.md`, "Four decisions, researched (2026-12-02)") and put to the owner with its options. He chose these. The titles are his words. They are in the spec's "Owner decisions" table, marked "phase 4, 2026-12-02".

1. **D1 (O1): "Lifecycle only, last owner protected".** The directory can deactivate and reactivate anyone, but never changes an existing person's email or name, and owners and administrators are linked by the directory's stable id, never by email. One exception: deactivating the last active owner is refused, because nothing in AIOS can restore an owner afterwards. Cost he accepted: a dismissed sole owner stays signed in until a second owner exists. The guide advises two owners. Built by calls 11, 15, 16, 37 and 38, in Tasks 4 and 5.
2. **D2 (O2): "Strip on every return, refuse a different id".** Any directory deactivation or delete removes the person's password, passkeys and provider accounts. They sign in through the identity provider and register a passkey again. A push that matches a deactivated account by address but carries a different directory id is refused until an administrator purges or releases the old account. Cost he accepted: a returning person starts again with no password and no passkey. Built by calls 14 and 39, in Tasks 5 and 6.
3. **D3 (O3): "Refuse, with an explained page".** With SCIM on, a sign-in through the paired provider needs a directory record. Others see a page that says the directory has not sent them yet, and the guide names Entra's "provision on demand". Costs he accepted: up to about 40 minutes of first-day wait on Entra, and existing members who were never assigned in the directory are refused the day SCIM goes on. People who sign in another way are still labelled as not managed. Built by call 36, in Task 4.
4. **D4 (O4): "Admins, owner-only for owners/admins".** An administrator can remove a member's or an editor's passkeys. Only an owner can do it for an owner or an administrator. Each removal is written to the audit log, and the person is told in the app, and by mail where mail is set up. Cost he accepted: the person registers again. Built by call 26, in Tasks 6 and 7.

## For the owner

Nothing above is open. These are what writing the four decisions in left for him. Each is built as written unless he says otherwise.

1. **Owners and administrators are not refused by D3 while the directory has not linked them** (call 36). An owner or administrator with no directory record still signs in at the paired provider. The other reading locks the only owner out of the paired provider the day SCIM goes on, with no way to be linked. What it costs: the directory cannot end the access of an owner or administrator until they are linked.
2. **"Never by email" has one limit** (call 37). An owner made at setup has only a password. Their first sign-in through a provider is still matched by address, under the rule the spec already keeps for a trusted provider, because nothing else can give them a provider account. Every link this plan adds refuses them by address. Closing the limit needs a way to link a provider while signed in, which the plugin does not have and this plan does not build.
3. **The id that links an owner or administrator is the one they sign in with, and the directory must send the same one** (call 37). The directory record's own id cannot be trusted alone, because the token holder can rewrite it. What it costs: an Entra administrator must map `externalId` and the NameID to one attribute, and under a paired Entra OpenID Connect provider no owner or administrator can be linked at all.
4. **The directory changes nobody's email or name, not only an existing person's** (call 38). A person the directory created can later be made an administrator, and the token holder could then move their address and reset their password by mail. The other reading keeps the directory's names and addresses for people it created, and needs a second guard for every way a person gains a role. It rests on a spike that was not run (Task 4).
5. **Release is a new administrator action** (call 39). D2 names "purges or releases", and neither frees an address today. Purge is left as he decided it.
6. **A proposed exception, as before** (call 33). A person an administrator removed stays out when the directory pushes them. That narrows the settled SCIM row, "a person the directory pushes becomes a member at once". The other reading is that the push lifts the administrator's ban and the person is a member again with the default role.
7. **A former owner the directory reactivates is a plain member** (call 15). This follows the settled SCIM row and D1, and is said here because it is easy to miss: only another owner can raise them again.

## Review (2026-12-02)

Two reviewers read the plan at `66cc7db`, a fact-checker and a security reviewer. Neither wrote it. Each finding was checked against the file and line it cites before it was folded in, and "Checked for this plan" has the two rows of what was read. Nothing was run but Better Auth's `wildcardMatch`. All 24 findings held (F1 to F15, S3 to S5, S7 to S12). The four decisions the review raised for the owner are O1 to O4, decided since ("Decided by the owner (2026-12-02)"), and where a finding touched one, only the part that holds under every option was applied.

Fact-check:

- F1. One star does not match `/scim/v2/Users/<id>`. The rate rule is `"/scim/v2/**"`, with a per-person test (Task 3).
- F2. The register body needs a top-level `issuer`. Task 8 sends it, and `changeProvider` never does.
- F3. `ConfigError` carried no field. It gains `fields` in Task 1, and Task 8 reads it.
- F4. Keeping an administrator's removal against a push narrows a settled decision. Now call 33 and a line in "For the owner".
- F5. `provisionUser` read the OpenID Connect map only. Task 1 makes it read the one map.
- F6. The row on who reads the session from the database was wrong. Corrected, with the line Task 5 rests on.
- F7. Pull request 3 cannot be built at any time. "Landing Order" says it follows pull request 2.
- F8. `Caller` is module-private. Task 8 exports it and lists the file.
- F9. `Audit.tsx` shows only the keys in `FIELDS`. Tasks 4, 5, 6 and 8 each name the keys they add. `passkey.removed` uses `passkeys`, not `count`, and `provider.*` uses `providerId`, not `id`.
- F10. The migrations script proves less than the row said, and declares a fourth column. The row says what it proves. Not run again.
- F11. Call 10 departs from [10]. It says so, and that its reason is a guess.
- F12. A failed deactivation still drops the key, and a failed audit write is never retried. Said beside the test, and in call 12's cost.
- F13. `reconcileUser` throws with no store. In Tasks 4 and 5, with a test.
- F14. Task 8's migration test had no recipe. It names one, and says why filtering is not it.
- F15. "File Structure" omitted `descriptor.ts`. Added, with the other files this review brought in.

Security:

- S3. A trusted provider could claim any pending invitation. Call 32, Task 1, a test for each protocol.
- S4. Call 4's settings had no tests that fail when one is removed. Task 1 has six more, and says how single logout is closed.
- S5. A provider's removal deleted the provider first and kept all the caller's sessions. Reordered, passkeys added, call 22 and its test updated.
- S7. Pending invitations outlived their inviter. `endAccess` and `removeMember` both cancel them (Task 5, call 13).
- S8. The part that holds under both answers to O3: the Members page marks who the directory manages (Task 4, with a browser test and a guide line). The rest is O3.
- S9. Audit rows `directory.linked` and `directory.changed`, field names and fingerprints on `provider.changed`, a log line for a refused token (call 35). No address is hashed, because no audit row holds one today. The new types are nine, not seven.
- S10. Two owners deactivated at once. A lock on the organization row and a PostgreSQL test (Task 5). Unconfirmed, in "Not verified".
- S11. Stored rule columns are checked on read (Task 8). `samlify` is held by an override (call 1, Task 1). The guide says an expired certificate is only marked. The state cookie and the assertion-id record are in "Not verified", each with its test.
- S12. Matching a pushed person by email was never listed as a call. Call 34, with the other-NameID guard and its test (Task 4).

Applied in part, because the rest is the owner's: O1 (call 11's cost is corrected, and the only-owner item says it is an exception), O4 (the "Left out" sentence is corrected). O2 and O3 changed no text.

Since then the owner decided all four, and the text above was changed again: see "Decided by the owner (2026-12-02)". Where a line of this review names `directory.changed`, the lock after any SCIM write, `DIRECTORY_BAN_LAST_OWNER` or O1 to O4 as open, the decisions overtook it.

## Revision after building (2026-12-02)

Tasks 1 to 9 and Step 1 of Task 10 are built, on branch `phase-4-identity`, pull request 31. The text above is the plan as written and is not changed, but for "Landing Order" and one test name. Each line here is one place the build departs from the plan, with the reason and where it lives. "Ruling" means the build's controller decided it during the build. Each ruling is open to the owner's correction. Run ids are runs of workflow `CI` on pull request 31. What was run and what was not is in `deploy/IDENTITY.md`, "What was run, and what was not", and in the spec's "Open and unverified".

How it landed:

- **One pull request, not four** (call 29). The owner asked for as few as possible, to save CI runs. All ten tasks are on one branch. Three pushes were made, at commits `3a7b0f0`, `b194609` and `680251e`: runs 47003546534, 47014324577 and 47030284250, each with `check` and `browser` passed.
- **Keycloak ran locally, and the breaks were not pushed.** "Conventions for every task" says Keycloak tests run in CI only, and that a CI-only check is shown to fail by one pushed commit. The owner allowed a throwaway Keycloak 26.8.2 container on the Mac, from CI's pinned image. So each break was run locally, its failure recorded in the research record, and put back without a commit. The record holds no failing CI run id for them. The passing run ids are CI's.

Rulings that changed what the plan said:

- **SHA-1 is refused by a hook of ours, not by the plugin** (call 4). `@better-auth/sso` 1.7.29 checks algorithms only on a redirect binding's `SigAlg`, which is empty for POST, so a SHA-1 answer signed in. The hook parses the posted answer and refuses any signature or digest method weaker than SHA-256. It adds `@xmldom/xmldom` as a direct dependency, against call 1's "no new runtime package": the package was already installed through `samlify`. In `apps/server/src/auth/saml-algorithms.ts`, called from the before-hook in `auth.ts`. Delete it when the plugin refuses SHA-1 itself.
- **Our sign-in request asks for no NameID format** (calls 6 and 37). `samlify`'s default asked for an email address, and Entra then ignores its configured NameID (inferred from Microsoft Learn). The provider's own setting now decides. In `apps/server/src/auth/sso-rules.ts`, `spMetadataOf`.
- **The paired provider's link by address is kept inside its domains unless the email is verified** (Task 4 said "whatever the domain"). Calls 5 and 34 accept the risk on the provider's domains only. A pushed person outside them is refused over SAML with `DOMAIN_NOT_ALLOWED`. In `sso-rules.ts`, `resolveUser`.
- **A reactivated person's old session is refused at once** (call 14, D2). The session cookie is cached for 60 seconds, and after a reactivation the member row exists again, so the old cookie worked for that minute. The member gate now reads the session from the database when the member row is no older than the session (`apps/server/src/http/session.ts`, `memberGate`). The hook for an app's consent and the desktop approval checks the session row on every approval (`auth.ts`, the `/oauth2/consent` and `/electron/transfer-user` branch).
- **Password-reset links still pending are deleted on deactivation** (D2). A link mailed before a deactivation would otherwise set a password after a reactivation. In `apps/server/src/auth/end-access.ts`, `endAccess`.
- **One new column, `auth.member.sessionsEndedAt`.** "Global Constraints" says the plan adds no table of our own. That holds. This is a nullable column on Better Auth's `member` table, declared in `auth.ts` and made by the auth migrations. `endSessions` in `end-access.ts` stamps it after it deletes a person's sessions. `membershipOf` in `apps/server/src/connector/standing.ts` reads it, and the member gate rereads any session no newer than it. It closes the same 60 seconds for a person whose session is newer than their member row.
- **An administrator's password reset stamps it too.** This predates the plan: the reset left the old session usable for up to a minute. In `apps/server/src/auth/membership.ts`, `adminResetPassword`.
- **A provider is closed to sign-ins before it is removed** (call 22). `removeProvider` first clears the row's join rule, so every sign-in through it is refused, then signs people out, then deletes the provider, then deletes those people's sessions once more. In `apps/server/src/auth/providers.ts`.
- **`endAccess` is in `end-access.ts`,** not in `membership.ts` as "File Structure" says. `scim.ts` and `membership.ts` imported each other.
- **The owner's routes return a stored provider's certificates and attribute names.** Task 9's Change form needs the whole entry. A signing certificate is public. In `providers.ts`, `viewOf`.
- **The Remove sentence is changed** (Task 9). It reads: "Everyone else who signed in through this provider is signed out, their connected apps are disconnected and their passkeys are removed. If you signed in through it, you stay signed in here and are signed out everywhere else." The plan's sentence told every owner they would be signed out elsewhere, which is true only for one who signed in through the provider. It also said everyone's apps and passkeys go, and `removeProvider` skips both for the owner who removes it. In `apps/web/src/pages/Identity.tsx`.

Fixed after the final review (2026-12-02). Two readers reviewed the whole branch (`.superpowers/sdd/2026-12-02-phase-4-identity/final-security-review.md` and `final-guide-review.md`, not committed). One fix wave followed, by the controller's rulings, each open to the owner's correction:

- **S1. A reset by mail makes no password for a person who has none** (security I1). A database hook on `verification` refuses a `reset-password:` token unless the person has a `credential` account, so no link is mailed and the endpoint answers as for an unknown address. A SCIM token can no longer become a way to sign in, and a reactivated person cannot set a password this way. In `apps/server/src/auth/auth.ts`, `databaseHooks.verification`. Test: `deprovision.test.ts`, `a person with no password gets no reset link, pushed or returned`.
- **S2. A deactivation clears the global admin role** (security I2). The setup owner returns as a plain member and the paired provider links them by address; before, it refused them for good. The general link by address now reads `reservedForOwner`, member role and global role, as the paired branch does. In `end-access.ts`, `endAccess`, and `sso-rules.ts`, `resolveUser`. Tests: `deprovision.test.ts`, `the setup owner, deactivated and reactivated, signs in through the paired provider as a member`; `saml.test.ts`, `a holder of the global admin role with no account is not linked by address`.
- **S3. A SAML answer is bound to the browser that started the sign-in** (security I3). See "Not as the plan hoped, then fixed" below. In `auth.ts`, the before-hook and after-hook branches for `/sign-in/sso` and the ACS. Tests: four in `saml.test.ts`; the whole browser suite against Keycloak.
- **S4. Releasing an address deletes the SCIM plugin's tombstone** (security I5). A later push of the old directory id makes a new person instead of reviving the released account. In `membership.ts`, `releaseAddress`. Test: `deprovision.test.ts`, `after a release, a push of the old directory id makes a new person`.
- **S5. A stored provider that is an owner's or administrator's only way in is not removed** (guide review C1). `removeProvider` answers `409` `ONLY_WAY_IN` with how many such people, before it changes anything, and the Identity page says so. In `providers.ts`, `onlyWayIn`, `http/errors.ts` and `apps/web/src/pages/Identity.tsx`. Tests: `providers.test.ts`, `a provider that is an owner's only way in is not removed`; `identity.test.ts`, `says how many owners or administrators a removal would lock out`.

Test assertions that were changed:

- **An editor's release of an address answers 404,** not a refusal with 403. `requireAdmin` answers 404 to everyone but an owner or an administrator, as the other administrator routes do. In `deprovision.test.ts`: `a reused address with another directory id is refused until it is released`.
- **A reset by mail is audited with `by: "password"`.** Task 6 allowed `"password"` or `"reset"`. The app connections the same reset ends are recorded as `"password"`, and `"reset"` is an administrator's reset. In `auth.ts`.
- **The Task 5 test is `two owners deactivated at once leave one owner`.** "Not verified" used another name for it, corrected above.

What the spikes found, where the plan named two outcomes:

- **An app's authorize request does not continue through a SAML sign-in by itself** (Task 1). The second outcome was built: the sign-in page continues it. Through a passkey sign-in it does continue (Task 6), the first outcome.
- **The mutation guard is added** (call 21): its spike passed (Task 8).
- **The sign-in URL of a stored provider is locked while people are linked,** as the entity ID is (Task 8). The plan named the entity ID only.

Of "Not verified when this plan was written":

- Settled by a test on both engines: the SCIM request through `app.ts` (`a create through the app makes a user`), two certificates (`a second certificate is accepted`), the assertion-id record (`the same signed assertion sent twice is refused the second time`), the forged assertion and the NameID comment, the profile clear (`the directory cannot change a person's email or name`), the rollback (`a deactivation that fails changes nothing`), the reactivated person's sign-in, the release through `scimHandler`, the stored-provider facts, and the upgrade of a database that holds data (`scim.test.ts`, `passkeys.test.ts`, and `providers.test.ts`: `the auth migrations add the provider columns to a database that holds data`).
- Settled on PostgreSQL only, by a test that is a timing witness: `two owners deactivated at once leave one owner`. Without the lock it fails only when the two transactions overlap.
- **Not as the plan hoped, then fixed: an answer was not tied to the browser that asked for it.** The plugin's ACS checks no cookie (read, `@better-auth/sso` 1.7.29, `dist/index.mjs:2664`, `skipStateCookieCheck: true`), and every test posted its answer with no cookie and was accepted. "Not verified" said to stop and report in that case; the build went on, and the final security review found it (I3). Fixed in the review's fix wave, in our own hooks in `apps/server/src/auth/auth.ts`: the after-hook of a SAML start sets a signed cookie holding the RelayState, `HttpOnly`, `Secure`, `SameSite=None`, its path the ACS, for ten minutes; the ACS before-hook refuses an answer whose RelayState is not the cookie's (`saml_other_browser`) or is missing (`unsolicited_response`), and the after-hook clears it. Checked by `saml.test.ts`, and against Keycloak by the whole browser suite, run locally on 2026-12-02; CI run id: 47036844208.
- Still not run: `acquireActiveSCIMUserLink` under two requests at once, anything against Entra or Okta, an expired certificate, a host change with passkeys, and why a directory would need `scim.groups.read`.

Left for a later change, none of them a failing check:

- From the final security review, read by its reviewer and not rechecked here unless said:
  - M1. A password change and a reset by mail do not stamp `sessionsEndedAt`, so other sessions' cached cookies pass `requireMember` routes for up to 60 seconds (`auth.ts`).
  - M2. A stored provider can take the id of a deploy-time provider that was withdrawn, and inherits its accounts (`providers.ts`, `addProvider`).
  - M3. An address whose person an administrator removed cannot be released (`membership.ts`, `releaseAddress`). Safe, but stuck.
  - M4. `adminResetPassword` drops the key after the stamp, so a failed stamp leaves the key, connections and passkeys until a retry (`membership.ts`).
  - M5. The SCIM `resolveUser` decisions are made outside the write transaction. Accepted by the reviewer.
  - M6. Our algorithm check and `xml-crypto` parse the answer with two versions of `@xmldom/xmldom`. Accepted by the reviewer; no document the two read differently was looked for.
- The Identity page learns that a provider is in use from a bare 409, and does not read the list again after a failed change. A refused field carries no `aria-invalid`, as on the Members page. From the reviews of Tasks 8 and 9.
- "Remove passkeys" shows on the Members page in the desktop window. It matches the plan.

## For the owner, after building

The seven items of "For the owner" are each built as written. The owner approved them on 2026-12-02 with the plan.

1. Owners and administrators are not refused by D3 while the directory has not linked them. Built as written (`scim.test.ts`: `an owner and an administrator the directory has not sent still sign in at the paired provider`).
2. "Never by email" has one limit, the first provider sign-in of an owner made at setup. Built as written.
3. The id that links an owner or administrator is the one they sign in with. Built as written (`an owner or administrator is linked only by the id they sign in with`).
4. The directory changes nobody's email or name. Built as written. Its spike passed (`the directory cannot change a person's email or name`).
5. Release is a new administrator action. Built as written.
6. A person an administrator removed stays out when the directory pushes them. Built as written (`a member an administrator removed stays removed when the directory pushes them`). The spec's SCIM row now names the exception.
7. A former owner the directory reactivates is a plain member. Built as written (`one of two owners is deactivated, and returns with the default role`).

Two questions and two notes came up while building. Each question says what is built now and what the other answer would change.

1. **May a person the directory manages hold a password at all?** Answered in code by the controller's ruling in the final review's fix wave (S1), for him to overrule: a reset by mail goes only to a person who already has a password, so it never makes one. A pushed person and a reactivated one have none, so they sign in only through the identity provider. An administrator's reset does not make one either: `adminResetPassword` refuses a person with no password (`membership.ts`), so no path gives a password to a person who has none. A person who had a password and was linked by the directory keeps it until a deactivation deletes it. The other answer, a password allowed after a return, would undo S1 for reactivated people.
2. **Should the paired provider admit a pushed person outside its domains over SAML?** Built now: no. Such a person gets `DOMAIN_NOT_ALLOWED` until the domain is added to the provider, because SAML never verifies an address and `trusted` covers the provider's domains only. The plan said "whatever the domain". The other answer drops that check for people the directory sent. Whoever controls any address at the paired provider could then sign in as the pushed person with that address.
3. **Note: the display name from Keycloak is the first name only.** This is a Keycloak limit, not ours: Keycloak 26.8.2 has no SAML mapper for the full name. The guide says so, and the example realm maps `firstName`. The default `nameAttribute` stays `displayName`.
4. **Note: a report to Better Auth about the SHA-1 gap is not filed.** Our own hook refuses SHA-1, so this server is not exposed. The report would say that `algorithms.onDeprecated: "reject"` does not refuse a SHA-1 signature on an answer sent by POST. It is his to send or to have sent, since it goes outside the project. Until the plugin changes, the hook and the `samlify` override are read again at every upgrade.

Open, for him to know before he relies on the directory for reused addresses (security review I4, read by the reviewer, not run): the "another directory id is refused" rule holds only for a new record. A directory that keeps a deactivated person's record, changes its `externalId` and sets it active again brings back the old account, because the plugin reactivates a known record without asking our rules (read in `@better-auth/scim` 1.7.29 and `apps/server/src/auth/scim.ts`). So a rehired person, or a new person given an old address that way, lands in the old account. Not run against Entra or Okta. What would settle it: the Entra run's step 8 in `deploy/IDENTITY.md`, watching whether Entra updates the kept record or creates a new one for a reused address; a code guard would need the id remembered at deactivation, which has no column today.

An answer used to be untied to the browser that asked for it. It is now bound to that browser: see "Revision after building". What that asks of a deployment: SAML needs an `https` public address, or `localhost` for development, and a provider that sends RelayState back unchanged.


# Phase 4 research: identity

Date: 2026-12-01. Research for the Identity list of `../../plans/completed/phase-4-hardening.skeleton.md`. It designs nothing. Status words are those of `../2026-11-28-multi-user-aios-research.md`.

Versions checked: `better-auth` 1.7.29, `@better-auth/sso` 1.7.29 (installed), `@better-auth/scim` 1.7.29 and `@better-auth/passkey` 1.7.29 (not yet in the repository, installed in a scratch folder), `samlify` 2.15.1, `xml-crypto` 6.4.0, `@xmldom/xmldom` 0.9.12 and 0.8.15, `@authenio/xml-encryption` 6.0.2, `fast-xml-parser` 5.12.1, `@simplewebauthn/server` 13.3.3, PGlite 0.6.0, Kysely 0.29.9, Electron 45.5.0, Node 24.22.3.

Where the sources are:

- `sso:` is `apps/server/node_modules/@better-auth/sso/dist/index.mjs`. The scratch copy is the same (`diff -rq` of both `dist` folders).
- `scim:` and `passkey:` are `node_modules/@better-auth/scim/dist/index.mjs` and `node_modules/@better-auth/passkey/dist/index.mjs` in the scratch folder. Run `npm install` there, or add the packages, to read the same lines.
- `samlify:` is `node_modules/.pnpm/samlify@2.15.1/node_modules/samlify/build/src/`.
- Scripts: `scripts/identity/`, copied from the session's scratch folder without `node_modules`, the lock file and the two private keys (make them again with `openssl req -x509 -newkey rsa:2048 -nodes -keyout idp.key -out idp.crt -subj /CN=idp -days 30`, and the same for `other`). It holds a copy of `better-auth-prototype/` at 1.7.29 and six scripts: `p4-scim.mjs`, `p4-scim-revoke.mjs`, `p4-scim-entra.mjs`, `p4-saml.mjs`, `p4-passkey.mjs` and `electron-spike/main.cjs`. Each `.mjs` runs with `node <name>` and has its output beside it as `<name>.out`; the Electron run's output is `p4-electron.out`. The folder is temporary. Copy the scripts into `docs/superpowers/research/` if the plan wants to keep them.
- Every "Ran it" below ran on PGlite, in memory, with a bare Better Auth and only the plugins under test. None ran through this repository's `createAuth`, its hooks or PostgreSQL.

## SAML

| Finding | Source | Status |
|---|---|---|
| The plugin's SAML library is `samlify` 2.15.1. It verifies signatures with `xml-crypto` 6.4.0 and parses with `@xmldom/xmldom`. The plugin asks for `samlify ^2.13.1`, so the lockfile is what holds 2.15.1 | `apps/server/node_modules/@better-auth/sso/package.json`; `pnpm-lock.yaml:4297-4302` | Checked at source |
| `npm audit` reports no advisory for the scratch install, which resolves the same versions of these packages | `npm audit --json` in the scratch folder, 2026-12-01 | Ran it |
| A provider is SAML when its entry has `samlConfig` in place of `oidcConfig`. `defaultSSO` takes both kinds in one list, so SAML providers can be given at deploy time next to the OpenID Connect ones | `sso:1648-1657`, `sso:3659-3670` | Checked at source, and ran it with two deploy-time SAML providers |
| What a SAML provider needs: the identity provider's entity ID, its sign-in URL and its signing certificate, given either as one metadata XML document (`idpMetadata.metadata`) or as `idpMetadata.entityID` plus `entryPoint` plus `cert`. `issuer` in `samlConfig` names us, the service provider, not the identity provider | `sso:1274-1278`, `sso:1745-1773`, `sso:3436-3455` | Checked at source |
| Our URLs, per provider: sign-in response (ACS) `<PUBLIC_URL>/api/auth/sso/saml2/sp/acs/<providerId>`, metadata `<PUBLIC_URL>/api/auth/sso/saml2/sp/metadata?providerId=<providerId>`, single logout `<PUBLIC_URL>/api/auth/sso/saml2/sp/slo/<providerId>`. The metadata endpoint needs no session | `sso:1671-1708`, `sso:3133-3154`; the metadata printed by `p4-saml.mjs` | Ran it |
| A sign-in started from our page with a correctly signed response makes a session and an `account` row whose `accountId` is the NameID. `resolveUser` and `provisionUser` both run for SAML | `p4-saml.mjs` step a | Ran it |
| `resolveUser` gets `protocol: "saml"`, `accountKey.issuer` (the identity provider's entity ID), `accountKey.accountId` (the NameID), `providerUser.email`, and `providerAttributes`. It gets no `verifiedIdTokenClaims`. `providerUser.emailVerified` is false unless the plugin option `trustEmailVerified` is on and the provider maps an attribute for it | `sso:2964-2970`, `sso:3009-3016`; the input printed in step a | Ran it |
| Our `resolveUser` refuses every SAML sign-in today: it returns `UNKNOWN_PROVIDER` when `protocol` is not `oidc`, and it looks providers up in a map built from `config.oidcProviders` only | `apps/server/src/auth/sso-rules.ts:89-91`, `:113-116` | Checked at source |
| With today's join rule a SAML provider that is not `trusted` could admit nobody new: the rule needs `trusted` or a verified email, and SAML has no standard verified-email claim | `sso-rules.ts:143-149`, `:186`; `sso:2969` | Checked at source |
| The email comes from the attribute named in `mapping.email` (default `email`), else from the NameID. An identity provider that sends a NameID that is not an email, and no `email` attribute, gives a user whose email is that NameID | `sso:2964-2968` | Checked at source |
| Signature wrapping. `samlify` rejects an assertion or signature nested under `SubjectConfirmationData`, checks that each signature is enveloped in the element it signs, and reads user data only from the verified assertion. The plugin also refuses any response with more than one assertion | `samlify: libsaml.js:573-690`, `flow.js:733-760`; `sso:1186-1206` | Checked at source. A forged second assertion beside the signed one was refused with `saml_multiple_assertions` (step g, ran it). Other wrapping shapes were not tried |
| Comment injection. `samlify` joins all text nodes of an element, so a comment inside a signed value cannot shorten it | `samlify: extractor.js:43-58` | Ran it: a signed NameID `mallory@example.com.evil.test` with a comment inserted after `example.com` signed in as the full address (step e) |
| Unsigned assertions. A response with no signature is refused. So is one signed by another key, and one whose NameID was changed after signing | `p4-saml.mjs` steps c, d, f | Ran it |
| `wantAssertionsSigned` defaults to false. With it false, a signature on the response alone is enough. With it true, the plugin also checks that the one assertion carries its own valid signature | `sso:1691`, `sso:1217-1239`, `sso:2866-2873` | Checked at source. A provider with it false accepted a response carrying one signature (step j, ran it) |
| SHA-1 signatures are accepted with a console warning by default. `saml.algorithms.onDeprecated: "reject"` refuses them | `sso:1082-1109` | Checked at source |
| Clock skew is 5 minutes each way by default (`saml.clockSkew`). An assertion with no time conditions is accepted unless `saml.requireTimestamps` is true | `sso:1673`, `sso:1706`, `sso:2682-2715` | Checked at source |
| Replay protection has two parts. The request ID we sent is stored in `verification` as `saml-authn-request:<id>` for 5 minutes and consumed once. The assertion ID is stored as `saml-used-assertion:<id>` until the assertion expires | `sso:1480-1524`, `sso:2928-2954`, `sso:3752-3766` | Ran it: posting the same response twice was refused the second time with "Unknown or expired request ID" (step b). The assertion-ID check was not reached on its own |
| A sign-in started at the identity provider (no `InResponseTo`) is refused unless `saml.allowIdpInitiated` is true. The default is false | `sso:1519-1522` | Ran it (step h) |
| The audience, the recipient and the destination must name this provider's entity ID and ACS URL. A response made for one provider was refused at another provider's ACS | `sso:1408-1455`, `sso:2864-2877` | Ran it (step i) |
| Signed sign-in requests are optional: `authnRequestsSigned: true` plus a private key in `samlConfig.privateKey` or `spMetadata.privateKey`. Without them the request is unsigned | `sso:3745`, `sso:1692-1700`; step a printed `signed: false` | Ran it for the unsigned case. Signed requests were not run |
| Encrypted assertions need `spMetadata.isAssertionEncrypted` and `encPrivateKey`. They decrypt through `@authenio/xml-encryption` 6.0.2 | `sso:1702-1704`, `sso:2789-2793` | Checked at source. Not run |
| Single logout is off by default (`saml.enableSingleLogout`). When on, it stores two `verification` rows per session, and its POST binding answers with an HTML page that submits itself with inline script, which our content security policy (`script-src 'self'`, `form-action 'self'`) would block | `sso:3088-3107`, `sso:1794-1802`; `apps/server/src/http/app.ts:42-43` | Checked at source. Not run |
| What SAML stores: nothing new for a deploy-time provider. Each sign-in writes `account` and `session` rows and short-lived `verification` rows. An abandoned sign-in leaves its `saml-authn-request` row until it expires | `p4-saml.mjs`, last query: 6 request rows and 3 used-assertion rows after 9 starts | Ran it |
| A refused SAML response redirects the browser. Size, parse and signature failures go to Better Auth's own page `<PUBLIC_URL>/api/auth/error?error=...`. Later failures go to the callback URL with `?error=`. Passing `errorCallbackURL` at sign-in sends them all to our page | `sso:4260-4281`, `sso:2841`; the redirects printed by every refused step | Ran it for the defaults. `errorCallbackURL` was not run |
| The ACS route receives a cross-site POST. The plugin exempts its two SAML paths from Better Auth's origin check, and our own origin guard exempts all of `/api/auth/` | `sso:4465`, `sso:4577-4580`; `apps/server/src/http/app.ts:79-94`, `:119` | Checked at source |
| Our sign-in audit records the method from the request path, and knows `/sso/callback` only. A SAML sign-in would be logged with the ACS route pattern as its method | `apps/server/src/auth/auth.ts:230-245` | Checked at source |

## SCIM

| Finding | Source | Status |
|---|---|---|
| SCIM is the package `@better-auth/scim` 1.7.29. It is not installed here. It depends on `zod` and `@noble/hashes` only | `npm view @better-auth/scim@1.7.29`; `apps/server/package.json` | Ran it |
| It needs native transactions (`database.transaction: true`, which we already set). Without them every SCIM route answers 501 | `scim:7557-7564`; `apps/server/src/auth/auth.ts:342` | Checked at source. All SCIM runs below passed on PGlite |
| It adds seven tables: `scimConnectionBinding`, `scimIdentityTombstone`, `scimSubject`, `scimUser`, `scimProjectionGrant`, `scimGroup`, `scimGroupMember`. Turning on `managedConnections` adds three more: `scimManagedConnection`, `scimManagedCredential`, `scimManagedConnectionEvent` | `scim:7666-8052`; the migration list printed by `p4-scim.mjs` | Ran it |
| Endpoints, all under `<PUBLIC_URL>/api/auth/scim/v2`: `Users` and `Groups` with GET (one and list), POST, PUT, PATCH and DELETE, plus the discovery routes `ServiceProviderConfig`, `Schemas` and `ResourceTypes`, which need no token. Bulk, sort, ETag and password change are not supported. A list returns at most 100 | `scim:7609-7630`; `ServiceProviderConfig` printed by `p4-scim.mjs` | Ran it |
| A token can come from three places. (1) Static: `connections[].credentials[].token` in the configuration, compared in constant time. (2) Managed: a server-only call makes a connection and a token of the form `ba_scim_credential_<id>.<secret>`, returned once. The database keeps an HMAC-SHA-256 digest under a separate secret, `credentialHashSecret`, of at least 32 characters. (3) Our own `authentication.verifyBearerToken` | `scim:3387-3437`, `scim:2916-2969`, `scim:7507-7541` | Ran it for static and managed: the stored row holds a 43-character digest and no part of the token. A revoked token got 401 |
| A token carries scopes: `scim.users.read`, `scim.users.write`, `scim.groups.read`, `scim.groups.write`. A token without the groups scopes got 403 on `/Groups` | `scim:3333-3342`, `:3425-3426`; `p4-scim.mjs` step 8 | Ran it |
| A managed credential must have an expiry date. A connection holds up to 5 live credentials by default, for rotation | `scim:2983`, `scim:7514` | Checked at source. Whether there is a longest allowed expiry was not checked |
| The managed calls (create, list, get, rotate, revoke, events, decommission) have no HTTP route. They exist on `auth.api` only, so our own admin routes must wrap them with our checks | `scim:2970-3170`; a POST to a guessed path got 404 | Ran it |
| Create (`POST /Users`) makes a `user` row with the directory's email and name, and a `scimUser` row. It makes no `account`, no `member` and no session. The new user has `emailVerified: false` | `scim:7023-7069`; `p4-scim.mjs` step 1 | Ran it |
| Create never links to an existing user by email. If the email belongs to an existing user it answers 409 `uniqueness`, unless our `identity.resolveUser` returns a link | `scim:6920-6931`, `:7024-7029`; step 7 | Ran it |
| Deactivate (`PATCH` or `PUT` with `active` false) sets `scimUser.active` to false, calls our `identity.reconcileUser`, then deletes the user's sessions. It does nothing else. The `member` row, the `account` rows and `user.banned` are unchanged | `scim:4353-4389` (the session delete is line 4382), `scim:7331-7369`; step 3 | Ran it |
| After deactivation alone the person could sign in again with their password | `p4-scim.mjs` step 3 | Ran it. This is the gap the skeleton names |
| Each deleted session fires the `session.delete.after` database hook, which is what drops that session's unlocked key in our server | step 3 events; `apps/server/src/auth/auth.ts:520-522` | Ran it for the hook. Our `keyBus` was not in the run |
| Delete (`DELETE /Users/:id`) removes the `scimUser` row, its group memberships and its grants, writes a tombstone when the user had an `externalId`, calls `identity.reconcileUser` and deletes sessions. The `user`, `account` and `member` rows stay | `scim:7381-7482`; step 6 | Ran it |
| A later create with the same `externalId` on the same connection links back to the same `user`, with a new SCIM id. `identity.resolveUser` is not asked | `scim:4224-4248`, `:6800-6829`; step 7 | Ran it |
| `identity.reconcileUser(state, { database })` runs inside the SCIM request's transaction with `state.active`, on create, on every state-changing update and on delete. If it throws, the request answers 500 and the SCIM change is rolled back | `scim:4375-4381`; `p4-scim.mjs` step 4, `p4-scim-revoke.mjs` | Ran it |
| Inside that callback, a ban through `internalAdapter.updateUser` and deletes of the `member` and `teamMember` rows through the supplied `database` committed together with the deactivation, in one request that took 8 ms on PGlite, and all rolled back together when the callback threw | `p4-scim-revoke.mjs` | Ran it |
| Inside that callback, a query on the database's own handle got no answer in 3 seconds on PGlite: the one connection is held by the transaction. It answered only after the callback gave up waiting. Our audit log writes through its own handle | `p4-scim-revoke.mjs`, last step; the same limit is noted at `apps/server/src/auth/sso-rules.ts:110-111` | Ran it |
| Setting `active` back to true does not undo anything we did: the ban and the missing `member` row stayed | `p4-scim-revoke.mjs`, "after reactivation" | Ran it |
| A directory can change a person's email. When the SCIM source manages the profile, an update rewrites `user.email` and sets `emailVerified` false. This goes through no Better Auth endpoint, so our `USER_CHANGES` hook that drops keys on an email change does not see it | `scim:6933-6951`; `p4-scim-entra.mjs`, the email after a PATCH; `apps/server/src/auth/auth.ts:64-73` | Ran it for the rewrite. Read our hook |
| Our removal code is `removeMember` in `apps/server/src/auth/membership.ts:61-110`. In order: ban (`updateUser`), `deleteUserSessions`, `keyBus.dropUser`, `endConnections`, `auth.api.removeMember`, audit. It needs a signed-in caller: it checks the caller's role, refuses self-removal and passes the caller's headers to `auth.api.removeMember`. SCIM has no caller | `membership.ts:33-54`, `:61-110` | Checked at source |
| The grant deletion is already usable inside a transaction: `deleteGrants(adapter, where)` takes any adapter, and `revokeGrants` picks up Better Auth's current transaction | `apps/server/src/connector/grants.ts:27-63` | Checked at source |
| A banned user cannot get a new session by any route, because the admin plugin refuses in its `session.create.before` hook | `better-auth/dist/plugins/admin/admin.mjs:33-49`; `p4-passkey.mjs`, "sign in after ban" | Ran it for passkey sign-in |
| A user that SCIM created could never sign in through single sign-on under our current rule. `resolveUser` finds them by email, sees no account from this provider, and links only when they have a password account. A SCIM-made user has no account at all, so the answer is `ACCOUNT_EXISTS` | `apps/server/src/auth/sso-rules.ts:127-171` | Checked at source |
| The package exports `acquireActiveSCIMUserLink({ connectionId, externalId }, context)` for use inside the single sign-on `resolveUser`. It returns the linked user only for an active SCIM user with that exact `externalId`. It never matches by email or user name | `scim:3985-4147`; `/docs/plugins/scim`, "Authenticate provisioned users with SSO" | Checked at source. Not run |
| Groups: create, replace, patch members and delete work. A group grants nothing by itself. `projection.roles.map` turns a group into role names and `projection.reconcileUser` receives the user's full list of grants on every change | `scim:5294-5781`, `scim:1926-1977`; `p4-scim.mjs` step 5 | Ran it |
| Better Auth's default request limit stopped the 101st SCIM request in 10 seconds from one address with 429. The plugin declares no limit of its own, and our configuration has no rule for `/scim/v2` | `p4-scim-entra.mjs`, last step; `apps/server/src/auth/auth.ts:398-410` | Ran it on a bare instance with the default limit |
| Our HTTP app forwards every method under `/api/auth/` to Better Auth and exempts that prefix from its own origin guard, so SCIM's PUT, PATCH and DELETE with no `Origin` header reach the plugin | `apps/server/src/http/app.ts:79-94`, `:119` | Checked at source. Not run through the app |

## Providers in the UI

| Finding | Source | Status |
|---|---|---|
| The runtime provider API cannot see, change or delete a deploy-time (`defaultSSO`) provider. List returned none, and get, update and delete each answered 404 "Provider not found". Those four endpoints read the `ssoProvider` table only | `sso:2214-2261`, `:2345-2496`; `p4-scim.mjs` step 9 | Ran it. This confirms the "Reported" row of the research record at 1.7.29 |
| Registering a runtime provider with a deploy-time provider's id answers 422 "This providerId is reserved" | `sso:3354-3363`; step 9 | Ran it |
| At sign-in a deploy-time provider wins. The lookup tries `defaultSSO` first, by id and then by email domain, and reads the table only when nothing there matches | `sso:3659-3698`, `sso:1648-1657` | Checked at source |
| Nothing stops a deployment from later adding a deploy-time provider whose id already exists as a stored row. The stored row would then be shadowed at sign-in while the API still shows and edits it | `sso:3659-3670` against `sso:2244-2261` | Checked at source. Not run |
| Runtime providers are stored in one table, `ssoProvider`: `id`, `issuer`, `oidcConfig`, `samlConfig`, `userId` (who registered it), `providerId` (unique), `organizationId`, `domain`. `domainVerified` is added only when domain verification is on. Extra columns can be declared with `schema.ssoProvider.additionalFields` | `sso:4621-4670`; columns printed by `p4-scim.mjs` | Ran it for the columns. Additional fields were not run |
| `oidcConfig` and `samlConfig` are stored as plain JSON text. That includes an OpenID Connect client secret and any SAML private key. The plugin has no option to encrypt them, and our `account.encryptOAuthTokens` does not cover this table | `sso:3398-3435`, `sso:3486-3502`; the stored row printed in step 9 | Ran it for SAML. Read for the client secret |
| Registration is gated by `providersLimit`, a number or a function of the user. Zero means "registration is disabled" (403). Our server sets zero today | `sso:3324-3332`; `apps/server/src/auth/sso-rules.ts:94`; step 9 with a member | Ran it |
| Who may read, update or delete a stored provider: when the row has an `organizationId`, any member of that organization whose role includes `owner` or `admin`. The two role names are fixed in the plugin. Without an `organizationId`, only the user who registered it | `sso:1947`, `sso:2121-2147`, `sso:2244-2261`; step 9 | Ran it: a plain member got 403 |
| So the plugin's own endpoints treat our `admin` role like our `owner` role. They know nothing of `reservedForOwner`, our audit log, or our join rule fields (`join`, `defaultRole`, `trusted`, `label`, `domains`) | `apps/server/src/auth/access.ts:32-42`; `sso:2244-2261` | Checked at source |
| `guardProviderMutation` is a hook the plugin calls inside the update and delete transactions. It can refuse a change | `sso:2050-2079`, `sso:2415-2418`, `sso:2475` | Checked at source. Not run |
| An update that changes who a provider is (issuer, client, endpoints, entity ID) is refused with 409 while any account is linked to that provider. Deleting a provider deletes every `account` row made through it | `sso:2419-2427`, `sso:2476-2482` | Checked at source. Not run |
| A runtime OpenID Connect provider on a private address is refused unless its origin is in `trustedOrigins`. Public hosts pass. Our `trustedOrigins` is a fixed list built from the deploy-time providers at start. Better Auth also accepts a function there | `sso:410-419`, `sso:466-496`; `apps/server/src/auth/auth.ts:334-337`; `@better-auth/core/dist/types/init-options.d.mts:1268` | Checked at source. Not run |
| Our own rule that a provider's issuer must be `https` unless it is `localhost`, `127.0.0.1` or `[::1]` lives in our configuration parser, not in the plugin. A provider added in the UI would not pass through it unless our route applies it | `packages/core/src/config/providers.ts:7`, `packages/core/src/config/env.ts:25-36` | Checked at source |
| Our `resolveUser` and `provisionUser` look a provider up in a map built once from the deployment's configuration. A stored provider would be `UNKNOWN_PROVIDER` | `apps/server/src/auth/sso-rules.ts:89-91`, `:113-116`, `:196-197` | Checked at source |
| Domain verification by DNS record exists in the plugin (`domainVerification.enabled`). With one organization per deployment and an administrator we already trust, it guards little | `sso:2497-2626` | Checked at source. Not run |
| The sign-in page shows buttons from `publicProviders(config)`, which lists deploy-time providers only | `apps/server/src/auth/sso-rules.ts:48-53` | Checked at source |

## Passkeys

| Finding | Source | Status |
|---|---|---|
| Passkey sign-in is the package `@better-auth/passkey` 1.7.29, not installed here. It depends on `@simplewebauthn/server` and `@simplewebauthn/browser` 13 | `npm view @better-auth/passkey@1.7.29` | Ran it |
| It adds one table, `passkey`: `id`, `name`, `publicKey`, `userId`, `credentialID`, `counter`, `deviceType`, `backedUp`, `transports`, `createdAt`, `aaguid`. Deleting the user deletes their passkeys (cascade). Challenges live in `verification` for 5 minutes | `passkey:764-811`, `:869`; the columns and the foreign key printed by `p4-passkey.mjs` | Ran it on PGlite |
| Seven endpoints under `/api/auth/passkey/`: `generate-register-options`, `verify-registration`, `generate-authenticate-options`, `verify-authentication`, `list-user-passkeys`, `delete-passkey`, `update-passkey` | `passkey:888-896` | Checked at source |
| Registering needs a signed-in, fresh session. Without one, the options call answered 401 | `passkey:172`, `:410`; `p4-passkey.mjs` | Ran it |
| A passkey made by a software authenticator registered and signed in on PGlite. Sign-in makes a session directly, with no password and no call to our `resolveUser` | `p4-passkey.mjs`; `passkey:524-611` | Ran it |
| The relying-party id defaults to the host name of `baseURL`, so of `PUBLIC_URL`. It can be set with `rpID`. A passkey is bound to that id | `passkey:17-19`; the options printed show `rp.id` equal to the host | Ran it. That a changed host orphans existing passkeys is the WebAuthn rule, not run |
| The origin the browser reports must be the `baseURL` origin, or an origin listed exactly in `trustedOrigins`, or one of `options.origin` when that is set. The server decides this from its configuration, never from the request, so a proxy in front changes nothing as long as `PUBLIC_URL` is the address people open | `passkey:37-51` | Checked at source |
| A sign-in whose origin was `app://aios` or another site was refused with 403 `INVALID_ORIGIN`. The same sign-in was accepted by a server that lists `app://aios` in `trustedOrigins` | `p4-passkey.mjs` | Ran it. The refusal came from Better Auth's request origin check, which runs before the passkey check |
| A banned user's passkey sign-in was refused with `BANNED_USER`. Our removal bans, so a removed member's passkey stops working | `p4-passkey.mjs`, "sign in after ban" | Ran it |
| The desktop window cannot run a passkey ceremony at all. On `app://aios` in Electron 45.5.0, `navigator.credentials.create` and `.get` both fail at once with `SecurityError`: public-key credentials are only for `https` origins, `http` on `localhost`, or extension pages. This holds for every relying-party id tried | `electron-spike/main.cjs`, output in `p4-electron.out`; the window origin is `APP_ORIGIN` in `apps/desktop/src/transport/forward.ts:3` | Ran it, macOS on Apple Silicon |
| Passkey sign-in still reaches the desktop app in Connect mode, because sign-in there happens in the system browser at the server's own `https` address and the app gets its session through the approval page | spec, "Calls made in this design", desktop app; `apps/server/src/auth/auth.ts:525-541` | Inferred from the two sources. Not run |
| The Electron plugin issues a desktop code after `/passkey/verify-authentication` when the request carries the desktop query or the transfer cookie. Our before-hook refuses that query and cookie on every path but the approval and the exchange, and it is written by exclusion, so a new passkey path is covered | research record, phase 3, "Sign-in from the desktop app"; `auth.ts:527-541` | Read. The walk in `desktop.test.ts` would cover the new paths only once the plugin is added |
| Standalone mode has no sign-in screen (owner decision of 2026-12-01), so passkey sign-in has no place there | spec, "Owner decisions" | Checked at source |
| Electron 45 has `app.configureWebAuthn` for Touch ID and platform passkeys on macOS. Platform passkeys need an Associated Domains entitlement tied to one real domain, which a self-hosted server cannot supply, and they ignore the `prf` extension | `node_modules/.pnpm/electron@45.5.0_supports-color@7.2.0/node_modules/electron/electron.d.ts:1147-1229` | Checked at source. Not run. It would not change the row above, since the page's scheme is refused first |
| Passkey unlock of the personal space: nothing here changes what the spec says. The desktop window cannot make or use a passkey, and Electron's platform passkeys do not provide `prf`. The passphrase stays the dependable method | the two rows above; spec, "Constraints" and "Open and unverified" | Confirmed for macOS Electron. Windows was not run |
| A passkey sign-in is not counted by our per-account attempt limit, which covers password checks only. The sign-in audit would record the path as the method | `apps/server/src/auth/auth.ts:108-121`, `:230-245`; `p4-passkey.mjs` printed the path the session hook saw | Ran it for the path. Read the rest |
| The defaults ask for user verification as "preferred", not "required", and take no attestation | options printed by `p4-passkey.mjs`; `passkey:263-264` | Ran it |

## Providers to test

| Finding | Source | Status |
|---|---|---|
| Keycloak 26.8 is already the identity provider of the browser tests for OpenID Connect, in CI. No test signs in through a real Entra or Google tenant | `deploy/README.md:197`; `apps/web/e2e/keycloak/` | Checked at source |
| Phase 3 did not run single sign-on from the app against Keycloak. The server takes a provider's issuer only over `https` unless the host is `localhost`, `127.0.0.1` or `[::1]`, so Keycloak needs its own `https` name whose certificate the server's container trusts | `../../plans/completed/2026-12-01-phase-3-desktop-app.md:810`; `packages/core/src/config/env.ts:25-36` | Checked at source |
| That `https` rule is ours and covers the OpenID Connect issuer. The plugin itself puts no scheme rule on a SAML sign-in URL, which the browser visits and the server never fetches | `packages/core/src/config/providers.ts:7`; `sso:3447-3454` | Checked at source |
| Entra: SCIM runs about every 40 minutes after a longer first cycle. "Provision on demand" pushes one user at once | learn.microsoft.com/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups | Checked at source |
| Entra sends `active` false, not DELETE, when a user is unassigned from the app, soft-deleted or blocked from sign-in. DELETE comes only when the user is permanently deleted, about 30 days after a soft delete, and not at all for a user who was unassigned first | learn.microsoft.com/entra/identity/app-provisioning/how-provisioning-works, "Deprovisioning" | Checked at source |
| Entra's default disable request is `{"op":"Replace","path":"active","value":"False"}`: a capital `Replace` and the string `"False"`. The plugin accepted it and deactivated the user | learn.microsoft.com/entra/identity/app-provisioning/application-provisioning-config-problem-scim-compatibility; `p4-scim.mjs` step 3 | Ran it against the plugin with the documented body |
| Entra's group requests: member add and remove in its older shape (`"op":"Remove","path":"members","value":[{"value":id}]`) worked. A group create that carries Entra's legacy schema marker was refused with 400 until `compatibility.microsoftEntra.acceptLegacyGroupSchema` was set | `p4-scim-entra.mjs`; `scim:7594` | Ran it. The legacy marker's exact text was written from memory of Microsoft's example, not re-read |
| Entra matches users by `externalId`, which it fills from `mailNickname` by default, and sends the user principal name as `userName`. The matching attribute can be changed in the attribute mappings | the same Microsoft tutorial, "Design your user and group schema" and Example 1 | Checked at source |
| Entra's OpenID Connect `sub` is different for each application and is not a directory attribute, so a SCIM `externalId` can never equal it. The `oid` claim is the user's object id, the same for every application | learn.microsoft.com/entra/identity-platform/id-token-claims-reference | Checked at source |
| Entra needs the SCIM endpoint on `https`, reachable from Microsoft's cloud, with a long-lived bearer token in its "Secret Token" field. Its test connection fetches a random user and group | the same Microsoft tutorial, "General" and "Handling endpoint authentication" | Checked at source |
| Entra SAML: by default it signs the assertion only, with SHA-256, with a certificate valid for three years. The default NameID is the user principal name | learn.microsoft.com/entra/identity/enterprise-apps/certificate-signing-options, tutorial-manage-certificates-for-federated-single-sign-on, and identity-platform/saml-claims-customization | Checked at source |
| Okta deactivates with a PATCH that has no path and a value object, `{"op":"replace","value":{"active":false}}`. The plugin accepted that shape | `p4-scim.mjs` step 3b for the plugin. The Okta shape is from memory | Ran it against the plugin. Okta's side is not verified |
| Okta creates a user again when its lookup by `userName` finds none. The plugin then reuses the same user when the `externalId` matches | better-auth.com/docs/plugins/scim, "Handle activation and deletion" | Reported for Okta. The plugin's side ran in step 7 |
| Keycloak has no SCIM client of its own. Sending SCIM from it needs a community extension | general knowledge | Not verified |
| Authentik ships both a SAML provider and an outgoing SCIM provider, and runs in a container | general knowledge | Not verified |
| Google Workspace offers custom SAML apps. Its automatic provisioning is limited to a catalogue of supported apps, so it cannot push SCIM to an arbitrary server | general knowledge | Not verified |
| Okta and Entra tiles start sign-in at the identity provider. With the plugin's default that sign-in is refused, so the tile would show an error unless it links to our sign-in page | `sso:1519-1522`; step h | Ran it for the refusal. The tile behaviour is general knowledge |

## What the plan must decide

Each has a recommendation. None reopens an owner decision.

1. **How a SAML provider is given at deploy time.** Recommend a second variable, `AUTH_SAML_PROVIDERS`, shaped like `AUTH_OIDC_PROVIDERS`: the same `id`, `domains`, `join`, `defaultRole`, `trusted` and `label`, plus either the metadata XML or the three fields (entity ID, sign-in URL, certificate). Ids must be unique across both lists. Take metadata as text or a mounted file, not as a URL the server fetches at start, so start-up needs no network and a certificate change is a visible configuration change.
2. **Which SAML options are fixed.** Recommend, for every provider: `wantAssertionsSigned: true`, `saml.algorithms.onDeprecated: "reject"`, `saml.requireTimestamps: true`, identity-provider-started sign-in off, single logout off. Each is a safer value than the default, and single logout would also need a change to the content security policy.
3. **The join rule for SAML.** Recommend one provider-neutral rule, with the OpenID Connect check of the ID token's verified email kept for that protocol only. For SAML the only voucher for an address is `trusted`, so refuse at start a SAML provider that is not trusted, with a message, in place of a provider that silently admits nobody.
4. **The SAML account key.** The NameID is the key. Recommend the deployment guide tells administrators to send a persistent NameID and the email as an attribute. With an email NameID, a renamed person arrives as a new account and is refused as `ACCOUNT_EXISTS`.
5. **Where our removal code is called from.** Recommend splitting `removeMember` into the caller checks and a caller-free core that takes an adapter: ban, delete the `member` and `teamMember` rows, delete grants. Call that core from `identity.reconcileUser` with the supplied `database`, so it commits or rolls back with the SCIM change. Drop keys in the same callback (it is in memory, and a needless drop only costs an unlock). This meets "within one request", and it ran in 8 ms on PGlite.
6. **Where the SCIM audit rows are written.** Not inside the callback: on PGlite a write on the app's own handle waits for the transaction that is waiting for it. Recommend the existing global `hooks.after`, on the `/scim/v2/Users` paths, once the request has succeeded.
7. **What reactivation does.** The plugin restores nothing. Recommend: `active` true lifts only a ban that deactivation set (mark it by its reason), and the person rejoins by the same rule as a first arrival. Their old team memberships are gone, which follows from the decided revocation. Entra sends `active` false for a blocked sign-in too, so a short suspension costs the person their teams. Say so in the guide.
8. **How a SCIM-made user signs in.** Today they cannot (`ACCOUNT_EXISTS`). Recommend pairing a provider with a SCIM connection in configuration and using `acquireActiveSCIMUserLink` in `resolveUser` for paired providers. The link key must be a value both sides send: for SAML the NameID, for Entra OpenID Connect the `oid` claim, never `sub`. The guide must tell an Entra administrator to map `externalId` to `objectId`.
9. **Email changes pushed by SCIM.** They skip the endpoint hook that drops keys. Recommend a `user.update` database hook, or the reconcile callback, that drops the user's keys when the email changes, to keep the spec's rule.
10. **Groups.** The skeleton asks for users created and deactivated, not groups. Recommend issuing tokens with the two user scopes only, so group calls answer 403, and leaving team mapping for later.
11. **Where a SCIM token comes from.** Recommend the static deploy-time connection first (`AUTH_SCIM_TOKEN` or its `_FILE`), to match "configured at deploy time", and the managed catalogue only together with the UI work, since it needs a new secret (`credentialHashSecret`), three tables and our own routes.
12. **A request ceiling for SCIM.** Add a `rateLimit.customRules` entry for the SCIM paths, per the rule in `.claude/rules/server.md`. A first Entra cycle from one address would pass 100 requests in 10 seconds.
13. **Which side wins between deploy-time and stored providers.** The plugin already makes deploy-time win. Recommend keeping that, showing deploy-time providers in the UI as read-only, and refusing to start (or logging loudly) when a deploy-time id equals a stored row's id.
14. **How the UI reaches the provider API.** Recommend keeping the plugin's five provider paths closed over HTTP, as the admin paths are, and adding our own routes that call `auth.api` after our own checks, write the audit log, apply our `https` rule, and store the join fields as `additionalFields`. Set `organizationId` on every stored provider so access follows the role and not whoever created it. `resolveUser` then reads a stored provider's rule through its `database` argument.
15. **Stored client secrets.** A stored OpenID Connect provider keeps its client secret as plain text in the auth schema, so in backups. Recommend saying so in the deployment guide and offering SAML first in the UI, where a provider needs no secret unless requests are signed.
16. **Passkeys on or off.** Recommend a deploy-time switch, off by default, consistent with "all configurable at deploy time". A passkey signs in without the identity provider, so an organization that relies on its provider's rules must be able to leave it off.
17. **Passkey settings.** Recommend leaving `rpID` and `origin` unset so both follow `PUBLIC_URL`, never listing `app://aios` or `aios:/` as a passkey origin, registering only from the web UI, hiding the passkey controls in the desktop window, and adding a method name for the sign-in audit.
18. **Error pages.** Recommend the sign-in page passes `errorCallbackURL`, and sets `onAPIError.errorURL`, so a refused SAML response lands on our page with an explanation, as authorize refusals already do.

## For the owner

1. **Who may add or change an identity provider in the UI.** Whoever can add a trusted provider for a domain can sign in as anyone in that domain, the owner included.
   - Owners only. Costs: an organization with one owner has one person who can do it.
   - Owners and administrators, with no limits. Costs: an administrator can become the owner by adding a provider. This breaks the rule the code already keeps, that only an owner may act on an owner or an administrator.
   - Administrators too, but only an owner may mark a provider trusted or set it to admit everyone. Costs: more rules to build and test.
   - Recommendation: owners only. The spec's sentence says "an administrator", so this narrows it.
2. **Whether being pushed by the directory makes someone a member.**
   - Yes: a SCIM create adds the person as a member with the default role at once. They appear in member lists and can be put in teams before they first sign in. Costs: everyone the directory assigns is a member, whatever the provider's `join` setting says.
   - No: SCIM only prepares the account, and the person joins at first sign-in by the provider's `join` rule. Costs: an invite-only provider still needs an invitation per person, which is the work SCIM was meant to remove.
   - Recommendation: yes. An administrator who connects a directory has already chosen who gets in.

## Spikes the plan should schedule

- **SAML against a real provider.** Keycloak first, since CI already runs it: one realm, one SAML client, sign-in through the web UI. Settles the attribute names, the NameID format and whether Keycloak's default signatures pass `wantAssertionsSigned`.
- **Entra, by hand.** A test tenant with a non-gallery application: SAML sign-in, then SCIM with "provision on demand", then block the user and read what arrives and when. Needs a public `https` address for the server. Settles the real request bodies, the legacy group marker, and the time from block to lost access.
- **The removal core through `createAuth`.** The in-transaction revocation ran on a bare instance. Run it through this server with the connector's token tables present, on PGlite and PostgreSQL, and assert that the next request with the old cookie and the old refresh token is refused.
- **`acquireActiveSCIMUserLink` inside our `resolveUser`.** Not run. Settles whether a SCIM-made user signs in, and what a deactivated one sees.
- **Runtime providers with `additionalFields` and `guardProviderMutation`.** Not run. Settles whether our join fields round-trip and whether a guard can enforce the owner-only rule as a second layer.
- **Passkey in real browsers behind the proxy.** Chromium, Safari and Firefox against the compose stack at its `https` name, with a platform authenticator. The run here used a software authenticator and no browser.
- **Passkey through the desktop approval page.** Sign in with a passkey in the system browser, approve, and confirm the app gets its session and no code is issued any other way.
- **SCIM load.** A first cycle of a few hundred users from one address against the chosen ceiling, on PostgreSQL.
- **Signed requests and encrypted assertions**, only if a target provider requires them.

## Not checked

- PostgreSQL. Every run was on PGlite in memory.
- Anything through this repository's `createAuth`, hooks, rate-limit rules, session gate or web UI. No repository test suite was run.
- Okta, Authentik and Google Workspace behaviour. Those rows are from memory and marked so.
- Single logout, encrypted assertions, signed sign-in requests, domain verification, connection decommissioning and credential rotation.
- Wrapping attacks beyond the one shape tried, and whether newer advisories exist than `npm audit` knew on 2026-12-01.
- WebAuthn in Electron on Windows, and `app.configureWebAuthn`.
- How the Better Auth documentation site describes SAML options. The package source was read in its place. The SCIM page was read and agrees with the source.
- Live assistant sandboxes, which removal must also end in a later phase.

## Four decisions, researched (2026-12-02)

The review of the identity plan raised four decisions for the owner. A researcher looked for what standards and comparable products do. Every source below was fetched on 2026-12-02 by that researcher. This section records them as given, each with its address. None was fetched again when the section was written, so each is "Reported". The owner's choices are in `../../plans/completed/2026-12-02-phase-4-identity.md`, "Decided by the owner (2026-12-02)".

### D1. How the directory treats existing owners and administrators

| Finding | Source, fetched 2026-12-02 |
|---|---|
| RFC 7643 section 3.1: `externalId` "MUST be a stable, non-reassignable identifier" | https://www.rfc-editor.org/rfc/rfc7643.html |
| RFC 7644 section 3.5.1: for an immutable attribute the "input value(s) MUST match, or HTTP status code 400 SHOULD be returned". Read-only values "SHALL be ignored" | https://www.rfc-editor.org/rfc/rfc7644.html |
| Microsoft: "Never use claims like `email`, `preferred_username` or `unique_name` to store or determine whether the user in an access token should have access to data" | https://learn.microsoft.com/en-us/entra/identity-platform/claims-validation |
| Microsoft, emergency access: "Create two or more emergency access accounts. These accounts should be cloud-only accounts ... that aren't federated or synchronized" | https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-emergency-access |
| Slack: an admin's SCIM token "cannot take action on Owners" | https://docs.slack.dev/admins/scim-api/ |
| Slack: "No one can deactivate the Workspace Primary Owner" | https://slack.com/help/articles/204475027 |
| LaunchDarkly: "You cannot deactivate an owner." and "Any attempt to update an existing owner's email address using SCIM is silently ignored." | https://launchdarkly.com/docs/home/account/scim-troubleshooting |
| GitHub managed users: the setup user is "the only user account in the enterprise that is not SCIM-provisioned" | https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/understanding-iam-for-enterprises/getting-started-with-enterprise-managed-users |
| Google Workspace: super admins "bypass SSO" | https://knowledge.workspace.google.com/admin/apps/super-administrator-sso |
| Entra: "If a user that was previously in scope for provisioning is removed from scope, including being unassigned, the service disables the user" | https://learn.microsoft.com/en-us/entra/identity/app-provisioning/how-provisioning-works |

### D2. What comes back when a deactivated person's address is pushed again

| Finding | Source, fetched 2026-12-02 |
|---|---|
| NIST SP 800-63B-4 section 4.5: "CSPs SHALL promptly invalidate authenticators when a subscriber account ceases to exist". Section 4.3: "The CSP SHALL suspend, invalidate, or destroy compromised authenticators" | https://pages.nist.gov/800-63-4/sp800-63b/events/ |
| Okta: "Okta doesn't send a request to delete the user resource" | https://developer.okta.com/docs/concepts/scim/ |
| Entra sends `active` false for a user who is unassigned, out of scope, disabled or soft-deleted, and DELETE only at hard delete, "30 days after they're soft-deleted" | https://learn.microsoft.com/en-us/entra/identity/app-provisioning/how-provisioning-works |
| GitHub: a soft deprovision is reversible. A hard one deletes tokens and keys | https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/provisioning-user-accounts-with-scim/deprovisioning-and-reinstating-users |
| Slack: a re-pushed address fails until "the existing user email address must be updated manually in Slack to free up the email" | https://docs.slack.dev/admins/scim-api/ |

### D3. Whether the paired provider admits people the directory has not pushed

| Finding | Source, fetched 2026-12-02 |
|---|---|
| Docker: "Disable JIT if you want SCIM to be the source of truth for provisioning." | https://docs.docker.com/security/provisioning/just-in-time/ |
| Clerk, July 2026: a switch per connection. A blocked sign-in fails with `saml_jit_provisioning_disabled` | https://clerk.com/changelog/2026-07-07-disable-jit-provisioning |
| WorkOS: just-in-time provisioning is on by default and can be turned off | https://workos.com/docs/user-management/jit-provisioning |
| GitLab: "When you enable SCIM, this does not automatically remove existing users who do not have a SAML identity." | https://docs.gitlab.com/user/group/saml_sso/scim_setup/ |
| Entra: "automatically synchronizes user and group objects on a forty-minute interval" | https://learn.microsoft.com/entra/identity/app-provisioning/configure-automatic-user-provisioning-portal |

### D4. Who may remove another person's passkeys

| Finding | Source, fetched 2026-12-02 |
|---|---|
| NIST SP 800-63B-4 section 4.6: "The CSP SHOULD notify the subscriber when an authenticator is invalidated" | https://pages.nist.gov/800-63-4/sp800-63b/events/ |
| Entra roles: an Authentication Administrator may "Set or reset any authentication method ... for nonadministrators and some roles". A Privileged Authentication Administrator may do so "for any user, including Global Administrators" | https://learn.microsoft.com/entra/identity/role-based-access-control/permissions-reference |
| Google Workspace: "You can add or remove a user's security keys and remove their passkeys." and "Admin log events adds an entry each time you revoke a passkey." | https://knowledge.workspace.google.com/admin/security/manage-a-users-security-settings |
| Chrome: deleting a passkey on the server "leaves the passkey in the passkey provider untouched" | https://developer.chrome.com/docs/identity/webauthn-signal-api |

### Versions

| Finding | Source, fetched 2026-12-02 |
|---|---|
| Better Auth 1.7.29 was the latest stable release on 2026-12-02 | https://github.com/better-auth/better-auth/releases |
| Better Auth's security release of November 2026 was fixed in 1.7.16 | https://vercel.com/kb/bulletin/better-auth-november-2026-security-release |

### Not found

- Any official 1Password, Bitwarden or Okta text on how a directory treats owners, or on an administrator resetting another person's sign-in factors.
- Any CISA or NIST text on break-glass accounts.

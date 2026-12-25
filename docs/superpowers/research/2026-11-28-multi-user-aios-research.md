# Multi-user AIOS: research record

Date: 2026-11-28. This records what was found while designing the multi-user product, where each finding came from, and how far it was checked. The design is `../specs/2026-11-28-multi-user-aios-design.md`.

Status words:

- **Ran it:** a prototype or command produced the result.
- **Checked at source:** the cited page or file was read directly for this claim.
- **Reported:** a researcher read the source and reported it. Nobody re-read it.
- **Not verified:** stated by a secondary source, or inferred.

Versions and product behaviour change. Re-check anything here before a later phase depends on it.

## Who runs the assistant

| Finding | Source | Status |
|---|---|---|
| Third-party products may not offer claude.ai login or rate limits without Anthropic's approval | code.claude.com/docs/en/agent-sdk/overview | Checked at source |
| Routing Claude Code to non-Claude models through a gateway is not supported | code.claude.com/docs/en/llm-gateway | Checked at source |
| The Agent SDK starts a bundled `claude` process per session and needs about 1 GiB of memory per agent | code.claude.com/docs/en/agent-sdk/hosting | Reported |
| The SDK loads `SKILL.md` skills from the file system | code.claude.com/docs/en/agent-sdk/skills | Reported |
| The SDK authenticates with an Anthropic key, or Bedrock, Vertex or Foundry credentials | code.claude.com/docs/en/agent-sdk/overview | Reported |
| Shell-running steps are safe only inside an isolation boundary with a credential-injecting proxy outside it | code.claude.com/docs/en/agent-sdk/secure-deployment | Reported |
| Managed Agents is beta. Its self-hosted service needs an access request and lacks some features | platform.claude.com/docs/en/managed-agents/self-hosted | Reported |
| The SDK's `spawnClaudeCodeProcess` option lets the host start the process elsewhere and speak to it over standard input and output | code.claude.com/docs/en/agent-sdk/typescript | Reported |

## Connecting a person's own AI client

| Finding | Source | Status |
|---|---|---|
| The MCP authorization spec requires protected resource metadata and OAuth 2.1. Client ID metadata documents are recommended and dynamic registration is deprecated | modelcontextprotocol.io/specification/latest/basic/authorization | Reported |
| Hosted clients call from the vendor's cloud and need a public endpoint, an IP allowlist or a tunnel | support.claude.com/en/articles/11175166, help.openai.com/en/articles/12584461 | Reported |
| A Claude Team or Enterprise owner can add a custom connector once, and members then connect and sign in | claude.com/docs/connectors/custom/add-unlisted | Reported |
| Claude Code can have a server pushed through managed settings, leaving the user only a sign-in | code.claude.com/docs/en/managed-mcp | Reported |
| MCP prompts appear as slash commands in Claude Code. Skills over MCP exists and is beta there | code.claude.com/docs/en/mcp | Reported |

## Better Auth

Versions: `better-auth` 1.7.28, `@better-auth/sso` 1.7.28, on PGlite 0.6.0 through Kysely 0.29.9's built-in dialect. The prototype is in `better-auth-prototype/`. Run it with `npm install` then `node run.mjs`.

| Finding | Status |
|---|---|
| Organization, teams, SSO, SCIM, passkey and JWT all migrate and run on PGlite | Ran it |
| The MCP plugin migrates and runs on PGlite | Ran it in phase 2's Task 1, 2026-11-30, not in this prototype: see the Task 1 rows under Phase 2 research. No prototype file uses it, and in 1.7.28 it is a separate package |
| `schemaName: "auth"` puts every Better Auth table in that schema on PGlite | Ran it |
| `database.transaction: true` is required. Without it every SSO sign-in that uses `resolveUser` fails | Ran it |
| `disableSignUp: true` blocks sign-up over HTTP and through `auth.api` | Ran it |
| `createInvitation` works with no mail sender configured | Ran it |
| An invitation can be accepted with no mail transport | Ran it |
| A custom admin role without the impersonate permission refuses impersonation, and `disabledPaths` returns 404 for the route | Ran it |
| `removeMember` does not end the removed member's sessions | Ran it |
| After `revokeUserSessions`, `getSession` still returns the user from the cookie cache. `disableCookieCache: true` returns null | Ran it |
| `banUser` revokes that user's sessions | Ran it |
| A `session.delete.after` database hook fires on `revokeUserSessions`, `banUser` and password change | Ran it |
| `allowUserToCreateOrganization` returning false refuses a second organization | Ran it |
| An SSO provider with a join rule written in `resolveUser` and `provisionUser` admits or refuses users as intended, against a mock provider | Ran it |
| SSO users arrive with `emailVerified: false` | Ran it |
| `defaultSSO` providers cannot be edited through the runtime provider API | Reported, from /docs/plugins/sso |
| The admin plugin's default role can impersonate, set passwords and emails, and update arbitrary fields | Reported, from /docs/plugins/admin |
| The MCP plugin defaults `refreshTokenReuseInterval` to 30 seconds | Reported, from /docs/plugins/mcp |
| The Electron integration signs in through the system browser with a custom scheme and PKCE, and stores sessions in a file by default | Reported, from /docs/integrations/electron |
| Audit logs and self-service SSO onboarding belong to Better Auth's paid Infrastructure service | Reported |

Where the Better Auth skills disagree with the installed 1.7.28 package, the package is right:

- `getInvitationURL` does not exist.
- The organization plugin's lifecycle hooks key is `organizationHooks`, not `hooks`.
- Custom rate-limit storage uses `consume`, not `get` and `set`.

Not verified: real identity providers, PostgreSQL in a container, the reset-by-mail flow, and whether an email change is visible to a hook.

## Phase 2 research (2026-11-30)

Done before the phase 2 plan was written. "Read" means the page or package file was read this day. "Ran it" means a command or a scratch instance produced the result. "Reported" means a researcher read it and nobody re-read it.

| Finding | Source | Status |
|---|---|---|
| `better-auth` 1.7.28 has no `mcp` plugin export. MCP support is `@better-auth/mcp` with `@better-auth/cimd`, on `@better-auth/oauth-provider`, each published at 1.7.28 | `node_modules`, `npm view` | Ran it |
| Dynamic registration is off unless enabled. `refreshTokenReuseInterval` defaults to 30 s under `mcp()` and can be 0. The JWT plugin's `/token` route should be disabled | better-auth.com/docs/plugins/mcp | Read |
| The consent page gets the signed authorize query and posts `{ accept, scope, oauth_query }` to `/oauth2/consent`. A granted subset of scopes is allowed | `@better-auth/oauth-provider` 1.7.28 source | Reported |
| No API revokes every grant of a user. The refresh grant does not check a ban. A JWT access token cannot be revoked | same | Reported |
| The package has no callbacks for consent or token issue | same | Reported |
| Discovery advertises `client_id_metadata_document_supported: true` and auth method `none` only with `cimd()` installed. The protected-resource document is served at the site root, outside `/api/auth` | scratch instance | Reported as run |
| The current MCP revision is 2026-07-28 and has no sessions. `@modelcontextprotocol/server` is 2.4.0, takes a web `Request`, and ships the skills extension as a beta | modelcontextprotocol.io, `npm view`, a smoke test | Reported as run |
| Claude Code's client is `https://claude.ai/oauth/claude-code-client-metadata`, a public client with redirects `http://localhost/callback` and `http://127.0.0.1/callback` | `curl` of the document | Ran it |
| Claude uses a metadata document only when discovery has both values in the row above. Otherwise it falls back to dynamic registration | claude.com/docs/connectors/building/authentication | Reported |
| Cursor documents dynamic registration or a typed-in client id, with fixed redirects `http://localhost:8787/callback` and `https://www.cursor.com/agents/mcp/oauth/callback`. It does not mention metadata documents. The page now redirects to docs.grok.com | cursor.com/docs/context/mcp | Read |
| MCP prompts show as slash commands in Claude Code only. VS Code does not expose them in Copilot sessions | vendor pages | Reported |
| claude.ai and Claude Desktop connectors call from `160.79.104.0/21`. Claude's tunnel is an Enterprise-only preview | claude.com/docs, support.claude.com | Reported |
| Claude Code's `managedMcpServers` refuses an address that is not `https` | code.claude.com/docs/en/managed-mcp | Reported |

Not verified: any sign-in from a live client, which protocol revision each client sends, and the Codex and ChatGPT rows.

Phase 2's Task 1, 2026-11-30: `jwt()`, `mcp()` and `cimd()` at 1.7.28 inside the server's `createAuth`, run by `apps/server/src/connector/provider.test.ts` on PGlite 0.6.0 and on PostgreSQL in the test container.

| Finding | Status |
|---|---|
| The migrations create `oauthClient`, `oauthRefreshToken`, `oauthAccessToken`, `oauthConsent`, `oauthResource`, `oauthClientResource`, `oauthClientAssertion` and `jwks` in schema `auth`, on both engines. Every statement fits the three shapes `authStatements` accepts | Ran it |
| Migrating a database built without the three plugins, with a user in it, adds those tables and keeps the user, on both engines | Ran it |
| `aios_app` is refused `select` on `auth."oauthRefreshToken"` | Ran it |
| Before the tables exist, the start-up resource seed fails quietly: 1.7.28 logs a missing table at debug level, so no `could not seed resources` line appears. Other seed errors log at error level | Ran it, and read in `@better-auth/oauth-provider` 1.7.28 source |
| The provider starts without `openid` in `scopes` | Ran it |
| `/.well-known/oauth-authorization-server/api/auth`, through `auth.handler`, answers with `client_id_metadata_document_supported: true`, `none` among the token auth methods, no `registration_endpoint`, and exactly the four configured scopes | Ran it |
| Discovery also lists the `client_credentials` grant, one of the provider's default grant types | Ran it |
| With `"/token"` in `disabledPaths`, `GET /api/auth/token` answers 404 to a signed-in session | Ran it |

Phase 2's Task 2, 2026-11-30: scratch tests through `createApp`, with the kit serving a test client's metadata document, on PGlite 0.6.0 and on PostgreSQL in the test container.

| Finding | Status |
|---|---|
| An `APIError` thrown from the `customAccessTokenClaims` option refuses the whole token response with that error, on the code exchange and on a refresh. No refresh row is written, and the refresh token presented is not rotated | Ran it |
| When the authorize request names no `resource`, the code exchange issues an opaque access token and a refresh token without calling `customAccessTokenClaims`. `customTokenResponseFields` is called on that path too, before either row is written, so the issue guard lives there | Ran it, and read in `createUserTokens` in `@better-auth/oauth-provider` 1.7.28 |
| A global `hooks.before` sees `/oauth2/consent`, as it sees `/oauth2/authorize` and `/oauth2/token` | Ran it |
| The `/oauth2/consent` request writes the `oauthConsent` row and then issues the code. Only that endpoint and `/oauth2/authorize` read consents, so a global `hooks.after` on `/oauth2/consent` deletes the row and the code still exchanges, on both engines. Kept until the exchange, a consent whose code was never exchanged let the next authorize, `prompt=none` included, return a code with no page | Ran it, and read in `consentEndpoint` and `authorizeEndpoint` in `@better-auth/oauth-provider` 1.7.28 |
| `POST /api/auth/oauth2/token` with no `Origin` header and no cookie passes Better Auth's origin check and answers 200 | Ran it |

Phase 2's Task 3, 2026-11-30: a scratch test through `createApp` on PGlite 0.6.0 and on PostgreSQL in the test container.

| Finding | Status |
|---|---|
| A client written with the adapter at start-up, with no session, works: an `oauthClient` row (`clientId: "cursor"`, `tokenEndpointAuthMethod: "none"`, `requirePKCE: true`, the two grants, the four scopes) and an `oauthClientResource` row whose `resourceId` is `MCP_RESOURCE` itself complete authorize, consent and token. The access token's `aud` is `MCP_RESOURCE` and its `client_id` is `cursor`, on both engines | Ran it |
| The link row `cimd()` writes for a metadata-document client also carries the resource identifier as `resourceId`, not the `oauthResource` row's id. `cimd()` leaves `requirePKCE` and `applicationType` null | Ran it |

Phase 2's Task 4, 2026-11-30: the built `dist/main.js` on PGlite with `AUTH_OAUTH_CLIENT_HOSTS=unreachable.invalid`, sent authorize requests by `curl` with a browser's `Accept: text/html` and `Sec-Fetch-Mode: navigate`.

| Finding | Status |
|---|---|
| A metadata-document client the server cannot read, and one on an unlisted host, do not reach `/api/auth/error`. Authorize answers 400 `application/json`, `{"error":"invalid_client"}` with a description, which a browser shows raw. `onAPIError.errorURL` does not apply: `cimd()` throws from client lookup instead of redirecting | Ran it |
| A refused client that does redirect (`client_disabled`) lands on Better Auth's own HTML page at `/api/auth/error` | Ran it |
| An after-hook sees that thrown error in `ctx.context.returned`, but a thrown `ctx.redirect` keeps the endpoint's 400: the dispatcher answers with the first status. Returning a `Response` from the hook gives the 302 | Ran it, and read in `better-auth` 1.7.28 `api/dispatch.mjs` and `better-call` 1.4.6 `toResponse` |
| A pre-registered client's loopback redirect `http://127.0.0.1/callback` matches on any port | Ran it |

Phase 2's Task 8, 2026-11-30: a scratch test through `createApp`, with a temporary branch in the global `hooks.after`, on PGlite 0.6.0 and on PostgreSQL in the test container.

| Finding | Status |
|---|---|
| The global `hooks.after` sees `/oauth2/consent`, `/oauth2/token` and `/oauth2/revoke`. On consent the session names the user and the signed `oauth_query` names the client. On a code exchange `ctx.context.returned` is the token response, whose JWT access token carries `sub`, and `ctx.body` carries `grant_type` and `client_id`. A refusal arrives as an `APIError` | Ran it |
| An audit write through `withSystem` from that hook completes on all three paths on PGlite: none of them holds Better Auth's transaction when the after-hooks run | Ran it, and read in `better-auth` 1.7.28 `api/dispatch.mjs` |
| `/oauth2/revoke` names no user. It answers 200 with nothing revoked when a client presents another client's refresh token, and 400 for an unknown token or a second revoke of the same one, which deletes that client's whole refresh family for the user | Ran it |
| The provider stores a refresh token as the unpadded base64url SHA-256 of its value (`storeTokens: "hashed"`, the default). A revoke sets `revoked` on the row and keeps it, and a refresh does the same to the row it rotates, so live rows are those with `revoked` null | Ran it, and read in `createRefreshToken` and `revokeRefreshToken` in `@better-auth/oauth-provider` 1.7.28 |

From phase 2's acceptance run (2026-11-30): the built image in a scratch compose stack at `https://aios.localhost:9443` under Podman, driven by a scripted client (Node's `fetch`) with a client from `AUTH_OAUTH_CLIENTS`. No real AI client was run.

| Finding | Status |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` answers 200 with `resource` `<PUBLIC_URL>/mcp` and `authorization_servers` `<PUBLIC_URL>/api/auth` | Ran it |
| `POST /mcp` with no token answers 401 with `WWW-Authenticate: Bearer resource_metadata="<PUBLIC_URL>/.well-known/oauth-protected-resource/mcp"` | Ran it |
| `POST /api/auth/oauth2/register` answers 403, `{"error":"access_denied","error_description":"Client registration is disabled"}` | Ran it |
| The authorization-server document advertises `introspection_endpoint`, which answers 404 because `/oauth2/introspect` is in `disabledPaths` | Ran it |
| A `fetch` to `/oauth2/authorize` with a session cookie and no `Accept: text/html` answers 200 with a JSON `url` naming `/consent`, not a 302 | Ran it |
| Authorize, consent and token through the compose stack's proxy complete for a pre-registered client. The token response has `expires_in` 300 and no refresh token when `offline_access` is not asked for | Ran it |
| `initialize` with protocol `2025-11-25` answers that version. `tools/list` names the six tools. Another team's note and a personal note by id answer "Not found." | Ran it |
| After the person signs out of the web UI, the existing access token still serves `whoami` | Ran it |
| `AUTH_OAUTH_CLIENTS` in `deploy/.env` in single quotes reaches the container as the JSON text, and a shell value of a variable wins over `.env` | Ran it, with `podman compose config` |
| Node 24 resolves `aios.localhost` to `::1` and `127.0.0.1`, and trusts Caddy's root through `NODE_EXTRA_CA_CERTS` | Ran it |
| Codex picks a metadata document when the server supports one, hosted under `https://chatgpt.com/oauth/codex/` | Read, learn.chatgpt.com/docs/extend/mcp |
| Cursor's MCP page redirects to docs.grok.com, which documents `auth.CLIENT_ID` and the redirects `http://localhost:8787/callback` and `https://www.cursor.com/agents/mcp/oauth/callback` | Read |
| VS Code's MCP configuration reference documents an `oauth.clientId` and does not say whether it uses metadata documents | Read, code.visualstudio.com/docs/agents/reference/mcp-configuration |
| Anthropic lists `160.79.104.0/21` and `153.61.208.0/20` as outbound addresses for MCP calls. OpenAI publishes `https://openai.com/chatgpt-connectors.json` | Read, platform.claude.com/docs/en/api/ip-addresses and developers.openai.com/api/docs/guides/ip-addresses |

Not run: acceptance Steps 2 to 6, which need a signed-in Claude Code or the other clients, and every hosted client.

## Phase 3 research (2026-12-01)

Done before the phase 3 plan was written. The labels are those of the phase 2 section. A row marked "Ran it, twice" was run by a researcher and again by the session that wrote this section. The scripts are in `phase-3-scripts/`: `npm install` there, then `SCHEME=app COOKIES=jar npx electron .` for the transport prototype (`COOKIES=native` shows the cookie loss) and `node <name>.mjs` for the others.

### The window and the embedded server

| Finding | Source | Status |
|---|---|---|
| A sandboxed, context-isolated window loaded from `app://aios` reaches a Hono server in a utility process over a Unix socket, through `protocol.handle` in the main process. No process of the app listens on TCP | `transport-main.cjs`, Electron 45.5.0, `lsof` | Ran it, twice |
| `app://aios` is a secure context: `crypto.subtle` is present, WebAssembly compiles, the server's content security policy loads the page and blocks an outside fetch, and client-side routes survive a reload | same | Ran it, twice |
| Bodies of 8 MiB and 50 MiB arrive with a matching SHA-256. 51 MiB gets the server's 413. A multipart upload of an 8 MiB file from disk arrives intact. A streamed response arrives chunk by chunk | same | Ran it, twice |
| Chromium stores no cookie from a response the handler returns, for `app://` and for an intercepted `https://` host. A cookie jar in the main process works and keeps the session cookie out of the page | same, `COOKIES=native` against `COOKIES=jar` | Ran it, twice |
| The handler receives no `Origin`, `Referer` or `Sec-Fetch-Site`. The server refuses any unsafe method whose `Origin` is not its own, so the handler must add it | prototype; `apps/server/src/http/app.ts:75` | Ran it; the server line read here |
| `new URL("app://aios").origin` is `"null"` in Node. Keeping `PUBLIC_URL=http://localhost` and mapping `app://aios` onto it in the handler keeps the server's localhost rules for cookies and unlock | prototype; `packages/core/src/config/env.ts` | Reported |
| A foreign page in the same Electron session reached the handler with a `fetch` and with a form post, and the jar would have attached the cookies. The handler cannot tell callers apart, so it belongs on a session of its own that loads nothing else | prototype (`foreignReachedHandler`) | Ran it, twice |
| A request to the socket without the per-launch token gets 401 | prototype | Ran it |
| On macOS a socket with mode 000 still accepts its owner. The control is a 0700 parent folder made with `mkdtemp`. A socket path may be at most 103 bytes | prototype; nodejs.org/api/net.html | Ran it; the limit is read |
| On Windows a named pipe's default access list gives full control to SYSTEM, administrators and the creator, and read to everyone. Node sets no security descriptor. An administrator can write to the pipe, so the token is the remaining guard | learn.microsoft.com, named pipe security and access rights | Read. Nothing was run on Windows |

### Sign-in from the desktop app

| Finding | Source | Status |
|---|---|---|
| Better Auth's Electron support is `@better-auth/electron` 1.7.28: a server plugin `electron()`, a main-process client, a proxy client for the sign-in page and a preload helper | better-auth.com/docs/integrations/electron, `npm view` | Read |
| The app makes a PKCE verifier and a state value, opens the web sign-in page in the system browser, receives a one-time code on `<scheme>:/auth/callback` and exchanges it at `/electron/token`. The app gets a session of its own, different from the browser's, so its personal space starts locked | `electron-sign-in.mjs`, against a bare Better Auth with the plugin | Ran it |
| The plugin encrypts what it stores with `safeStorage` before it calls the storage we supply. The storage must be synchronous: the plugin does not await it, and the documented async example would read nothing | `@better-auth/electron` 1.7.28 `dist/client.mjs:525-551` | Read here. The async failure is reported |
| The plugin calls the synchronous `safeStorage` functions, which Electron 46 removes. Plugin 1.7.29 and 1.8.0-beta.12 still call them. Phase 3 pins Electron 45 | Electron `docs/breaking-changes.md`, `npm view` | Reported |
| The server refuses the exchange with 403 `INVALID_ORIGIN` until `<scheme>:/` is in `trustedOrigins` | `electron-origin.mjs` | Ran it |
| Single sign-on does not produce the code: the plugin hooks `/callback*` and this server's route is `/sso/callback/:providerId`. The sign-in page must call `/electron/transfer-user` after the provider returns | both packages' `dist` | Read. Not run through single sign-on |
| A second app that registers the same scheme and takes the deep link gets 400 without the verifier. The code is spent before the verifier is checked, so the real app then gets 404. The result is a blocked sign-in, not a stolen one | `electron-sign-in.mjs` | Ran it |
| An app that starts its own sign-in is not stopped: `/electron/transfer-user` hands it a session from a browser that is already signed in, with no page shown | `electron-sign-in.mjs` | Ran it |
| `/electron/transfer-user` answers `{ url, redirect, electron_authorization_code }` and no `aios:` address. The app's client accepts only `<scheme>:/auth/callback#token=`, the base64url of JSON holding the code and the state | `@better-auth/electron` 1.7.28 `dist/index.mjs:182-189`, `dist/client.mjs:240-252` | Read here, in the plan review. Corrected in Task 7: the client accepts `<scheme>://auth/callback#token=`, not the single-slash form |
| The plugin's hook issues a code on nine path prefixes, `/sign-up`, `/verify-email` and `/passkey/verify-authentication` among them, from the query or from a signed `transfer_token` cookie | `dist/index.mjs:200`, `:247-282` | Read here, in the plan review |
| Better Auth checks `Origin` only on a request that carries a cookie, or on an endpoint that forces the check. The app's exchange carries none | `better-auth` 1.7.28 `dist/api/middlewares/origin-check.mjs` | Read here, in the plan review |
| Universal links and app links need a domain the app is entitled to, which a self-hosted server cannot supply | RFC 8252 and platform rules | Inferred, not checked |

### Standalone: secrets, first run and the database role

| Finding | Source | Status |
|---|---|---|
| The pepper wraps the passphrase wrap and every recovery-code wrap. Without it the personal space cannot be opened, and recovery codes do not help | `packages/core/src/keys/user-keys.ts:168,175`, `deploy/README.md` | Reported |
| `loadConfig` takes an environment object, so the app can pass the pepper and generated secrets without putting them in the process environment | `packages/core/src/config/config.ts` | Reported |
| `safeStorage` on Windows does not protect a value from other programs of the same user. On macOS an unsigned or ad-hoc signed build gets inconsistent `safeStorage` and no automatic update | Electron `docs/api/safe-storage.md`, Electron code-signing page | Read |
| First run needs no change to `bootstrap.ts`. A standalone entry point calls `prepareBootstrap`, keeps the returned token in the process and calls the exported `completeWithToken` itself. `main()` cannot be reused, because it listens on TCP | `apps/server/src/auth/bootstrap.ts`, `apps/server/src/main.ts` | Reported |
| On PGlite, Better Auth runs on the same superuser connection as the application, through the public `authDialect` field. The guard the design names, an unexported query handle, does not cover it | `packages/core/src/db/connect.ts:56` | Read here |
| After one `set role` to a role that is not a superuser and is a member of `aios_app` and `aios_auth`, a bare query sees 0 rows, auth tables still read, `set local role aios_app` still works and schema changes are refused. `reset role` undoes it, so it stops a mistake and not hostile code | `pglite-role.mjs`, PGlite 0.6.0, a toy table; then `packages/core/src/db/session-role.test.ts`, `catalogSuite` and `rlsSuite` on PGlite 0.6.1 | Ran it, twice. Ran against the real migrations in Task 2 (2026-12-01): the server suite passed with Better Auth under the role, and a folder migrated with rows on 0.6.0 before the change opened as `aios_embedded`, migrated again and read its rows back |

### The local database

| Finding | Source | Status |
|---|---|---|
| The repository pinned PGlite 0.6.0 and moved to 0.6.1 in Task 2. 0.6.1 came out on 2026-11-27 and fixes `syncToFs()` resolving early | `packages/core/package.json`, `npm view`, the changelog | Ran it; the changelog is read. On 0.6.1, `check:packaged` passed on a fresh packaged build |
| The upstream change that recovered a corrupt write-ahead log, pull request 994, was closed unmerged on 2026-05-25. | `gh api repos/electric-sql/pglite/pulls/994` | Ran it, twice |
| An open upstream issue (1107) says PGlite starts with fsync off and its Node file system never syncs to the host | github.com/electric-sql/pglite | Reported. Power loss is still not tested |
| `dumpDataDir('gzip')` then `loadDataDir` into a fresh folder returns every row, also after a reopen. `pgDump` from `@electric-sql/pglite-tools` 0.5.0 replays into a fresh folder with the same rows | `pglite-backup.mjs` | Ran it, twice |
| PGlite takes no lock on its folder. A second process opened a held folder with no error, read stale rows, and the row it committed was gone after both closed. The app must allow one instance per data folder itself | `pglite-backup.mjs` | Ran it, twice |
| `@electric-sql/pglite-tools` 0.5.0 declares PGlite 0.6.0 exactly as its peer, and 0.5.1 declares 0.6.1 | `npm view` | Ran it, in the plan review |
| Kysely 0.29.9 ships its own `PGliteDialect` and declares no PGlite version range. The design's line about a forced install is out of date | `packages/core/src/db/connect.ts:2`, `packages/core/package.json` | Read here |
| Export and import already move a person's notes to another server: each scope's current notes as a Markdown zip, personal notes decrypted with the key entered again and encrypted again on import. Revisions, deleted notes, ids, authors, timestamps and audit rows do not move. Limits are 5,000 notes and 50 MiB per scope | `packages/core/src/transfer/export.ts` | Reported. Not run between two instances |

Tests that ran on one engine when the research was written:

| Test | Engine | Closing it |
|---|---|---|
| `apps/server/src/http/canary.test.ts` | PostgreSQL, needs `pg_dump` | Closed in Task 10: on PGlite it dumps with `dumpSql` (`pgDump` from `@electric-sql/pglite-tools` 0.5.1). Ran it on both engines |
| Every Playwright spec, `xss.spec.ts` included | PGlite, Chromium | Closed in Task 10: with `E2E_PG_URL` set, every server of the run gets its own PostgreSQL database. Ran it both ways here; the CI step "Browser tests on PostgreSQL" is not run yet |
| Lock-wait tests in `purge.test.ts`, `transfer.test.ts` and `personal-recovery.test.ts` | PostgreSQL | Does not apply: one connection cannot wait on itself |

The list is reported from one researcher's read. The `suites.ts` skip it also held was removed in Task 2.

### Packaging, updates and signing

Prices were read on 2026-12-01.

| Finding | Source | Status |
|---|---|---|
| Electron 45.5.0 is current, with Node 24.22.3 and Chrome 156. The repository pins Node 24. Electron 46, due about 2027-01-05, moves to Node 26 | `npm view`, releases.electronjs.org/schedule | Ran it; the schedule is read |
| electron-builder 26.18.0 with electron-updater builds NSIS, DMG and zip, checks the signature on both platforms and updates from GitHub Releases, S3 or any HTTPS host | electron.build/docs/features/auto-update | Read |
| Electron Forge 8.0.1 needs `node-linker=hoisted` under pnpm and updates through update.electronjs.org, which needs a public repository | electronforge.io, electronjs.org/docs/latest/tutorial/updates | Read |
| This repository is public | `gh repo view` | Ran it |
| Azure Artifact Signing, once Trusted Signing: 9.99 USD a month for 5,000 signatures. Open to organizations in the US, Canada, the EU, the UK and others, and to individuals in the US and Canada only. Identity validation takes 1 to 30 business days. CI signs with a service principal, no hardware token | azure.microsoft.com pricing, learn.microsoft.com/azure/artifact-signing/quickstart | Read |
| SSL.com: an organization-validated certificate at 129 USD a year or extended validation at 349, plus a hardware key or cloud signing from 180 USD a year | ssl.com | Read |
| SmartScreen warns about a new publisher under every route until reputation builds over weeks and hundreds of installs. Extended validation lost its bypass in 2024. An unsigned build shows "Windows protected your PC" with Run anyway, and Smart App Control blocks it outright | learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation | Read |
| macOS: the Apple Developer Program at 99 USD a year, a Developer ID Application certificate, the hardened runtime with `com.apple.security.cs.allow-jit`, and `notarytool` with an App Store Connect key. A build that is not notarized is blocked until the person allows it in System Settings | developer.apple.com, the `electron/osx-sign` and `electron/notarize` READMEs, support.apple.com | Read |
| Later background running costs little: a `window-all-closed` handler, a tray and `setLoginItemSettings`. Worth doing now: `requestSingleInstanceLock`, and a server lifetime tied to the app and not the window | electronjs.org/docs/latest/api/app | Read |
| Electron's security checklist adds to the skeleton's list: a permission handler that denies by default, no new windows, an allowlist for `shell.openExternal`, a sender check on every IPC message, and fuses (`runAsNode`, `nodeOptions` and `nodeCliInspect` off, asar integrity and `onlyLoadAppFromAsar` on) | electronjs.org/docs/latest/tutorial/security, /fuses | Read |

### Task 1 spikes: a packaged build (2026-12-01)

Run on macOS 27.2 on Apple Silicon, pnpm 12.23.0, Electron 45.5.0, electron-builder 26.18.0, PGlite 0.6.0, by the session that built `apps/desktop` in Task 1. Nothing here was run on Windows.

| Finding | Source | Status |
|---|---|---|
| Electron 45.5.0 declares no install script. It downloads its binary on first use (`index.js` calls `install.js`). `allowBuilds` for `electron` has nothing to allow, and `ELECTRON_SKIP_BINARY_DOWNLOAD` is read by neither `install.js` nor `@electron/get` | `pnpm install`, `node_modules/electron/package.json`, `grep` | Ran it |
| pnpm 12.23.0 fails the install with `ERR_PNPM_IGNORED_BUILDS` for `electron-winstaller` 5.4.0, which electron-builder brings. Its script picks a 7-Zip binary for Squirrel.Windows. `allowBuilds: { electron-winstaller: false }` lets the install pass without running it | `pnpm install` | Ran it |
| `pnpm --filter @aios/desktop deploy --prod --config.node-linker=hoisted stage` gives real folders: `@aios/server`, `@aios/core` and `@aios/skills` with their `dist/`, and two symbolic links, both in `node_modules/.bin` and pointing inside. The packed `app.asar` holds 3,953 files and no link. No bundler is needed | `stage.mjs`, `@electron/asar` header walk | Ran it |
| `pnpm stage` is a built-in pnpm 12 command, so the script runs as `pnpm run stage` | `pnpm --filter @aios/desktop stage` failed with `ERR_PNPM_STAGE_SUBCOMMAND_REQUIRED` | Ran it |
| PGlite opens and writes its data folder from inside `app.asar` with no `asarUnpack`: two launches of the packaged build left two rows, read back afterwards with PGlite from Node | packaged build, `--user-data-dir` | Ran it |
| electron-builder 26.18.0 sets the fuses from `electronFuses` in its own configuration; no `afterPack` hook. `@electron/fuses read` shows `RunAsNode`, `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` disabled, `EnableEmbeddedAsarIntegrityValidation` and `OnlyLoadAppFromAsar` enabled | build log, `@electron/fuses` 1.8.0 | Ran it |
| With signing off, the flipped fuses leave an invalid signature and macOS kills the app at start (exit 137). `resetAdHocDarwinSignature: true` re-signs it ad hoc and it starts | packaged build | Ran it |
| `utilityProcess.fork` starts the server with all five fuses set. `ELECTRON_RUN_AS_NODE=1 AIOS -e "process.exit(7)"` started the app instead and did not exit with 7 | packaged build | Ran it |
| A page on `session.fromPartition("other")` does not reach a handler registered with `protocol.handle` on the product session: `fetch` rejects, a form post does not navigate, `loadURL` fails with `ERR_FAILED`. A page on the product session itself reaches it all three ways | `spike6` script, unpackaged Electron 45.5.0 | Ran it |
| `safeStorage` encrypts and decrypts with no prompt under Playwright's `_electron.launch` and in the first unsigned packaged build | Playwright 1.65.1, packaged build | Ran it |
| A second unsigned packaged build, made after a code change and started on the first build's data folder, stopped at a login keychain password prompt on its first `safeStorage` call. The prompt was not answered and the app was quit | packaged build | Ran it. Prompted |
| `open "aios:/auth/callback?x=1"` fails with `kLSApplicationNotFoundErr` until electron-builder's `protocols` key adds `CFBundleURLTypes`. With it, the running packaged build gets the link in `open-url` and no second instance starts | packaged build | Ran it |
| A blob download from the `app://aios` window raises `will-download` on the product session with the name and size. Saved to a set path, the file arrived whole (1,000 bytes). The default save dialog was not driven | packaged build | Ran it; the dialog not run |
| `check:packaged` passes on the packaged build and lists no TCP listener among its five processes. With the server also listening on `127.0.0.1:0`, it fails and prints the `lsof` line | `scripts/check-packaged.mjs` | Ran it |

Not run, and what would settle each:

- The real server and Better Auth behind the handler, the plugin inside `createAuth` with its hooks, the ban check and the device cookie, and the plugin through single sign-on. A test with the mock provider settles the last two.
- Anything on Windows: the pipe's access list in practice, a pipe name taken first by another program, the deep link, the installer.
- Another macOS account against the 0700 folder.
- A packaged build's default save dialog for a download, and a packaged build signed with a Developer ID.
- Rate limits when no client address exists, as over a socket. Run in Task 3; see below.
- Power loss.

### Task 1b: Better Auth 1.7.29 (2026-12-01)

The server moved from 1.7.28 to 1.7.29 (`better-auth`, `@better-auth/cimd`, `@better-auth/mcp`, `@better-auth/oauth-provider`, `@better-auth/sso`). Run on macOS with pnpm 12.23.0 and PostgreSQL in `aios-test-pg`. The release notes say bug fixes only; that part is read, not run.

| Finding | Source | Status |
|---|---|---|
| The lockfile holds one `better-auth` and one `@better-auth/core`, both 1.7.29, and no `1.7.28` anywhere | `pnpm why better-auth`, `pnpm why @better-auth/core`, `grep` of `pnpm-lock.yaml` | Ran it |
| Test counts are the same before and after: core 435 passed and 1 skipped, server 1,008 and 17, web 86, skills 13, desktop 4, browser tests 96 and 4. Typecheck and lint pass | each package's suite with `TEST_PG_URL`, `pnpm --filter @aios/web e2e` | Ran it. The core and server "before" counts are Task 1's run at 1.7.28; only the browser-test "before" was run in Task 1b |
| On a fresh database 1.7.29 emits 44 statements for schema `auth`, the same on PGlite and PostgreSQL, and `authStatements` accepts all of them. The text is identical to what 1.7.28 emits | a throwaway test that records `authMigrationsFor`'s output under `forEachEngine`, run at both versions and diffed | Ran it |
| On a database migrated and seeded at 1.7.28, migrating at 1.7.29 runs no Better Auth statement, only the two `if not exists` indexes of `migrate-all.ts`. Every seeded row remains | a scratch database seeded on `main`: 6 users, 1 organization, 2 teams, an org, a team and a personal note, 2 invitations, 1 OAuth client | Ran it, on PostgreSQL only |
| `@better-auth/sso` 1.7.29 sends no `nonce`. Its `dist` never mentions the word, both calls to `createAuthorizationURL` pass none, and `@better-auth/core` 1.7.29 sets the parameter only when given one and refuses it in `additionalParams` | `@better-auth/sso/dist/index.mjs`, `@better-auth/core/dist/oauth2/create-authorization-url.mjs` | Read here |

### Task 3 spike: rate limits with no client address (2026-12-01)

Run on macOS with Better Auth 1.7.29 and PGlite 0.6.1, by the session that wrote `startStandalone`. The script built the real server (`buildDeps`, `createApp`, a migrated PGlite folder) behind `createAdaptorServer` on a Unix socket, under plain Node with `NODE_ENV` and `TEST` unset. Under Vitest, Better Auth uses `127.0.0.1` when it finds no address, so a test cannot show this.

| Finding | Source | Status |
|---|---|---|
| Five `POST /api/auth/sign-in/email` with a wrong password and no `x-real-ip` each answered 401 `INVALID_EMAIL_OR_PASSWORD`, and a sixth with the right password answered 200. Nothing was refused for the missing address | the spike script | Ran it |
| The limiter keyed all six on one row, `no-trusted-ip\|/sign-in/email`, count 6: one bucket per path shared by every request without an address, under the same ceiling as a single address (30 in 10 s for this path) | `auth."rateLimit"` read through the adapter; the bucket key from `better-auth/dist/api/rate-limiter/index.mjs` `resolveRateLimitConfig`, whose built-in sign-in rule is 3 in 10 s; the 30 from `rateLimit.customRules` in `apps/server/src/auth/auth.ts` | Ran it; the source is read |
| Better Auth falls back to `127.0.0.1` only when `NODE_ENV` is `test` or `development`, or `TEST` is set | `@better-auth/core/dist/utils/ip.mjs` `getIP` | Read here |

Consequence: over the socket the app is the only client, so a shared bucket and a bucket for `127.0.0.1` behave the same. `startStandalone` does not refuse a request without `x-real-ip`. The handler still sets it (Task 4).

### Task 4 spike: `net.fetch` or `net.request` for the https upstream (2026-12-01)

Run on macOS on Apple Silicon with unpackaged Electron 45.5.0, by the session that wrote the handler. A script in the main process sent requests to a Node HTTP server on `127.0.0.1` that recorded what arrived. A second script drove the compiled `httpsSender` and `registerHandler` from a sandboxed `app://aios` window against the same kind of server. Neither script is kept in the repository.

| Finding | Source | Status |
|---|---|---|
| `net.fetch` with `redirect: "manual"` does not pass a 302 through: it rejects with `Redirect was cancelled` | spike script | Ran it |
| `net.fetch` with the default `credentials` stored a cookie from a redirect's `set-cookie` in the default session. With `credentials: "omit"` it sent no stored cookie; with `"include"` it sent both | spike script | Ran it |
| A streamed `net.fetch` body without `duplex: "half"` throws `duplex option is required`. With it, 4 MiB arrived whole | spike script | Ran it |
| `net.fetch` fails a request that sets `Origin` to another origin (`net::ERR_FAILED`) and one that sets `Host`, even to the URL's own host (`net::ERR_INVALID_ARGUMENT`). A set `Cookie` arrives as set | spike script, one header per request | Ran it |
| So the https upstream uses `net.request` on `session.fromPartition("upstream")` with `credentials: "omit"` and `redirect: "manual"`. `Origin` and `Cookie` arrive as set, a 4 MiB written body arrives whole, a planted cookie in that session is not sent, and a response's `set-cookie` is not stored there | spike script | Ran it |
| `net.request` also refuses a set `Host` (`net::ERR_INVALID_ARGUMENT`). Chromium sets it from the URL, which is the upstream's origin, so the handler leaves it out on that path | spike script | Ran it |
| The `redirect` event of `net.request` gives the status and `location` but no `set-cookie`. `webRequest.onHeadersReceived` on the upstream session sees it | spike script | Ran it |
| Through the handler: a page's `POST` of 3 MiB to `/login`, answered with a 302 to the upstream's own `/home` and a `set-cookie`, arrived whole; the page followed to `app://aios/home`; that request carried the cookie from the jar and `Origin` and `Host` of the upstream; `document.cookie` stayed empty and the upstream session's store stayed empty | second script, compiled `dist/transport/handler.js` | Ran it, over HTTP on `127.0.0.1`. Not run against an HTTPS server or a real AIOS server in connect mode |

### Task 6 spike: a dump while notes are written (2026-12-01)

Run on macOS on Apple Silicon with PGlite 0.6.1 and Node 24.22.3, by the session that wrote backups. The script is not kept in the repository: one PGlite folder on disk, two writers in a loop (one through `pglite.transaction()` with two statements and a pause between them, as Kysely's dialect runs a transaction, one with bare inserts), and eight `dumpDataDir("gzip")` calls 150 ms apart, each unpacked with `loadDataDir` into a fresh folder and read back.

| Finding | Source | Status |
|---|---|---|
| Every row committed before each `dumpDataDir` call was in the restored folder, in all eight rounds (196 to 2,640 rows). No restored row was one whose transaction had not committed when the dump returned, and no transaction was half applied, although a transaction was open at each call | the spike script | Ran it |
| `dumpDataDir` takes PGlite's query mutex (`runExclusive`) itself, in `dist/chunk-GE4YWJAD.js` | the PGlite 0.6.1 bundle | Read here |
| So `dumpDatabase` does not wrap the dump in anything more | | Decided from the two rows above |
| Through the real server: a dump taken while a loop posts org notes over the socket restores into a folder that starts, answers `/readyz` 200 and returns every note saved before the dump. The account signs in with its password; the personal space's key material opens with the same pepper, and with another pepper `key-material` answers 500 `DECRYPT_FAILED` | `apps/server/src/standalone.test.ts` | Ran it |
| A restored folder opens as `aios_embedded`, as a migrated one does | `packages/core/src/db/dump.test.ts` | Ran it |
| `dialog.showOpenDialog` and `dialog.showSaveDialog` can be replaced from Playwright's `app.evaluate`, and the app's own calls then get the replacement, so the browser tests need no dialog hook in the app | `apps/desktop/e2e/backup.spec.ts` | Ran it, unpackaged |
| The product window had no minimum size: `getMinimumSize()` was `[0, 0]` and `setSize(1, 1)` made it 1 by 1. It now has `minWidth` 390 and `minHeight` 480; at that size the codes page with the backup key has no sideways scroll (`scrollWidth` 390) and the key wraps between its groups | Task 6 step 4, a Playwright screenshot | Ran it, unpackaged |

Not run: a database near 1 GiB, power loss during a restore, a restore on Windows.

### Task 7 spikes: desktop sign-in on the server (2026-12-01)

Run on macOS with `@better-auth/electron` 1.7.29 and `better-auth` 1.7.29, by the session that added the approval page. The spike script drove a bare Better Auth with the plugin, a memory adapter and `aios:/` trusted, as `electron-sign-in.mjs` does; it is not kept in the repository. Paths below are inside the installed packages' `dist/`.

| Finding | Source | Status |
|---|---|---|
| 1.7.28 and 1.7.29 differ in one place: `handleTransfer` now throws `FAILED_TO_CREATE_VERIFICATION` when the code's row is not written. Every line the plan read at 1.7.28 holds in 1.7.29 | `npm pack` of both versions, `diff -r` of `dist` | Ran it |
| Spike 1. The plugin adds three endpoints: `POST /electron/token`, `GET /electron/init-oauth-proxy` and `POST /electron/transfer-user`. None checks a password, so `WRONG_PASSWORD` gains nothing. `init-oauth-proxy` is not used and is in `disabledPaths` | `index.mjs:36-190`; the endpoint list of an instance with and without the plugin | Ran it |
| Spike 2. The plugin adds no table and no column: `getAuthTables` is the same with and without it. It stores codes in `verification` as `electron:<code>` | `getAuthTables` compared; `index.mjs:213-221` | Ran it. A database migrated and seeded before the change then migrated with it ran no Better Auth statement (PostgreSQL) |
| Spike 3. `/electron/transfer-user` takes `client_id`, `state` and `code_challenge` in the query and an optional `callbackURL` in the body, needs a session and answers `{ url, redirect, electron_authorization_code }`. `url` is the body's `callbackURL` or null, so it holds an `aios:` address only when the caller sends one | `index.mjs:147-190`; a run with `callbackURL: "aios://evil/x"` echoed it | Ran it |
| Spike 3. The package's own deep-link handler does not accept `aios:/auth/callback#token=`: it compares `"/" + hostname + pathname` with `/auth/callback`, and Node's URL gives `//auth/callback` for that address. It accepts `aios://auth/callback#token=`. The token is the base64url of JSON `{ identifier, state }`, decoded after `decodeURIComponent` | `client.mjs:234-253`, `:179`; `new URL` in Node 24.22.3 | Ran it. Corrects the row above that says the client accepts `<scheme>:/auth/callback`. The plan's app parses the link itself (Task 8), so `DESKTOP_CALLBACK` stays `aios:/auth/callback`; the package's `handleDeepLink` cannot be used with it |
| Spike 3. The package's client sends `Origin: aios:/` (its scheme plus `:/`) and the stored cookies on every request, the exchange included | `client.mjs:583-593` | Read here |
| Spike 3. The after-hook issues a code on the nine prefixes the plan lists, when a new session is made and the query names the client or a signed `better-auth.transfer_token` cookie is present. On `/sign-in` and `/sign-up` it sets that cookie from the query before it looks for a session, so a wrong password with the desktop query still sets it. A cookie alone then gets a code from the next sign-in | `index.mjs:200-202`, `:245-279`; both ran | Ran it |
| Spike 3. A second after-hook, on every other path, renews the transfer cookie when a session is made, and the first one clears it after every new session on its paths, so every sign-in answers with `better-auth.transfer_token=; Max-Age=0` | `index.mjs:237-244`, `:259-263`; seen in the kit's cookie header | Ran it. The refusal therefore treats an empty value as no cookie |
| Spike 3. Better Auth checks `Origin` only when the request has a cookie or the endpoint forces it. Without a cookie the exchange from `Origin: other:/` answered 200. Under Vitest it skips the check altogether unless `advanced.disableOriginCheck` is set | `better-auth` `api/middlewares/origin-check.mjs:96-118`, `context/create-context.mjs:212` | Ran it; read here. So the server checks `Origin` itself on both desktop routes: `aios:/` on the exchange, the server's own origin on approval |
| Spike 6. With `aios:/` trusted, every `aios:` address passes as a `callbackURL` or `redirectTo`: the pattern has no path, so any authority and path match. `GET /reset-password/<token>?callbackURL=aios://evil/x` redirected to `aios://evil/x?token=<reset token>`, and `/verify-email` redirected too. Without `aios:/` trusted each answered 403 | `auth/trusted-origins.mjs:103-126`; the spike script | Ran it. `hooks.before` refuses `callbackURL`, `redirectTo`, `errorCallbackURL` and `newUserCallbackURL` starting with `aios:` on every path (403 `INVALID_CALLBACK_URL`) |
| Spike 4. The global `hooks.before` runs first, then the plugins' before hooks, and the plugins' after hooks after the user's. A throw in it ends the request before the handler and every after hook. On `/sign-in/email` with the desktop query it answered 400 with no cookie, no session and no code row; on `GET /sso/callback/x` with the query it answered 400 before the SSO handler ran (without the query that handler redirected with `state_mismatch`). `ctx.path` there is the route pattern, `/sso/callback/:providerId` | `api/dispatch.mjs:158-192`, `:231`; the spike script with `@better-auth/sso` | Ran it |
| Spike 4. A plugin's `onRequest` runs before any hook: the provider's metadata at `/.well-known/oauth-authorization-server` answers there. It makes no session. The plugin has no `onRequest`, so every code still passes through the global hook | `api/index.mjs` `onRequest`; `oauth-provider` `authorize-*.mjs:7404-7426`; the walk in `desktop.test.ts` | Ran it |
| Spike 5. Neither desktop route falls under a 3-per-window rule. The plugin declares no `rateLimit`, and Better Auth's special rules cover `/sign-in`, `/sign-up`, `/change-password`, `/change-email` and the reset and verification mail paths. Both routes got 429 only at the 101st request in 10 seconds, the default; `/sign-in/email` at the 4th | `api/rate-limiter/index.mjs:249-262`, `:305-318`; a spike with the limiter on | Ran it. `rateLimit.customRules` holds both at 60 a minute, with a test each |
| The rule "no code without the approval" is enforced by exclusion: every Better Auth path the server exposes, but the approval and the exchange, refuses `client_id=electron` and a non-empty `transfer_token` cookie. A walk over every endpoint with the query finds no other answer but 404 for a closed path and the metadata above | `apps/server/src/auth/desktop.test.ts`, on PGlite and PostgreSQL | Ran it |
| Single sign-on through the mock provider with the desktop query in `callbackURL` redirects there with no code and no electron or transfer cookie; the approval then gives a code | `desktop.test.ts` | Ran it |

Not run: the desktop app's side (Task 8), a packaged build against a real server, Windows, and the origin check as the deployment runs it (Vitest turns Better Auth's off, so only the server's own checks are tested).

### Task 8 spike: the app's side of desktop sign-in (2026-12-01)

Run on macOS on Apple Silicon with unpackaged Electron 45.5.0, `@better-auth/electron` 1.7.29 and Node 24.22.3, by the session that wrote connect mode. Paths are inside the installed package's `dist/`. The gzip script is not kept in the repository.

| Finding | Source | Status |
|---|---|---|
| The main-process client is `electronClient(options)` from `@better-auth/electron/client`, a Better Auth client plugin for `createAuthClient`. Its options: `protocol` (the scheme), `callbackPath` (default `/auth/callback`), `signInURL`, `clientID`, `storage`, `storagePrefix`, `cookiePrefix`, `channelPrefix`. It exports `electronClient`, `handleDeepLink` and `normalizeUserOutput` | `client.mjs:553-691` | Read here |
| It stores two items, `better-auth.cookie` (JSON of each cookie's value and expiry) and `better-auth.local_cache`, each as base64 of `safeStorage.encryptString`, through `storage.getItem` and `setItem`, which it calls without `await`. With no secure storage it keeps them in memory | `client.mjs:525-551`, `:563-565` | Read here. Confirms the phase 3 row |
| The app gets its session cookie from the `set-cookie` of `/electron/token`: the server calls `setSessionCookie` there, and the client's fetch hook parses `set-cookie` into its storage; `getCookie()` returns a cookie string from it | server `index.mjs:74-83`; `client.mjs:601-613`, `:631-651` | Read here; the `set-cookie` path ran in `connect.spec.ts` |
| The client cannot load under Node: `import electron, { shell } from "electron"` fails with "Named export 'shell' not found", so no unit test could import a module that imports it | `client.mjs:13`; `node -e 'import("@better-auth/electron/client")'` | Ran it |
| `requestAuth` calls `shell.openExternal` itself, outside the app's one allowlisted call | `client.mjs:149-173` | Read here |
| `authenticate` takes the verifier for any state left in a global map, so a link from an earlier attempt still works after a new one, and it sends the exchange through better-fetch's default `globalThis.fetch`, which in the main process is Node's, with Node's own certificate list rather than the operating system's | `client.mjs:177-206`; `@better-fetch/fetch` `dist/index.js:292-294` | Read here |
| `setupMain` (through `registerProtocolScheme`) calls `setAsDefaultProtocolClient` in every build, takes the single-instance lock itself, rewrites the default session's CSP, and adds `ipcMain` handlers with no check of the sender | `client.mjs:215-230`, `:255-299`, `:300-337`, `:341-391` | Read here |
| So the app uses no code of the package. `apps/desktop/src/connect/client.ts` speaks the same wire format (the desktop query, `aios:/auth/callback#token=` with base64url JSON `{ identifier, state }`, the exchange body `{ token, state, code_verifier }` with `Origin: aios:/`), keeps one pending attempt, sends the exchange through `net.request` on the upstream session, and seals its one record with `safeStorage` in the package's storage format. Neither `@better-auth/electron` nor `better-auth` is a dependency of `apps/desktop` | the rows above | Decided from them |
| `net.request` hands over a `content-encoding: gzip` body decoded, and keeps `content-encoding: gzip` and the compressed `content-length` in its headers. Through the handler the page read the body whole and once before any change, but saw `content-encoding: gzip`; the handler now drops both headers | spike script in the main process; `transport.spec.ts` | Ran it |
| The real exchange against the built server, from the main process with `Origin: aios:/` and no cookie, answered 200 with the session cookie; that server has `aios:/` in `trustedOrigins` (desktop sign-in on) | `connect.spec.ts` | Ran it, over HTTP on `localhost`. Not run with the entry removed |

Not run: the real `aios:` link from a system browser to the app (part of the acceptance run with the packaged build), an `https` server, Windows.

### Task 10 spike: `pgDump` on a PGlite database the server holds open (2026-12-01)

Run on macOS with PGlite 0.6.1, `@electric-sql/pglite-tools` 0.5.1 and Node 24.22.3, by the session that closed the single-engine test gaps. A throwaway Vitest file migrated an in-memory PGlite database, which leaves the session as `aios_embedded`, and called `pgDump({ pg, args: ["--data-only"] })` on that instance; it is not kept in the repository.

| Finding | Source | Status |
|---|---|---|
| As `aios_embedded`, `pgDump` throws `current transaction is aborted, commands ignored until end of transaction block`, and every later query on the connection fails the same way until a `rollback` | the spike script | Ran it |
| After `reset role`, `pgDump` returns the rows of every schema: `app`, Better Auth's `auth` and `public.aios_migrations`. The session is then the superuser | the spike script; `packages/core/src/testing/dump.test.ts` | Ran it |
| `pgDump` adds `--inserts` and `-U postgres` itself, reads `search_path` before and sets it again after | `pglite-tools` `src/pg_dump.ts`, from the package's source map | Read here |
| So `dumpSql` runs `reset role`, dumps, runs `rollback` when the dump throws, and sets `aios_embedded` again in a `finally`. After a dump, and after one that throws, a bare `select current_user` is `aios_embedded` | `dump.test.ts` | Ran it. Removing the reset, the `rollback` or the `finally` each fails a test there |
| On PGlite the canary's dump holds the control string `CONTROLSHARED9b2c`. With the canary title planted in the shared note's title the test fails on `CANARYTITLE7f3a`, and with `dumpSql` returning an empty string it fails on the control string | `apps/server/src/http/canary.test.ts` | Ran it |
| The browser tests pass with `E2E_PG_URL` set, and while they run the servers hold connections as `aios_app` and `aios_auth` to three `aios_test_` databases, which are gone afterwards | `pnpm --filter @aios/web e2e`; `pg_stat_activity` read during a run | Ran it, on macOS against `postgres:18` in a container |

Not run: the CI workflow's new step, and `dumpSql` on a database near 1 GiB.

### Task 12 spikes: signing and notarization (2026-12-01)

Read on macOS in the installed `app-builder-lib` 26.18.0 and `electron-updater` 6.8.11, and run with `electron-builder` 26.18.0.

| Finding | Source | Status |
|---|---|---|
| Notarization with an API key reads `APPLE_API_KEY` (a path to the `.p8` file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, and runs whenever they are set and `mac.notarize` is not `false` | `out/mac/MacTargetHelper.js` lines 236 to 269; `out/options/macOptions.d.ts` | Read here |
| The certificate comes from `CSC_LINK` and its password from `CSC_KEY_PASSWORD` | `out/platformPackager.js`, `getCscLink` and `doGetCscPassword` | Read here |
| `mac.identity: null` in the configuration makes a build skip signing whatever the environment holds, so a release cannot keep it. `-c.mac.identity=null` on the command line does the same for one build | `out/macPackager.js` line 329; `pnpm --filter @aios/desktop package:dir` logged "skipped macOS code signing reason=identity explicitly is set to null", and `codesign -dv` said `Signature=adhoc` | Ran it |
| When signing or notarization is skipped electron-builder logs a line and carries on, so the release workflow checks the app itself | `MacTargetHelper.js`, `handleNullIdentity` and `notarizeIfProvided` | Read here |
| The updater takes the release's tag from the repository's release feed and downloads from that tag, so a tag named `desktop-v<version>` needs no setting | `electron-updater` `out/providers/GitHubProvider.js` | Read here |
| `--publish never` still writes `latest-mac.yml` beside the installers | `apps/desktop/release/` after `package` | Ran it |

### Task 12 results: the first two releases (2026-12-01)

| Finding | Source | Status |
|---|---|---|
| The release workflow signs, notarizes and makes a draft release from a tag. Each draft held the dmg, the zip, the Windows installer, three blockmaps, `latest-mac.yml`, `latest.yml` and `SHA256SUMS.txt` | runs 46692687398 (0.1.0) and 46714368542 (0.1.1); `gh release view` | Ran it |
| On macOS the app in each DMG passes `codesign --verify --deep --strict`, carries a Developer ID Application authority and the hardened runtime flag, is accepted by `spctl` as "Notarized Developer ID", and has a stapled ticket | the DMG downloaded from each draft, mounted read-only | Ran it |
| The app and its four helpers carry one entitlement, `com.apple.security.cs.allow-jit`, and under the hardened runtime the local database still starts | `codesign -d --entitlements` on 0.1.0; the owner's install; `check:packaged --first-run` on the signed 0.1.1 in CI | Ran it |
| The DMG file is itself unsigned and has no ticket. A copy downloaded with a browser, with the quarantine attribute set, still opens with Gatekeeper's "Apple checked it for malicious software and none was detected" | `codesign`, `spctl` and `stapler` on the DMG; the owner's install of 0.1.0 | Ran it |
| The first run of the signed app made a keychain entry "AIOS Safe Storage" without a prompt, wrote `secrets.bin`, and no process of the app listened on TCP | `security find-generic-password` (attributes only), `lsof`, the app's log | Ran it |
| An installed 0.1.0 downloads 0.1.1 by itself, shows it in Settings… only, installs it on "Restart and install", and the personal space then unlocks with the same passphrase | the owner's install; `update ready: 0.1.1` in the app's log; `Info.plist` reads 0.1.1 afterwards | Ran it |
| A launch 33 seconds after a release was published found no update and logged nothing. The next launch, 3 minutes later, found it | the app's log and the release's `published_at` | Ran it. The cause (GitHub still answering with the older release) is inferred |
| macOS hands `aios:/auth/callback#token=x` to the running app unchanged | `a link arrived: aios:/auth/callback#token… (7 characters)` in 0.1.1's log | Ran it |
| A runner's keychain gives a packaged build secure storage without a prompt, signed or not | `check:packaged --first-run` in runs 46699606390 and 46714368542 | Ran it |

Not run: an update from a feed whose build another developer signed, or nobody, which must be refused (the plan's tamper check; no local feed was arranged). Not run: any install on Windows by a person. Not run then, and run since in the acceptance run (see "Task 13 results"): connect mode with the signed build. Not run and no longer needed: a build under the old bundle id reading `secrets.bin`. The id changed before any build left this Mac, so no tester holds data made under the old one.

### Task 13 results: the acceptance run (2026-12-01)

On the signed 0.1.2 in a clean macOS 27.2.1 virtual machine, by the owner. The plan's Task 13 and `deploy/DESKTOP.md` have the rest. The suite counts are in the spec as of commit `e513142`.

| Finding | Source | Status |
|---|---|---|
| A real AI client works on the local connector port: it lists organization notes, cannot read a personal note by id, and is refused after the app restarts | Claude Code 2.1.334 in the guest; `lsof` | Ran it |
| The `404` that the port answers to `GET /mcp` does not stop Claude Code | the same session | Ran it |
| Another account on the same computer cannot reach the socket: the folder's 0700 mode refuses it | `curl --unix-socket` and `ls` as a second account through `sudo -u` | Ran it |
| A restore on the signed build brings the notes back under their ids, with the passphrase of before | the app's log before and after | Ran it |
| With data and keys both gone and `settings.json` left, 0.1.2 starts a new first run and shows no restore offer | the owner, and `planStart` | Ran it. Changed in the build after 0.1.2 |
| A file copied from a UTM shared folder is not quarantined; a download in the guest's browser is | `xattr` on the installed app | Ran it for the download. The first half is from another project's notes |

| Safari hands the `aios:` link to the signed app after the approval page, and the app signs in | the app's log (`a link arrived`, `sign-in link: signed-in`); the server's audit log (`desktop.approved`, sign-in by `desktop`) | Ran it |
| A browser that is already signed in still shows the approval page | a second sign-in after "Sign out" in the app; a second `desktop.approved` row | Ran it |
| Removing a member ends the app's session at the next click in it | `member.removed`, then `shell: signed-out` 17 seconds later | Ran it |
| Caddy issues its own certificate for an `.internal` name, and the stack then listens on every interface | `tls.obtain` with issuer `local`; the stack reached from a virtual machine with the root certificate trusted | Ran it |
| A member cannot import into the organization scope; the personal scope moves from standalone to a server | the import pages; the audit log's two `import` rows | Ran it |

Not run: single sign-on from the app through Keycloak (the plan's Step 8), by the owner's decision.

## Phase 4 research (2026-12-01)

Four researchers each covered one part of the phase and wrote one file. Each file marks every finding with the status words above, lists what the plan must decide, what is the owner's to choose, the spikes to schedule and what was not checked. The scripts they ran are kept in `phase-4/scripts/`, without dependencies, lock files or private keys.

| Part | File | Model |
|---|---|---|
| Identity: SAML, SCIM, providers in the UI, passkey sign-in, providers to test | `phase-4/identity.md` | Fable |
| Kubernetes: the chart, the migration, the database, replicas, proving an install | `phase-4/kubernetes.md` | Opus |
| Recovery: escrow designs, changing the mode, departed members | `phase-4/recovery.md` | Fable |
| Vault: where the cryptography runs, a second device, search, what the server refuses | `phase-4/vault.md` | Fable |

A researcher's finding is a lead. The controller checked these itself, and nothing else in the four files:

| Finding | How it was checked | Status |
|---|---|---|
| In connect mode the notes window runs pages the organization's server serves: the window loads `app://aios/personal` and the handler forwards each request to the server's origin | `apps/desktop/src/main.ts` (`loadURL`), `apps/desktop/src/transport/forward.ts:46` | Checked at source |
| No code reads the `tier` column. It is written as `"standard"` in one place and constrained by the migration | `grep` over `packages/core/src` and `apps/server/src` | Checked at source |
| A person cannot read audit rows about themselves: the read policy admits owners, administrators and members of the row's team | `packages/core/src/db/migrations/0004_audit_log.ts:23-26` | Checked at source |
| There is no settings table | `grep` over the migrations | Checked at source |
| The server reads the client's address from the one header named by `CLIENT_IP_HEADER` (default `x-real-ip`) and does not set Better Auth's `trustedProxies`. `TRUSTED_PROXIES` belongs to the bundled Caddy proxy | `apps/server/src/auth/auth.ts:412`, `packages/core/src/config/config.ts:60`, `deploy/Caddyfile:8` | Checked at source |
| `resolveUser` answers `UNKNOWN_PROVIDER` and `ACCOUNT_EXISTS` at the lines the identity file names | `apps/server/src/auth/sso-rules.ts:115`, `:170`. Not checked: that every SAML sign-in reaches the first | Checked at source, in part |
| Only an owner may act on an owner or an administrator | `apps/server/src/auth/access.ts:33-41` | Checked at source |
| A key passed between two devices by key agreement wraps to 40 bytes, and the comparison code changes when the relay swaps a key | `phase-4/scripts/vault/enrol.mjs`, Node 24.22.3 | Ran it |
| 50,000 notes of 2,000 characters open in about 1 s and scan in about 15 ms in memory | `phase-4/scripts/vault/search.mjs` | Ran it. The researcher's 10,000-note figure was not run again |
| Two of three custodians release shares and only the recipient rebuilds the key; a custodian hands a share to a successor alone | `phase-4/scripts/recovery/flow.mjs` | Ran it |
| `shamir-secret-sharing` is at 0.0.4, last published 2025-01-10 | `npm view` | Ran it. Its audits are as its README states them; no report was read |
| A SCIM deactivate leaves no session, and our deletes inside `reconcileUser` commit with it; a query on the database's own handle inside that callback gets no answer on PGlite | `phase-4/scripts/identity/p4-scim-revoke.mjs`, with the scratch install of 1.7.29 | Ran it |

Not checked by the controller: every Helm rendering, the CloudNativePG versions, that ingress-nginx is retired, the SAML attack tests, the passkey test in Electron, and all prior art read from vendors' pages.

One correction to what the researchers were told: the server does not take `TRUSTED_PROXIES`, the bundled proxy does. The Kubernetes researcher found it.

### Kubernetes plan: what its author checked (2026-12-01)

The plan is `../plans/completed/2026-12-02-phase-4-kubernetes.md`. Its table "Checked for this plan" lists every finding of `phase-4/kubernetes.md` that was read in the code again. These were run, with no cluster and no container:

| Finding | How it was checked | Status |
|---|---|---|
| Better Auth 1.7.29's `getIPFromHeader` gives no address for `192.0.2.1, 203.0.113.9` when no proxy is trusted. With `trustedProxies: ["10.42.0.0/16"]` it gives `203.0.113.9`, the rightmost untrusted hop | a script that imports the installed `@better-auth/core/dist/utils/ip.mjs` | Ran it |
| With the same trusted range, `192.0.2.1, 10.42.0.9, 10.42.0.7` gives `192.0.2.1`: when every hop to the right is trusted, a client's own leftmost value is taken. A trusted range must not also cover clients | the same script | Ran it |
| The researcher's scratch chart lints and renders a Deployment, a Service and an Ingress on Helm 4.3.2 | `helm lint`, `helm template` with the kept empty kubeconfig | Ran it |
| A values schema with `additionalProperties: false` refuses `--set replicas=2`, an unlisted key under `env`, and `global`. Helm adds no `global` key to a top-level chart's values by itself | a scratch chart, `helm template` with `KUBECONFIG=/dev/null` | Ran it |
| `urlParse` gives `hostname` without the port, `host` with it, and `scheme` | the same scratch chart | Ran it |
| In `sh`, `ulimit -c 0` sets the soft and the hard limit, and `exec` keeps them | `sh -c 'ulimit -c 0 && exec sh -c "ulimit -c; ulimit -Hc"'` on macOS printed `0` twice. Not run in the image's shell | Ran it, in part |
| The server's production dependencies hold no native module | `find node_modules/.pnpm -name '*.node'`: only `rolldown`, `lightningcss` and `fsevents` | Ran it |
| Helm 4.3.2 does not wait for readiness unless `--wait` is given | `helm install --help` | Ran it |

Not run: anything on a cluster. The plan's first task is the first time this server meets a Kubernetes API server.

### Kubernetes plan: review (2026-12-01)

Two reviewers read the plan's first draft, one for Kubernetes and security (Fable) and one for whether it could be built against the code (Opus). The controller checked each finding before changing the plan. "Confirmed" means the controller read the code or ran the command itself. "From review" means the reviewer's evidence was taken and the plan marks the point as not run.

| Finding | Check | What changed in the plan |
|---|---|---|
| The last proxy's address is never in `X-Forwarded-For`, so a required list of "the controller's range" trusts nothing useful and, if it covers clients, loses or forges their address | Confirmed: the controller's own run of `getIPFromHeader` gave no address for a lone value inside the trusted range | `clientAddress.trustedProxies` is optional and empty by default. It holds only proxies in front of the controller. The guide gets a table of three cases |
| A policy that can only name a namespace cannot admit a controller on the host network or a load balancer that reaches pods directly | From review, from memory | `networkPolicy.from` takes raw peers in place of the namespace. One of the two is required |
| A changed Secret alone starts no new pod, so the failed-migration check would pass with nothing tested | Confirmed: a Deployment rolls only when its pod template changes | The spike and the check also change a pod annotation |
| A closed schema refuses `global` and every key under `nodeSelector` or `podAnnotations` | Confirmed: ran on a scratch chart | The free-form maps stay open, `global` is allowed, and a test renders with them |
| `urlParse`'s `host` carries the port | Confirmed: ran it | The Ingress uses `hostname`. An address as host fails the render |
| `createAuth` passes its configuration to `buildSso` and `MCP_RESOURCE`, both typed `Config`, so the narrower type would not compile | Confirmed: read `auth.ts:855,861`, `sso-rules.ts:31`, `connector/resource.ts:4` | Both files are in Task 2 |
| Under Vitest, Better Auth gives `127.0.0.1` where production gives no address, so a test for `no-trusted-ip` would fail | Confirmed in `getIP`. The Vitest line is from review | The unit tests pin `127.0.0.1`. The cluster check sees `no-trusted-ip` |
| A new required field breaks six `Config` literals | Confirmed: `git grep -l clientIpHeader` | Task 3 lists them |
| Biome cannot parse Helm templates and lints `deploy/**` | `biome.json` confirmed. The parse errors are from review | Task 4 excludes `deploy/chart/templates/**` |
| The `postgres:18` fixture needs a superuser password, the data path compose uses, and no service account token under `/run/secrets` | The password and the path confirmed in `compose.yaml:27,36`. The token collision is from review | The fixture is specified that way |
| The release could overwrite a version on a registry error, publish from a side branch, and get stuck half-way | From review | One job builds, tests and pushes. It checks both artifacts first, pushes only what is missing, and requires the tagged commit to be on `main` |
| `node` as process 1 ignores `SIGTERM` until a handler exists, and `main.ts` registers its handlers after it listens | The order in `main.ts:67-77` confirmed. The process 1 rule is from review | A spike, and a small server change only if the spike shows the delay |
| Two install checks could pass when broken, and a forged `X-Forwarded-Proto` had no standing check | Confirmed by reading the plan | The checks name the expected exit code and keep the echo server |
| Guidance an operator needs was missing: namespace deletion, an immutable pepper Secret, who can read Secrets, `exec` access, passwords inside URLs, TLS, the token in collected logs | From review | Added to the guide's sections |
| Smaller: Tasks 2 and 3 share files, `.helmignore`, `--set` typing for `env`, the workflow's paths, annotated tags when pinning, a draft pull request | Confirmed by reading | Fixed where named |

Not taken: checking that a release tag is signed. The check that the tagged commit is on `main` covers a tag pushed on a side branch, and the tag is pushed by the owner.

### Kubernetes plan, Task 1 (2026-12-02)

Run by the `kubernetes` workflow (`.github/workflows/kubernetes.yml`) on `ubuntu-latest`: kind v0.33.0 from `helm/kind-action` v1.15.2, kubectl v1.37.1, Helm v4.3.2, Traefik chart 42.3.1 (Traefik v3.7.17), `traefik/whoami:v1.12.0`, `curlimages/curl:8.23.0`, `postgres:18`. The server is the image `deploy/Containerfile` builds, installed with a copy of the research's scratch chart that `deploy/chart/ci/install-test.sh` patches with the app command, a pod annotation and a NetworkPolicy. Each line quotes or measures the log of the run named. The six spikes all come from run 46810363212. Since the review of Task 1 the spikes run only when the workflow is started by hand with `spikes` on; every other run stops after the install check.

| Finding | Run | Status |
|---|---|---|
| The install check passes: `helm install --wait` printed `STATUS: deployed`, then `ok: the pod is Ready with no restart` | 46808911112 | Ran it |
| The check fails when broken: with `app_database_url` pointing at `nowhere.aios.svc`, `helm install --wait --timeout 5m` ended `Error: INSTALLATION FAILED: resource Deployment/aios/aios not ready. status: InProgress` and `context deadline exceeded`, the pod in `CrashLoopBackOff` with 5 restarts. Put back, it passed again | 46809232364 (broken), 46810058324 (put back) | Ran it |
| The `postgres:18` fixture (`deploy/chart/ci/postgres.yaml`, uid 999, `fsGroup: 999`) is admitted in the namespace that enforces `restricted`, and `roles.sh` runs from the ConfigMap: `deployment.apps/postgres condition met`, then `ok: the database roles exist` | 46810363212 | Ran it |
| 1. Order and readiness. `helm install --wait` took 10 s. Pod created 04:32:06, init container finished 04:32:07 with exit 0, app container started 04:32:13, Ready 04:32:15: the init container ends before the app starts, and Helm returned only once the pod was Ready (Helm printed `STATUS: deployed` at 04:32:15.313). The app's secret files read `440 0:1000` (`defaultMode: 0440`, group from `fsGroup: 1000`) and the app runs as uid 1000, gid 1000, so they are readable under `restricted` | 46810363212 | Ran it. As expected |
| 2a. With `sh -c 'ulimit -c 0 && exec node dist/main.js'`, `/proc/1/cmdline` is `node dist/main.js` and `/proc/1/limits` shows `Max core file size 0 0 bytes`. `kubectl delete pod` on the Ready pod returned in 3.0 s | 46810363212 | Ran it. As expected |
| 2b. A pod whose init container waited to migrate (state `running`, its connection waiting on migrate's advisory lock, held by another session) took 30.7 s to delete, with `terminationGracePeriodSeconds` 30: `node dist/migrate-all.js` as process 1 ignores `SIGTERM` (inferred from the time matching the grace period). Held on the lock, not a wrong host as the plan said: `CONNECT_TIMEOUT_MS` (5 s, `packages/core/src/config/config.ts`) would end the container long before the grace period | 46810363212 | Ran it. Not as hoped: Task 4 adds the handlers |
| 3. Upgrade order. `helm upgrade --wait` with a changed pod annotation, pods listed every half second (11 samples): old pod `app` running, then one sample with the old pod's `app` terminated (exit 0) beside the new pod in `PodInitializing`, then the new pod alone in `PodInitializing`, then the new pod running. No sample showed the old pod's `app` running beside the new pod | 46810363212 | Ran it. As expected |
| 4. Traefik's default on its plain-HTTP entry point, sent `X-Forwarded-For: 192.0.2.1`, `X-Real-IP: 192.0.2.2`, `X-Forwarded-Proto: https` from a pod at 10.244.0.13: the echo server got `X-Forwarded-For: 10.244.0.13`, `X-Forwarded-Proto: http`, `X-Real-Ip: 10.244.0.13`. Traefik's own pod was 10.244.0.11. The sender's headers are dropped and replaced | 46810363212 | Ran it. As expected |
| 4, trusted. With `ports.web.forwardedHeaders.trustedIPs={10.244.0.13}`: `X-Forwarded-For: 192.0.2.1, 10.244.0.13`, `X-Forwarded-Proto: https`, `X-Real-Ip: 192.0.2.2`. Traefik appends the peer to a trusted list and passes `X-Real-IP` through | 46810363212 | Ran it |
| 5. NetworkPolicy admitting port 8787 only from namespace `traefik`. Before it, a direct `GET http://aios.aios.svc/healthz` from namespace `client` answered 200. With it: `curl: (28) Connection timed out after 5001 milliseconds`, while the same path through Traefik answered 200, and 20 s later the pod was still Ready with no restart (the kubelet's probes still reach it). kind v0.33.0's network enforces the policy | 46810363212 | Ran it. As expected |
| 6. A failed migration. `aios-owner` replaced with a wrong password, then `helm upgrade --wait --timeout 90s` with a new annotation: Helm exited 1 after 90.2 s with `Error: UPGRADE FAILED: resource Deployment/aios/aios not ready. status: InProgress, message: Available: 0/1` and `context deadline exceeded`. The pod was `Init:Error` with 3 restarts in 90 s. The init container logged `error: password authentication failed for user "aios_owner"` (`code: '28P01'`) with a stack through `migrate.js`, and no secret | 46810363212 | Ran it. As expected |
| After the merge, the workflow started by hand with `spikes` on, on main c94c6ee: it passed with no `UNEXPECTED` line and the same answers (deleting the Ready pod 2.5 s, the pod held on migrate's lock 30.7 s, 11 samples with no overlap) | 46813740453 | Ran it |

Not run: the owner Secret's file mode inside the init container (it mounts with the same `defaultMode`, and the init container's exit 0 shows it read the file); the server's own `SIGTERM` handling during the time between start and listening.

### Kubernetes plan, Task 6 (2026-12-02)

`deploy/chart/ci/install-test.sh deploy/chart` now installs the real chart with `deploy/chart/ci/values.yaml`, behind Traefik 42.3.1 with its defaults, and runs seventeen named checks: the install, then sixteen that each run in their own subshell, so one failure prints `FAILED: <name>` and the rest still run. The log ends with `every check passed` or `FAILED checks:` and the list. The uninstall check runs only when every check before it passed, so a failed release stays for the workflow's failure step. The spikes and the workflow's `spikes` input are gone: Task 1's rows above keep their answers. Same versions as Task 1.

| Finding | Run | Status |
|---|---|---|
| Every check passes, eighteen `ok:` lines (one per check, plus the fixture's `the database roles exist`) and `every check passed` | 46821822456 | Ran it |
| `helm install --wait` printed `STATUS: deployed` and took 4 s, inside the 120 s the check allows | 46821822456 | Ran it |
| Deleting the Ready pod took 2.1 s; its successor was Ready 3.3 s later | 46821822456 | Ran it |
| A pod deleted while its init container waited on migrate's lock (held by a `psql` session, the waiting lock row and the `migrate` container `running` both seen first) went in 0.8 s, with `terminationGracePeriodSeconds` 130. Task 1 measured 30.7 s before the handlers: `migrate-all.js` now ends on `SIGTERM` as process 1 | 46821822456 | Ran it |
| A failed migration: `helm upgrade --wait --timeout 90s` exited 1 after 90.3 s, printing `Error: UPGRADE FAILED: resource Deployment/aios/aios not ready. status: InProgress, message: Available: 0/1` and `context deadline exceeded`. No `app` container ran, and the `migrate` log held `28P01` and neither the wrong password nor `postgres://` | 46821822456 | Ran it |
| Break: the owner Secret mounted in the app container. Only `the app holds no owner URL` failed (`the app container holds: /run/secrets/owner`); the render job failed too | 46822474481 | Ran it |
| Break: `clientAddress.header` set to `x-client-address`, which Traefik never sets. Only `a forged address does not become the rate-limit key` failed (newest key `no-trusted-ip|/get-session`, client pod 10.244.0.8) | 46823115154 | Ran it |
| Break: the app started without `ulimit -c 0`. Only `core dumps are off and node is process 1` failed (`Max core file size unlimited unlimited`); the render job failed too | 46823721947 | Ran it |

| After review: one wrapper prints `FAILED: <name>` for any non-zero exit and runs the check's cleanup (the lock session, the `aios-owner` Secret); the held pod's delete gives up at 30 s; the forged-address check asserts 200 and reads only the row its request wrote; the owner and pepper checks follow the Secrets' keys. Every check passes, eighteen `ok:` lines. Install took 8 s, the held pod went in 0.8 s | 46888956114 | Ran it |
| Break: a bare `false` at the top of the uid check, with no `failed` after it. The log printed `FAILED: the app runs as uid 1000 (line 191: false exited 1)`, every other check `ok:`, and `not run: uninstall leaves the operator's Secrets, because an earlier check failed` | 46889809478 | Ran it |

For the two breaks the render checks also refuse, the break commit dropped `install`'s `needs: render` so the cluster job still ran, and its put-back restored it.

### Kubernetes plan, Task 7 (2026-12-02)

`.github/workflows/server-release.yml` publishes only on a pushed tag `server-v<version>`. Started by hand, or on a pull request that changes the workflow, `deploy/Containerfile` or `deploy/release-check.sh`, it runs a dry run. `check` runs `deploy/release-check.sh`, the main check and `deploy/chart/check.mjs`. Then the job builds `linux/amd64` and `linux/arm64`, starts the arm64 image, runs `install-test.sh` on the amd64 image in kind, and pushes nothing. The first rows below were run with one `release` job that skipped its publishing steps. Since the review a read-only `dry-run` job does this, and `release` runs only on a tag. The pull request trigger exists because a workflow can be started by hand only once it is on the default branch.

| Finding | Run | Status |
|---|---|---|
| The dry run passes. `check` printed `skipped: the tag check, no tag on a pull_request run of 29/merge` and `skipped: the main check, ...`. `release` built both architectures, `install-test.sh` on `ghcr.io/jrmatherly/ai-os-multiuser/server:0.1.0` ended `every check passed`, and the log shows `skipped: push of the image ghcr.io/jrmatherly/ai-os-multiuser/server:0.1.0, a pull_request run publishes nothing` and the same for the chart. Sign-in, registry check, push, attestation and chart push all show as skipped steps | 46895667352 | Ran it |
| Spike 2: the arm64 image starts under emulation. `node -p process.arch` printed `arm64`, and `node dist/main.js` with no configuration stopped with `ConfigError: Missing or invalid: PUBLIC_URL, BETTER_AUTH_SECRETS, PERSONAL_KEY_PEPPER`. The brief's `node -e "import('./dist/main.js')"` printed no error: it loads the module, but `main()` runs only when `main.js` is node's script, so the check runs the image's own command | 46895667352 (passing), 46895167593 (the import, failed) | Ran it |
| The arm64 build took 11 s after the amd64 one (25 s): every build-stage step was `CACHED`, so the build stage ran once on the runner's platform and the arm64 final stage only copies. The whole `release` job took 4 min 49 s, the install test 2 min 43 s of it | 46895667352 | Ran it |
| Spike 1, Docker: `deploy/Containerfile` with `ARG BUILDPLATFORM` and `FROM --platform=$BUILDPLATFORM` builds with `docker build` and passes every install check | 46895167401 (`kubernetes`) | Ran it |
| Spike 1, Buildah: containers/common's `docs/Containerfile.5.md` (commit 432ef33) says the platform ARG values "are **not** automatically populated" and must be declared, and lists `BUILDPLATFORM`. So the file declares `ARG BUILDPLATFORM` before the first `FROM`. Buildah's own `buildah-build.1.md` (v1.46.1) does not mention it | | Inferred, until the owner's next `./deploy/up.sh` |
| `deploy/release-check.sh` refuses a wrong tag: `GITHUB_REF_NAME=server-v9.9.9` exited 1 with `refusing: the tag is server-v9.9.9, and apps/server/package.json's version is 0.1.0`; `server-v0.1.0` exited 0; the changelog heading renamed exited 1 with `refusing: apps/server/CHANGELOG.md has no heading "## 0.1.0"`. After review the heading is matched as a fixed string. With the heading changed to `## 0x1y0` the check exits 1 (the old pattern accepted that heading). `server-v9.9.9` still exits 1 and `server-v0.1.0` passes | local | Ran it |
| The registry's answer for something absent, asked anonymously of public ghcr.io paths: `docker manifest inspect` printed `manifest unknown` for a missing tag and for a missing repository; `helm show chart` printed `... : not found`. So the absence check asks with `docker manifest inspect` for both the image and the chart, and only `manifest unknown` counts as absent | local | Ran it |
| After review, two jobs after `check`. `dry-run` (pull requests and runs started by hand, token `Contents: read`, `Metadata: read`, `Packages: read` per its log) and `release` (a pushed `server-v*` tag only, with `packages`, `id-token` and `attestations` write) run the same build and test steps, declared once with YAML anchors, each in its own builder. Only `release` has the publishing steps. On this pull request `check` and `dry-run` passed and `release` was skipped. `dry-run` ended `every check passed` and printed `ok: the arm64 image loads dist/main.js`. QEMU's `tonistiigi/binfmt` (qemu-v10.2.3-68) and BuildKit (v0.35.1) ran by digest | 46905096729 | Ran it |
| The first tag's registry question, signed in. `dry-run` logs in with its read-only `GITHUB_TOKEN` (`Login Succeeded` for docker and Helm), then runs the same `classify` the release uses. It printed `image ghcr.io/jrmatherly/ai-os-multiuser/server:0.1.0: absent` and `chart ghcr.io/jrmatherly/ai-os-multiuser/charts/aios:0.1.0: absent`, so ghcr.io answered `manifest unknown` for both packages, which do not exist yet. The first tag would not be blocked there | 46905096729 | Ran it |
| `release` asks the same question with a token that holds `packages: write`. `docker manifest inspect` asks only for `pull`, so a wider token should not change the answer from `manifest unknown` | | Inferred. Run by the first tag, Task 10 |
| An image already in the registry is used only when `gh attestation verify oci://<image>@<digest> --repo <repo> --source-ref <tag ref> --signer-workflow <repo>/.github/workflows/server-release.yml` passes. Otherwise `release` stops with `refusing: <image> (<digest>) is in the registry, and this workflow did not attest it for <ref>`. The chart is not attested, so a chart already there is taken on trust (comment in the workflow) | | Not run: needs a tag and an image already pushed |
| Spike 3: whether a package pushed with `GITHUB_TOKEN` is created private | | Not run: needs the first tag, Task 10 |
| Spike 4: whether `gh attestation verify` works for a public image with no GitHub sign-in | | Not run: needs the first tag, Task 10 |

### Kubernetes plan, Task 9 (2026-12-02)

`deploy/examples/cloudnative-pg.yaml` on CloudNativePG 1.30.2 (its release manifest, SHA-256 `ea4cc355…bc68c` as GitHub lists the asset), PostgreSQL `ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie`, kind's `kindest/node:v1.37.0`, Helm v4.3.2. Job `cloudnative-pg` of workflow `kubernetes`, in namespace `aios` labelled `restricted`. Those runs had the database and the server in `aios`; the job now puts the database in `aios-db`, also labelled `restricted` (run 46951607268, below). Three runs of the job's budget of eight in the first round (46916711741, 46917954353, 46919133586). The review's fix round (commits 34a5445 and the next) was pushed during the GitHub Actions outage of 2026-12-02. Its runs are under "Kubernetes plan, the runs at the branch head".

| Finding | Run | Status |
|---|---|---|
| The declarative form worked on the first run: `managed.roles` for the three roles (`aios_owner` made by `initdb` as the database's owner, then given `BYPASSRLS` by its managed role), a `Database` resource for `aios` with schema `auth` owned by `aios_auth`. No ordering failure. The database's status read `{"applied":true,...,"schemas":[{"applied":true,"name":"auth"}]}` | 46916711741, 46917954353 | Ran it |
| The revoke of `TEMPORARY` from `PUBLIC` has no declarative form: `DatabaseSpec` lists no privilege field (CNPG release-1.30 `cloudnative-pg.v1.md`). It was the one statement in `postInitApplicationSQL` until 2026-12-02, when the example also made `aios_auth` and `aios_app` and granted them `CONNECT` ahead of CloudNativePG 1.31 (`deploy/KUBERNETES.md`, "CloudNativePG 1.31") | | Checked at source |
| Before any migration, the example holds what `roles.sh` makes: roles login, not superuser, no `CREATEROLE`/`CREATEDB`/`REPLICATION`, `BYPASSRLS` on `aios_owner` only; `aios` owned by `aios_owner`, `auth` by `aios_auth`; `aios_app` has no `TEMP`. It held about 22 s after `kubectl wait --for=condition=Ready cluster/aios-db` returned, so the step polls | 46916711741 | Ran it |
| Break: the `postInitApplicationSQL` revoke removed. The step failed with the last line `aios_owner\|aios_auth\|t` (aios_app has `TEMP`), every other line as wanted | 46917954353 | Ran it |
| `install-test.sh` with `AIOS_SKIP_POSTGRES=1` and `AIOS_PSQL_POD=pod/aios-db-1` passed unchanged: seventeen `ok:` lines and `every check passed`. Its `psql -U postgres -d aios` works in the CloudNativePG pod as is: the operator sets `PGHOST` to the socket directory (`pkg/specs/pods.go` at v1.30.2) and local connections use `peer`. The fixture path (`install`) passed in the same run | 46916711741 | Ran it |
| `kubectl delete -f` on the example: the `Cluster` and `Database` went, then `get cluster,pods,pvc` listed none in `aios`, and `kubectl get pv` printed `No resources found`. The six Secrets the job made (three passwords, three for the chart) stayed. CNPG's own docs do not say this: release-1.30 `faq.md`'s entry "Does CloudNativePG wipe the data directory of PostgreSQL when a cluster is deleted?" is `TODO` | 46916711741 | Ran it |
| CloudNativePG 1.30's pods ran under the `restricted` Pod Security Standard with the operator's defaults | 46916711741 | Ran it |
| CNPG 1.30.x supports Kubernetes 1.34, 1.35 and 1.36, and lists 1.37, 1.33, 1.32 and 1.31 as "Tested, but not supported" | `supported_releases.md` at v1.30.2 | Read |
| kind ran `kindest/node:v1.37.0` for the CNPG job | 46916711741 | Ran it |
| The head run of the first round: `ok: the example holds what roles.sh makes`, `every check passed`, the delete step's `get pv` printed `No resources found`; `install` passed | 46919133586 | Ran it |
| Write access to a `Cluster` gives superuser-level control and control of its pods (CNPG security.md at v1.30.2, "Trusted Cluster Resource Writers"). The operator's ClusterRole `cnpg-manager`, bound cluster-wide to `cnpg-system/cnpg-manager`, has `get list watch` and more on `secrets` and `create` on `pods/exec` (`cnpg-1.30.2.yaml`) | | Read |
| Fix round: the database check also compares `rolinherit`, `rolconnlimit`, `rolvaliduntil`, memberships to or from the three roles, and the roles beyond them (`postgres`, `streaming_replica`, `cnpg_metrics_exporter` expected); the job waits on the `Database`'s `applied` and prints the reconciled roles; it prints kind's reclaim policy; `changes` answers `example=true` when the diff fails; `cloudnative-pg` uses `!cancelled()`. The run printed the check's `ok:` line on try 1, the reconciled roles and the reclaim policy (rows below). It did not show `changes` with a failing diff, or `cloudnative-pg` after a failed `install` | 46951607268 | Ran it, but for those two branches |

### Kubernetes plan, Task 10, step 1 (2026-12-02)

The record: the spec's "Phases", "Deployment" and "Open and unverified", the phase skeleton, the plan's "Revision after building" and two lines of the guide's section 11. No code changed. Each row was read or run at this step, on branch head `694dc1a` plus the record's own edits.

| Finding | Source | Status |
|---|---|---|
| The newest run of workflow `kubernetes` is on commit `5573396`: `changes`, `render`, `install` and `cloudnative-pg` all succeeded. Job `install` printed the eighteen `ok:` lines the guide's section 11 names, then `every check passed`, on `kindest/node:v1.37.0`. Job `cloudnative-pg` printed `ok: the example holds what roles.sh makes`, the same checks and `every check passed` | 46919133586, `gh run view` and its log | Ran it |
| No workflow had run on `34a5445` or `694dc1a` at this step: `gh run list` on the branch showed nothing after `5573396`. Since then `34a5445` has runs and `694dc1a` has none (see "the runs at the branch head") | `gh run list --branch phase-4-kubernetes-build` | Read |
| On `5573396` the same install check failed once in another workflow. In job `dry-run` of Server release, `helm install --wait took 15s`, then `FAILED: helm install --wait exits 0 and the pod is Ready` with `Ready: True` and `restarts (migrate, app): 10`, which is the two counts 1 and 0 printed together (read in `install-test.sh`): one restart of `migrate`. `kubectl get pods` in the failure step listed the pod `1/1 Running`, and the events show two container starts a second apart and one failed startup probe. The failure step printed nothing for `migrate`: at that commit it read the last attempt's log, not the failed one's. Since `f5fc916` it also prints `kubectl logs --previous`. The database's log holds one error, `relation "auth.oauthResource" does not exist`, once. It is not the cause: runs 46822474481 and 46823115154 hold the same line and passed the install check, and `@better-auth/oauth-provider` 1.7.29 treats that missing table as expected when the auth object is built (read in its `dist`, `logStartupSeedFailure`). The line is there once for two attempts, so the first attempt ended before it reached that probe (inferred). The cause is not found. The build's ledger put this failure down to the GitHub Actions outage. The log shows a container restart inside the cluster, which an outage of the service does not explain | 46919133335, `gh run view --log-failed` | Ran it. Not explained |
| On `5573396`, `CI` job `check` failed in `actions/setup-node` with `Could not get pnpm cache folder path`, before any test ran. Job `browser` passed | 46919133257 | Ran it. That run was not run again. `CI` passed on later commits (below) |
| The dry run of the release workflow passed earlier: `check` and `dry-run` succeeded, `release` skipped | 46905096729, on `5f0a088` | Ran it |
| No tag `server-v0.1.0` exists, here or on the remote | `git tag -l`, `git ls-remote --tags origin 'server-v*'` | Ran it |
| The server checks only the pepper's length at start: `PERSONAL_KEY_PEPPER` must be base64 of 32 bytes. Setting up a personal space wraps the new key under whatever pepper the server holds | `packages/core/src/config/config.ts`, `packages/core/src/keys/user-keys.ts` | Read. A wrong pepper on a running server: not run |
| `deploy/chart/check.mjs` runs kubeconform with `-strict -summary -kubernetes-version 1.35.0` and no schema location, so each run fetches the schemas from kubeconform's default location | `check.mjs`; the default location is from kubeconform's documentation, not re-read | Read |
| Locally, with the record's edits: `KUBECONFIG=/dev/null node deploy/chart/check.mjs` printed `chart ok`; `pnpm lint` checked 297 files with no fix; `pnpm turbo run typecheck` 8 of 8; `@aios/core` 461 passed and 1 skipped; `@aios/server` 1108 passed and 15 skipped, with `TEST_PG_URL` set | local | Ran it |

Not run at this step: the web and desktop suites and the browser tests; anything on a cluster; any workflow, since GitHub Actions was in an outage.

### Kubernetes plan, the runs at the branch head (2026-12-02)

After the outage. The head of `phase-4-kubernetes-build` is `9afc5b4`. Each row was read in the run's log (`gh run view <id> --log`) unless it says `gh run view`, which is the jobs' conclusions only.

| Finding | Run | Status |
|---|---|---|
| At `9afc5b4`, workflow `kubernetes`: `changes`, `render`, `install` and `cloudnative-pg` succeeded. `render` printed `chart ok`. `install` printed the eighteen `ok:` lines of the guide's section 11, in its order, then `every check passed`, on kind v0.33.0 with `kindest/node:v1.37.0`; `helm install --wait took 6s` | 46951607268 | Ran it |
| `cloudnative-pg`, same run, with the database in `aios-db` and the server in `aios`, both labelled `restricted`: the `Cluster` wait returned at 19:27:41 and the `Database` wait at 19:28:01, 20.6 s later by the log's timestamps; then `reconciled roles: ["aios_auth","aios_app","aios_owner"]` | 46951607268 | Ran it |
| The example's `kubectl apply` worked on the first of its six tries: one `created` line each for the `Cluster` and the `Database`, 0.7 s after the step began, and no error | 46951607268 | Ran it |
| `ok: the example holds what roles.sh makes (try 1)`. The step then printed what it compared: `role\|aios_app\|t\|f\|f\|f\|f\|f\|t\|-1\|never`, the same for `aios_auth`, `role\|aios_owner\|t\|f\|f\|f\|f\|t\|t\|-1\|never`, `owners\|aios_owner\|aios_auth\|f`, `memberships\|0`, `other roles\|cnpg_metrics_exporter,postgres,streaming_replica`, `connect\|aios_app,aios_auth` | 46951607268 | Ran it |
| `ok: aios-db holds no aios-pepper, and aios holds no Cluster and no password Secret` | 46951607268 | Ran it |
| `install-test.sh` against the example, with `AIOS_PSQL_NAMESPACE=aios-db` and URLs on `aios-db-rw.aios-db.svc:5432`: seventeen `ok:` lines (all but `the database roles exist`) and `every check passed` | 46951607268 | Ran it |
| Delete step: before, `aios-db` held the claim `aios-db-1` and six Secrets (three passwords and the operator's `aios-db-ca`, `aios-db-replication`, `aios-db-server`). `kind's storage class reclaims with: Delete`. 15 s after `kubectl delete -f`, `get cluster,pods,pvc,secrets` listed only the three password Secrets and `kubectl get pv` printed `No resources found` | 46951607268 | Ran it |
| The pins: the build resolved `docker.io/library/node:24-slim@sha256:f3690d9d…b48f`, and Helm printed `Pulled: ghcr.io/traefik/helm/traefik@sha256:a702a431…bc33`, in both jobs. The digests of `postgres:18`, Traefik's image, `whoami` and `curl` are in the files the run used (`deploy/chart/ci/`). Its log does not print them | 46951607268 | Ran it. Those four digests: read in the files |
| At `9afc5b4`, `Server release`: `check` and `dry-run` succeeded, `release` skipped. `dry-run` pulled `binfmt` and `buildkit` by digest, printed `ok: the arm64 image loads dist/main.js`, the eighteen install `ok:` lines and `every check passed` (`helm install --wait took 8s`), then `image …/server:0.1.0: absent` and `chart …/charts/aios:0.1.0: absent` | 46951606731 | Ran it |
| At `9afc5b4`, `CI`: `check` and `browser` succeeded | 46951606769 | `gh run view`, and the test summaries in its log |
| At `9afc5b4`, `Desktop`: `test` and `package` succeeded on macOS and on Windows | 46951607405 | `gh run view` |
| At `22cce6a`, the first commit with the digest pins, the two namespaces and the `CONNECT` grant: `kubernetes` passed its four jobs with the same lines (`(try 1)`, the split's `ok:` line, `connect\|aios_app,aios_auth`, `kind's storage class reclaims with: Delete`, `every check passed` in both jobs). `CI` passed | 46949940843, 46949940567 | Ran it; `CI` by `gh run view` |
| The commits between: `34a5445`, `8b62bbe`, `a9290b6` and `6ddf711` each have a `kubernetes` run whose four jobs succeeded, and a `CI` run that succeeded. `694dc1a` and `49e4927`, `f5fc916`, `08b2e66` have no run of their own in `gh run list` | 46931864894, 46937129145, 46940802716, 46948299300 | `gh run view`, logs not read |
| The `migrate` restart of run 46919133335 has not happened again. These four logs hold no `restarts (` line and no `FAILED: <check name>` line, which is what a failed check prints. The other four `Server release` runs since passed `dry-run` (46931864977, 46937128830, 46948299150, 46949940644) | 46951606731, 46940802768, 46951607268, 46949940843 | Ran it; the other four by `gh run view`. The cause is still not found |
| `Server release` on `a9290b6` failed in `dry-run` after `every check passed`: `docker manifest inspect` of the image got `503 Service Unavailable`, and the step stopped with `refusing: the registry gave an answer that is neither present nor manifest unknown`. The chart's lookup answered `absent` | 46940802768 | Ran it. Not run again |
| `Desktop` on `34a5445` failed in `test (windows-latest)`: tests in `src/connect/client.test.ts` and `src/standalone/first-run.test.ts` timed out at 5000 ms. The other three jobs passed. `Desktop` passed on `8b62bbe`, `a9290b6` and the head | 46931864869 | Ran it (`--log-failed`). Cause not looked for |

Not run at this step: anything on CloudNativePG 1.31; `podman compose up` with the pinned image names; any command of the guide that no CI job runs.

### Identity plan: what its author checked (2026-12-02)

The plan is `../plans/completed/2026-12-02-phase-4-identity.md`. Its table "Checked for this plan" lists every finding of `phase-4/identity.md` that was read in the code or in the plugins' source again. These were run. Each ran on PGlite in memory with a bare Better Auth 1.7.29 and only the plugins under test, in a scratch install of `phase-4/scripts/identity/package.json`. None ran through this repository's `createAuth`, its hooks or PostgreSQL. No container was started.

| Finding | How it was checked | Status |
|---|---|---|
| The research's five scripts give their recorded results again: every step of `p4-saml` has the same status, redirect and session, and `p4-scim`, `p4-scim-revoke`, `p4-scim-entra` and `p4-passkey` differ from their `.out` files only in ids and times | ran each, with a new `idp.key` and `other.key`, and compared with the kept output | Ran it |
| The single sign-on plugin checks neither the metadata nor the certificate of a deploy-time SAML provider at start. Metadata that is not XML throws at the first sign-in start. Metadata with no certificate, and a certificate text that is not one, both pass the sign-in start | `phase-4/scripts/identity/p4-plan-saml-config.mjs` | Ran it |
| A store of our own `AsyncLocalStorage`, set around `auth.handler`, is visible inside the SCIM plugin's `identity.reconcileUser`. When the handler returns, a query on the database's own handle answers, so the transaction has committed | `p4-plan-deprovision.mjs`, steps 1 and 3 | Ran it |
| A `member` row created with the supplied `database` inside `reconcileUser` exists after the one create request. A deactivation's ban and row deletes are there after its one request | the same script, steps 1 and 3 | Ran it |
| The same deactivation sent a second time answers 200 and does not call `reconcileUser`. DELETE calls it with `active` false and no sources. A create with a known `externalId` returns to the same user and calls it with `active` true | the same script, steps 3, 7 and 8 | Ran it |
| A user that SCIM made signs in through SAML when our `resolveUser` finds them by email, reads their `scimUser` row and calls `acquireActiveSCIMUserLink` with that row's `externalId`, then answers `link`. The `externalId` (`entra-object-id-1`) was not the NameID. A second sign-in answers `continue`. While deactivated the function returns no link | the same script, steps 2 to 4 | Ran it. No two requests ran at once, so its locking was not exercised |
| With `identity.resolveUser` returning `link`, a pushed person who already has a password account and the role `editor` is linked, keeps the role and keeps the account. With `create` for an address that is taken, the push answers 409 `uniqueness` | the same script, step 9 | Ran it |
| A SCIM update that changes the email rewrites `user.email`. `databaseHooks.user.update.after` fires for every SCIM write to a managed user, after `reconcileUser`, whether or not the email changed. `session.delete.after` fires once per deleted session | the same script, steps 3, 5 and 7 | Ran it |
| A token whose scopes are the two user scopes gets 403 on `/Groups`. A wrong token gets 401 | the same script, step 6 | Ran it. The plan's token also holds `scim.groups.read`, which was not run |
| The statements Better Auth compiles for three extra `ssoProvider` columns, the seven SCIM tables and the `passkey` table all match `EXPECTED` of `apps/server/src/migrate-all.ts`, on an empty database (47 statements) and on one made by today's plugins that holds a user (31 statements: 8 tables, 4 added columns, their indexes). The user is still there, and a second run compiles nothing | `p4-plan-migrations.mjs`, with the pattern copied from `migrate-all.ts` | Ran it. The script declares a fourth column, `trusted`, that the plan does not keep |

Not run for the plan: stored providers through the register, update and delete calls, the mutation guard, Keycloak as a SAML provider, a browser's WebAuthn, and anything with two requests at once. Each is a spike in the task that needs it.

### Identity plan: review and decisions (2026-12-02)

| What | Where | Status |
|---|---|---|
| Two reviewers read the plan, and all 24 of their findings were folded in | the plan, "Review (2026-12-02)" | Each finding was checked against the file and line it cites. Nothing was run but `wildcardMatch` |
| What standards and other products do about the four decisions the review raised | `phase-4/identity.md`, "Four decisions, researched (2026-12-02)" | Reported: fetched on 2026-12-02 by the researcher, not fetched again |
| The owner's four decisions, D1 to D4, and what writing them in left for him | the plan, "Decided by the owner (2026-12-02)" and "For the owner"; the spec's "Owner decisions" table | Decided by the owner |
| What the decisions rest on in `@better-auth/scim` and `@better-auth/passkey` 1.7.29 | the plan, "Checked for this plan", the row "Read for the owner's decisions" | Read in the unpacked packages. None run. The plan's Tasks 4 and 5 hold the spikes |

### Identity plan, Task 1 (2026-12-02)

Each ran through this repository's `createAuth`, on PGlite and PostgreSQL (`aios-test-pg`), with answers signed by `samlify` 2.15.1 in `apps/server/src/testing/mock-saml.ts`.

| Finding | How it was checked | Status |
|---|---|---|
| The spike: an app's authorize request does not survive a SAML sign-in. With `oauth_query` in the `/sign-in/sso` body, the ACS answers with a redirect to the `callbackURL` (`/`), not to `/consent?`. The plan's second outcome was applied: the sign-in page passes `callbackURL: "/sign-in?" + <query>` for a provider sign-in, and on arriving signed in with a signed query posts `/api/auth/oauth2/continue` with `{ postLogin: true, oauth_query }`, which answers 200 with a `url` to `/consent?` | `saml.test.ts`: `an app's authorize request continues after a SAML sign-in`, first in the plan's form (failed: location `/`), then in the applied form (passes) | Ran it. The page's half (`SignIn.tsx`) is not run in a browser |
| `algorithms: { onDeprecated: "reject" }` does not refuse a SHA-1 signature. An answer whose `SignatureMethod` is `rsa-sha1` and `DigestMethod` is `sha1` signs in. The plugin's `validateSAMLAlgorithms` checks only `response.sigAlg`, and `samlify`'s POST flow sets it to `null`; `verifySAMLAssertionSignature` passes no algorithm allow-list | `saml.test.ts`: `a SHA-1 signature is refused`, which fails; the algorithms printed from the signed XML; read in `@better-auth/sso` 1.7.29 `dist/index.mjs` (`validateSignatureAlgorithm`, `processSAMLResponse`) and `samlify` 2.15.1 `build/src/flow.js` | Ran it. Resolved by the controller's ruling: our own check, below |
| Our AuthnRequest's `NameIDPolicy` and our metadata's `NameIDFormat` are `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress`, because `samlConfigOf` sets no `identifierFormat` | a one-off test that printed both | Ran it. Resolved by the controller's ruling, below |
| The spike again, with the ACS post sent as a browser's navigation (`sec-fetch-mode: navigate`, `accept: text/html`): still no continuation, the ACS answers with the `callbackURL`. An OpenID Connect sign-in sent the same way continues to `/consent?` on its own, with `callbackURL` `/` and with `/sign-in?<query>` alike; without those two headers it answers with the `callbackURL` | one-off runs, then `sso.test.ts`: `an app's authorize request continues after an OpenID Connect sign-in` | Ran it |
| Fix for SHA-1: a before-hook on `/sso/saml2/sp/acs` parses the posted answer with `@xmldom/xmldom` 0.9.12 (the plugin's copy) and refuses unless every `SignatureMethod` and `DigestMethod` in the XML-signature namespace is SHA-256 or stronger, with at least one `SignatureMethod`. A SHA-1 answer, one respelled with `&#x73;ha1` (whose signature still verifies) and one that is not XML end at `/sign-in?error=saml_error` with no session. With the hook removed, the three are accepted or refused otherwise | `saml.test.ts`, `saml-algorithms.test.ts`; Step 4 of the fix | Ran it |
| Fix for the NameID format: with `samlConfig.spMetadata.metadata` set to metadata of our own that lists no `NameIDFormat`, samlify's sign-in request carries `<samlp:NameIDPolicy AllowCreate="true"/>` with no `Format`: samlify drops an attribute whose value is undefined (`build/src/libsaml.js:449-455`), and takes the SP's format from its metadata (`build/src/entity.js:74`, `metadata-sp.js:127-131` adds `emailAddress` only to metadata it generates). The plugin uses given metadata as is (`createSP`, `dist/index.mjs:1671-1680`). With custom metadata the plugin takes the signed-assertion policy from its `WantAssertionsSigned`, so the config's `wantAssertionsSigned` alone no longer decides it | `saml.test.ts`: `our sign-in request asks for no NameID format`; Step 4 of the fix | Ran it. What a real provider then sends is not run |
| With the sign-in page's `errorCallbackURL: "/sign-in"`, every refusal the tests make already lands on `/sign-in?error=`, `saml_error` included. A sign-in started with no `errorCallbackURL` sends a bad signature to `<PUBLIC_URL>/api/auth/error?error=saml_error` and a rule's refusal to `<PUBLIC_URL>/api/auth/error?error=<CODE>`; the after-hook's ACS branch moves both to `/sign-in` | a one-off test, then `saml.test.ts`: `a refusal of a sign-in started without an error page ends at the sign-in page` | Ran it |
| When Task 1 was built, a response started in another browser was accepted: the plugin's ACS checks no cookie, and the tests posted with none. The final review's fix wave closed this with the server's own start cookie (commit b2b8f0f; `saml.test.ts`). The after-hook can replace the ACS's location. `samlify` refuses a forged second assertion (`a forged assertion beside the signed one is refused`) | `saml.test.ts` | Ran it. The plan's three "Not verified" expectations hold |
| Every SAML sign-in prints `Construct identity  provider - missing endpoint of SingleLogoutService` to standard error, from `samlify`'s `IdentityProvider` when the plugin builds one with no logout service | seen in test runs; read in `samlify` 2.15.1 `build/src/metadata-idp.js:136` | Ran it |

### Identity plan, Task 2 (2026-12-02)

Run locally against Keycloak 26.8.2 (`quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e...`, CI's pinned image) on OrbStack, with `apps/web/e2e/keycloak/aios-realm.json` imported, through `pnpm --filter @aios/web e2e` with `E2E_OIDC_ISSUER=http://127.0.0.1:8180/realms/aios`. CI run 47003546534 (PR 31, commit 3a7b0f0) passed the same `saml.spec.ts` tests.

| Finding | How it was checked | Status |
|---|---|---|
| The SAML client imported as written, first try. Its attributes: `saml.assertion.signature` `true`, `saml.server.signature` `false`, `saml.client.signature` `false`, `saml.signature.algorithm` `RSA_SHA256`, `saml_name_id_format` `persistent`, `saml_force_name_id_format` `true`, `saml.force.post.binding` `true`, `saml_assertion_consumer_url_post` the ACS. Mappers: two `saml-user-property-mapper` with `user.attribute`, `attribute.name`, `attribute.nameformat` `Basic`, `friendly.name`. The names were read in Keycloak 26.8.2's source before the run (`SamlConfigAttributes.java`, `SamlProtocol.java`, `SamlClient.java`, `SamlProtocolFactory.java`, `AttributeStatementHelper.java`, `ProtocolMapperUtils.java`) | the five tests in `apps/web/e2e/saml.spec.ts` pass with no change to the realm | Ran it locally |
| The NameID Keycloak sent is `Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent"`, value `G-<uuid>`, for a request that names no format | a one-off spec that saved the `SAMLResponse` posted to our ACS | Ran it locally |
| Keycloak signs the assertion itself: one `dsig:Signature`, inside `saml:Assertion`, the `samlp:Response` unsigned, `rsa-sha256` with an `xmlenc#sha256` digest and exclusive canonicalization. It passes `wantAssertionsSigned` and our SHA-256 check | the same capture; the sign-in test passes | Ran it locally |
| `keycloakSaml` reads the real descriptor: entity ID `http://127.0.0.1:8180/realms/aios`, redirect address `<issuer>/protocol/saml`, a certificate `node:crypto` reads (`CN=aios`) | a one-off Vitest run against the running Keycloak | Ran it locally |
| With another valid certificate for `kc-saml` (`openssl req -x509 ... -subj /CN=other -days 2`), `a person signs in at Keycloak's SAML form and joins as a member` fails: the browser ends at `/sign-in?error=saml_error&error_description=Invalid+SAML+response`, and the page's alert reads the `saml_error` sentence | the break, run locally against Keycloak 26.8.2 and not pushed; then put back | Ran it locally |
| Keycloak has no SAML mapper for the full name (the `mappers` folder of 26.8.2), so `displayName` carries the first name | read in source; the captured response has `displayName` `Erin` | Ran it locally |

### Identity plan, Task 3 (2026-12-02)

Each ran through this repository's `createAuth` and `createApp`, on PGlite and PostgreSQL (`aios-test-pg`), with `@better-auth/scim` 1.7.29.

| Finding | How it was checked | Status |
|---|---|---|
| The plan's stop condition did not occur: a `POST /api/auth/scim/v2/Users` with a bearer token, no `Origin` and no cookie passes the session gate (which calls `getSession` with every header) and the origin check, and answers 201 | `scim.test.ts`: `a create through the app makes a user` | Ran it |
| An instance built from `createAuth(...).options` with plugin `scim` filtered out, as `provider.test.ts` builds phase 1's, throws `OAuth Provider extensions register client discovery id "cimd" more than once`: `cimd` registers itself with the OAuth provider when the first instance is built. Leaving `cimd` out too works; it declares no table (read in `@better-auth/cimd` 1.7.29, `dist`: no `schema`) | the upgrade test, first as the plan wrote it (failed), then with `cimd` also left out (passes) | Ran it |
| A full instance (SCIM included) on a database without the SCIM tables refuses to create a user: `BetterAuthError: Database schema mismatch` | the upgrade test, in an intermediate form that created the user through the full instance | Ran it. The server migrates before it builds its instance, so a start is not affected (inferred) |
| With the rate rule removed both 150-request tests fail; written `/scim/v2/*` only the per-person read fails; with the 404 branch removed `/ServiceProviderConfig` answers 200 with SCIM off | Step 3 of the task | Ran it |

### Identity plan, Task 4 (2026-12-02)

On PGlite and PostgreSQL (`aios-test-pg`), with `@better-auth/scim` 1.7.29. The spike ran first on a bare Better Auth 1.7.29 (organization, admin and SCIM plugins, its own `identity` callbacks) and then through this repository's `createAuth` and `createApp`. Neither spike was committed.

| Finding | How it was checked | Status |
|---|---|---|
| The spike passed. After a create, the plugin hands `reconcileUser` the new record's `profileSourceId`; clearing it with `database.update` on `scimSubject` commits with the create. A PATCH that replaces `emails` and `displayName` then answers 200, leaves `user.email` and `user.name`, and the record shows the new values | both spikes, step 2 | Ran it |
| After the clear, a deactivation answers 200 and the plugin deletes the person's sessions; the same deactivation again answers 200 and calls `reconcileUser` not at all; a reactivation answers 200; a DELETE answers 204 and calls `reconcileUser` with `active` false and no sources, and its tombstone holds `profile` `preserve`; a new push of the same `externalId` answers 201 and finds the same user, whose address stays the old one | both spikes, steps 3 to 6 | Ran it |
| `@aios/core` resolves from `dist`, so a new audit type needs `pnpm --filter @aios/core build` before the server's tests see it: unbuilt, the create answered 500 when the audit sink refused `directory.added` | the createAuth spike's first run | Ran it |
| The paired sign-in's owner-and-administrator guard is shadowed by the other-NameID guard for anyone who has signed in there: removing it left the brief's tests green. A person the directory created and an owner raised to administrator before their first sign-in has no such account, and the test now covers them | Step 3 of the task | Ran it |
| Removing `acquireActiveSCIMUserLink`'s check, not the call, survives every test the brief lists, because none signs in a deactivated person. `a person whose directory record is inactive is refused at the paired provider` was added for it | Step 3 of the task | Ran it |
| Review fix: the paired provider's address link is kept to its domains unless the provider verified the address. A pushed `@elsewhere.test` person ends at `DOMAIN_NOT_ALLOWED` at the paired SAML provider; with the guard removed they get a session | `scim.test.ts`: `a pushed person outside the paired provider's domains cannot sign in there`, and its removal | Ran it |
| With its record still in place, a second push for a directory-banned address is refused by the plugin on its own (`This connection already provisions the resolved Better Auth User`), so our `DIRECTORY_BAN` refusal is what answers only after the record is deleted. With our check removed, that push answers 201 | `scim.test.ts`: `an address the directory deactivated is not taken by another directory id`, and its removal. Task 5 replaced that test with `deprovision.test.ts`'s `a reused address with another directory id is refused until it is released` | Ran it |
| With the "Managed by the directory" marker removed from the Members list, `directory.spec.ts`'s `a pushed person is marked as managed by the directory` fails (received `gina@saml.example.com, Member`), against the local Keycloak on PGlite | a local break, not committed | Ran it locally, not in CI |
| With SCIM paired with `kc-saml`, the five SAML browser tests pass once `dora` and `erin` are pushed in a `beforeAll`; `hugo`, never pushed, ends at `/sign-in` with the `DIRECTORY_NOT_PROVISIONED` sentence; a pushed `gina` shows "Managed by the directory" on Members | `apps/web/e2e/saml.spec.ts` and `directory.spec.ts`, against Keycloak 26.8.2 (CI's pinned image) with the realm recreated from the committed file, on PGlite and PostgreSQL. CI run 47014324577 (PR 31, commit b194609) passed them on both engines | Ran it locally |

### Identity plan, Task 5 (2026-12-02)

On PGlite and PostgreSQL (`aios-test-pg`), through this repository's `createAuth` and `createApp`, with `@better-auth/scim` 1.7.29.

| Finding | How it was checked | Status |
|---|---|---|
| Spike 1 passed. A deactivation's ban, grant deletes, team, invitation, account and member writes, made with the plugin's `database` inside `identity.reconcileUser`, commit with the plugin's own session delete. With `keyBus.dropUser` made to throw at the end of the callback, the PATCH answers 500 and nothing is written on either engine: not banned, still in the team, cookie, refresh token and password still work, `scimUser.active` still true | `deprovision.test.ts`: `one request ends everything`, `a deactivation that fails changes nothing` | Ran it |
| Spike 2 passed. `releaseAddress` sends `DELETE /Users/<id>` through `scimHandler` with the first token: it answers 204, the plugin deletes its `scimUser` row, the person stays banned, and the directory can push the same `userName` again | `deprovision.test.ts`: `releasing an address deletes the directory's record of it` | Ran it |
| A refresh token is refused with `invalid_grant` after a deactivation even with `deleteGrants` removed, because the token endpoint checks the person's standing first. The removal is caught by the audit row's `connections` and by the parity test's live refresh tokens | Step 3 of the task | Ran it |
| After a deactivation and a reactivation, the old session cookie answered 200 at `/api/me` for up to the cookie cache's 60 seconds, and approved an app's connection and the desktop app: the member row existed again, so nothing read the session from the database. Review fix: `memberGate` reads the session fresh when the member row is newer than the session, and the consent and desktop approval hook checks the session row on every approval. With either check removed the test fails (`expected 200 to be 401`) | `deprovision.test.ts`: `reactivation brings the person back with the default role, no teams and no credentials` | Ran it |
| Better Auth 1.7.29 stores a reset link as a `verification` row with `identifier` `reset-password:<token>` and `value` the user id (`dist/api/routes/password.mjs:75-79`), and a reset creates a password for a person with none. `endAccess` deletes those rows; with the delete removed, a link mailed before a deactivation sets a password after a reactivation | `deprovision.test.ts`: `a reset link mailed before a deactivation does not work after a reactivation`, and its removal | Ran it |
| A retry of the plugin's identity transaction cannot run `reconcileUser` twice in a request that then succeeds. PATCH, PUT and DELETE retry only on a revision conflict, and every conflict is thrown before `identity.reconcileUser` (`@better-auth/scim` 1.7.29, `dist/index.mjs:4158-4181` the loop, `:7301` and `:7417` the revision, `:4366` the profile clear inside the plugin's reconcile, before our callback at `:4381`). A link create also retries once on any error when a concurrent request made the subject (`:4170-4178`); after our callback only `fenceActiveSCIMConnection` can throw (`:7091`), and it throws again on the retry, so the request fails and writes no event | read | Read, not run |
| An editor's `POST /api/admin/users/<id>/release-address` answers 404, as `requireAdmin` answers anyone but an owner or administrator | `deprovision.test.ts`: `a reused address with another directory id is refused until it is released` | Ran it |
| With the organization row lock removed, two owners deactivated at once both answer 200 on PostgreSQL (3 runs of 3). With it, one answers 200 and one 400 (5 runs of 5). The test is a timing witness: without the lock it fails only when the two transactions overlap, so a run where they happen to go one after the other passes without it | `deprovision.test.ts`: `two owners deactivated at once leave one owner` | Ran it |
| A person pushed with no `displayName` is named after their `userName`, which is usually their address, and a release leaves the name as it is | `directory.spec.ts`: `an administrator releases a deactivated person's address`, first written to look for the address in the whole row (failed) | Ran it locally, not in CI |
| With "Release the address" hidden, `directory.spec.ts`'s `an administrator releases a deactivated person's address` fails waiting for the button, against the local Keycloak on PGlite | a local break, not committed | Ran it locally, not in CI |
| The whole browser suite passes against Keycloak 26.8.2 (CI's pinned image), on PGlite and with `E2E_ENGINE=postgres`: 114 tests each. CI run id: 47014324577 (PR 31, commit b194609, 114 passed on each engine) | `pnpm --filter @aios/web e2e` with `E2E_OIDC_ISSUER=http://127.0.0.1:8180/realms/aios` | Ran it locally |

### Identity plan, Task 6 (2026-12-02)

On PGlite and PostgreSQL (`aios-test-pg`), through this repository's `createAuth` and `createApp`, with `@better-auth/passkey` 1.7.29 and a software authenticator ported from `p4-passkey.mjs`.

| Finding | How it was checked | Status |
|---|---|---|
| The spike passed, the first of the brief's two outcomes. `oauth_query` in the body of `/passkey/verify-authentication` is kept: the plugin's body schema strips it after the OAuth provider's before-hook has stored the authorize request, and the answer carries a `url` to `/consent?`. Consenting with the new session gives a code that exchanges for a token. The web UI sends `oauth_query` with the passkey sign-in, as it does with `/sign-in/email`, and needs no `/oauth2/continue` call | `passkeys.test.ts`: `a passkey sign-in continues an app's authorize request` | Ran it |
| With the plugin in `createAuth`'s plugin list, `tsc` cannot declare `createAuth`'s type: three endpoint types name `@simplewebauthn/server`, which `apps/server` does not depend on (TS2883). The plugin is registered with its `endpoints` typed as empty; the endpoints still run, and nothing here calls them through `auth.api` | `pnpm turbo run typecheck` before and after | Ran it |
| A SCIM push names a person with no `displayName` after their primary email, and the plugin lowercases every email and a `userName` it falls back to, so a mixed-case `userName` alone never gives a name that differs from the address only in case. A `name.formatted` does | `deprovision.test.ts`: `a release renames an account named by its address, in any case`, first written with a mixed-case `userName` (its name came back lowercased); read in `@better-auth/scim` 1.7.29, `dist/index.mjs:5840-5870` | Ran it |
| Each Step 3 removal fails its test: `userVerification: "required"`, `origin`, `freshAge`, the three `removePasskeys` calls, the `disabledPaths` line, the `passkey` delete in `endAccess`, the `targetOf` call and the self check in `adminRemovePasskeys`, the `passkeysRemoved` write | Step 3 of the task | Ran it |

### Identity plan, Task 7 (2026-12-02)

In Chromium through Playwright 1.65.1, against the built server with `AUTH_PASSKEYS=true`, with `@simplewebauthn/browser` 13.3.0.

| Finding | How it was checked | Status |
|---|---|---|
| Chromium's virtual authenticator takes the option names as written from memory: `WebAuthn.enable`, then `WebAuthn.addVirtualAuthenticator` with `protocol: "ctap2"`, `transport: "internal"`, `hasResidentKey: true`, `hasUserVerification: true`, `isUserVerified: true`, `automaticPresenceSimulation: true`. It registers under `userVerification` and `residentKey` `required`, and signs in with no `allowCredentials`, so the credential is discoverable | `apps/web/e2e/passkey.spec.ts`, five tests, first run. Run locally on 2026-12-02; CI run id: 47030284250 | Ran it |
| With `PublicKeyCredential` removed from the page, as a stand-in for the desktop window, `/passkeys` shows "Not found" and the removal notice has no link. Removing the page's guard fails `a window that cannot use passkeys offers no passkey page, link or button` at the "Not found" heading; removing the notice's guard fails it at the link count | `apps/web/e2e/passkey.spec.ts`, and two local breaks, not committed | Ran it locally, not in CI |
| With `signInWithPasskey` made to skip `/passkey/verify-authentication`, `a person adds a passkey, signs out and signs in with it` fails: the page ends on `/sign-in`, not `/` | a local break, not committed | Ran it locally, not in CI |
| The whole browser suite passes against Keycloak 26.8.2, on PGlite and with `E2E_ENGINE=postgres`: 119 tests each | `pnpm --filter @aios/web e2e` with `E2E_OIDC_ISSUER=http://127.0.0.1:8180/realms/aios`. Run locally on 2026-12-02. CI run 47030284250, on commit `680251e`, passed the suite as it stood after Task 9: 125 tests on each engine | Ran it locally |

### Identity plan, Task 8 (2026-12-02)

The spike ran twice: on a bare Better Auth 1.7.29 on PGlite (the organization plugin and `@better-auth/sso` with the three extra columns, a guard and a limit of 20), and through this repository's `createAuth` on PGlite and PostgreSQL (`aios-test-pg`). Both gave the same answers. The script was a scratch test, not committed.

| Finding | How it was checked | Status |
|---|---|---|
| `label`, `joinRule` and `defaultRole`, declared in `schema.ssoProvider.additionalFields`, go in through `registerSSOProvider`'s body and come back on the row. With a top-level `issuer` and none in `samlConfig`, the row's `issuer` and its `samlConfig.issuer` are both the one sent. So no `adapter.update` follows the register | the spike; `providers.test.ts`: `an owner adds a SAML provider and people sign in through it` | Ran it |
| An `AsyncLocalStorage` store set around `updateSSOProvider` and `deleteSSOProvider` reaches `guardProviderMutation`. A throw there answers 409 `SSO_PROVIDER_MUTATION_REJECTED` and leaves the row as it was (an update's new label is not written; a delete keeps the row). So the guard is added | the spike; `providers.test.ts`: `an administrator cannot register through the plugin even server-side` covers the limit, `the plugin refuses a change or removal made outside the owner's routes` the guard | Ran it |
| With one `account` row linked, an update that replaces only the certificate answers 200 and stores the new one. A changed entity ID answers 409 "Cannot change SSO provider identity fields while linked accounts exist". So does a changed sign-in URL: the plugin counts the identity provider's sign-in service as part of its identity. A changed attribute mapping answers 200 | the spike; `providers.test.ts`: `the certificate can be replaced while people are linked`, `the entity ID cannot change while people are linked` | Ran it |

### Identity plan, Task 9 (2026-12-02)

In Chromium through Playwright, against Keycloak 26.8.2 (CI's pinned image) run locally, with the realm's second SAML client `kc-ui` and its user `finn`.

| Finding | How it was checked | Status |
|---|---|---|
| An owner adds Keycloak as a SAML provider on the Identity page, a new person on its domain signs in through it and joins as a member, the sign-in URL cannot change while he is linked, a change of the label alone keeps his sign-in working, and the owner removes the provider | `apps/web/e2e/identity.spec.ts`, five tests. Run locally on 2026-12-02, and again on 2026-12-02 after the Remove sentence changed (5 passed, PGlite); CI run id: 47030284250 | Ran it |
| With the page made to leave `trusted` out of the request, `an owner adds Keycloak as a SAML provider and a person signs in through it` fails at the save, with the refusal for `trusted` | a local break, not committed | Ran it locally, not in CI |
| The view of a stored provider did not hold its certificate text or attribute names, so the Change form started those fields empty. Review fix: the owner's routes return them, and the form starts from them | `providers.test.ts`: `an owner adds a SAML provider and people sign in through it`; `identity.spec.ts`: the second test | Ran it |
| A sign-in through a provider and that provider's removal wait for each other, because the plugin's sign-in is one transaction that opens by locking the provider row | read in `@better-auth/sso` 1.7.29, `dist/index.mjs:2036-2049`, `:2091-2104`, `:3003`. On PGlite, a one-off `node -e` script in `packages/core` held the row lock in a transaction and saw a second `UPDATE` of the row wait for it. The script is not in the repository | Read. Measured on PGlite. Not run on PostgreSQL |
| The whole browser suite passes against Keycloak 26.8.2, on PGlite and with `E2E_ENGINE=postgres`: 125 tests each. On PGlite one run of two had 124 passed and 1 failed (`connector.spec.ts`: `a note the connector writes shows the app in its revisions`), and the error was not kept | `pnpm --filter @aios/web e2e` with `E2E_OIDC_ISSUER=http://127.0.0.1:8180/realms/aios`, from the build's Task 9 report. CI run 47030284250 passed 125 on each engine (read in its log) | Ran it locally |

### Identity plan: results (2026-12-02)

The plan was built as one pull request, number 31, on branch `phase-4-identity`. The sections "Identity plan, Task 1" to "Task 9" above hold each finding. This section gathers the spikes and the runs.

The spikes, each with its outcome:

| Task | Spike | Outcome | Status |
|---|---|---|---|
| 1 | Does an app's authorize request continue through a SAML sign-in? | No. The sign-in page continues it | Ran it, both engines |
| 1 | Can an after-hook replace the location of a refused SAML answer? | Yes | Ran it, both engines |
| 1 | Does the plugin refuse SHA-1? | No, for an answer sent by POST. A hook of ours refuses it | Ran it, both engines |
| 1 | Is an answer started in another browser accepted? | Yes: the ACS checks no cookie. Fixed in the final review's fix wave: a cookie of ours binds the answer to the starting browser | Read in the plugin (`dist/index.mjs:2664`). Now refused, `saml.test.ts`, both engines; see "Identity plan: the final review's fix wave" |
| 2 | Keycloak as a SAML provider: its client attributes, NameID and signature | The realm imported as written. Persistent NameID, the assertion signed with RSA-SHA256 | Ran it locally. CI runs 47003546534, 47014324577 and 47030284250 passed `saml.spec.ts` |
| 3 | Does a SCIM request with a bearer token pass the session gate through `app.ts`? | Yes | Ran it, both engines |
| 4 | Does clearing the plugin's profile claim keep it from writing an email or a name? | Yes, and nothing after it breaks | Ran it, both engines |
| 5 | Do the deactivation's writes commit and roll back with the plugin's transaction? | Yes | Ran it, both engines |
| 5 | Does the server's own DELETE through `scimHandler` release an address? | Yes | Ran it, both engines |
| 5 | Does the organization-row lock make a second deactivation wait? | Yes on PostgreSQL: 5 runs of 5 with the lock, and 3 of 3 failed without it | Ran it, PostgreSQL only. The test is a timing witness |
| 6 | Does an app's authorize request continue through a passkey sign-in? | Yes | Ran it, both engines |
| 7 | Chromium's virtual authenticator options, written from memory | They work as written | Ran it locally. CI run 47030284250 |
| 8 | Stored providers: the extra columns, the mutation guard, a certificate change while linked | All three as the plan hoped. The sign-in URL is locked while linked, as the entity ID is | Ran it, both engines |

The runs on pull request 31. Each was read with `gh pr checks 31` or `gh run view <id>`.

| Commit | Tasks | `CI` (`check`, `browser`) | `Desktop` | `kubernetes` |
|---|---|---|---|---|
| `3a7b0f0` | 1 to 3 | 47003546534, passed | 47003546497, passed | 47003546572, passed |
| `b194609` | 4 and 5 | 47014324577, passed | 47014324746, passed | 47014324573, passed |
| `680251e` | 6 to 9 | 47030284250, passed | 47030284216, passed | 47030284255, passed (`cloudnative-pg` skipped) |

The record holds no failing CI run for a break. Keycloak ran locally by the owner's word, so each break of a browser test was run locally and put back without a commit: another certificate for Keycloak (Task 2), the "Managed by the directory" marker (Task 4), "Release the address" (Task 5), the passkey sign-in call and the two passkey guards (Task 7), and a request without `trusted` (Task 9).

Seen and not explained:

- Three browser tests each failed once in a local run and passed on the next. `notes.spec.ts`: `an editor creates, edits and finds an org note`, on PostgreSQL, at Task 4. `personal.spec.ts`: `a note opened from the list after a restart asks for the passphrase, then shows the note`, on PGlite, at Task 7. `connector.spec.ts`: `a note the connector writes shows the app in its revisions`, on PGlite, at Task 9. From the build's reports. The cause is not found. None failed in the three CI runs.
- `vite build` printed 520.47 kB for the web bundle and its warning for a chunk over 500 kB (run locally on 2026-12-02). Task 7's report had 510 kB.

Not run: see `deploy/IDENTITY.md`, "What was run, and what was not", and the spec's "Open and unverified".

### Identity plan: the final review's fix wave (2026-12-02)

Two final reviews read the whole branch. This wave fixed their confirmed findings; the plan's "Revision after building", "Fixed after the final review", says where each lives. Each fix was removed once and its test seen to fail, then put back.

| Finding | How it was checked | Status |
|---|---|---|
| S1: a reset by mail made a password for a person with none. Now no token is made and no mail sent, and the answer matches an unknown address's | `deprovision.test.ts`: `a person with no password gets no reset link, pushed or returned`. Without the check it failed (`expected 1 to be +0`, a token row). Median answer times over 25 requests, unknown, no password, with password: 2.30, 2.65, 2.75 ms on PGlite and 9.90, 9.80, 13.68 ms on PostgreSQL, from a throwaway test not committed | Ran it, both engines |
| S2: the setup owner could not return after a deactivation, and the general link read the member role only | `deprovision.test.ts`: `the setup owner, deactivated and reactivated, signs in through the paired provider as a member` (without the fix: `/sign-in?error=ACCOUNT_EXISTS`); `saml.test.ts`: `a holder of the global admin role with no account is not linked by address` (without it: a session made) | Ran it, both engines |
| S3: an answer was not bound to the browser that asked | `saml.test.ts`: four tests; without the check the cross-browser one made a session. The whole browser suite against Keycloak 26.8.2, 125 passed on PGlite and 125 on PostgreSQL, so Chromium sends the `Secure`, `SameSite=None` cookie on Keycloak's cross-site post to `http://localhost` | Ran it, both engines. Browser suite run locally; CI run id: 47036844208 |
| S4: a push of a released account's old directory id revived it | `deprovision.test.ts`: `after a release, a push of the old directory id makes a new person`. Without the delete the push linked the old account and no person held the address | Ran it, both engines |
| S5: removing a provider could strand an owner or administrator | `providers.test.ts`: `a provider that is an owner's only way in is not removed` (without the check: `200`, not `409`); `identity.test.ts` for the page's sentence | Ran it, both engines |
| A bare base64 certificate is refused at start | `new X509Certificate(<bare base64>)` in Node 24.23.0: `ERR_OSSL_PEM_NO_START_LINE` | Ran it once |
| SAML providers on Compose reach both `migrate` and `app` by the three secret-file steps | A copy of `deploy/compose.yaml` with `AUTH_SAML_PROVIDERS_FILE` added to both, rendered with `docker compose config`. The stack was not started | Ran it, render only |

### Recovery plan, Task 1 (2026-12-03)

The plan is `../plans/completed/2026-12-03-phase-4-recovery.md`. Chromium through Playwright 1.65.1 against the built web app; the desktop window is Electron 45.5.0, unpackaged, on macOS; Node 24.23.0 for the library.

| Finding | How it was checked | Status |
|---|---|---|
| `shamir-secret-sharing` 0.0.4: `split(secret: Uint8Array, shares: number, threshold: number): Promise<Uint8Array[]>` and `combine(shares: Uint8Array[]): Promise<Uint8Array>`. A 32-byte secret gives shares of 33 bytes (the 32 bytes, then the x coordinate). `combine` of one share rejects with `RangeError: shares must have at least 2 and at most 255 elements`; the same share twice rejects too | `index.d.ts` of the installed package; a `node -e` run in `apps/web` | Ran it |
| The 0.0.4 tarball was built from commit `ab8673658aeece52b6961d4aade2b0a62f7e1299` (npm `gitHead`), published 2025-01-10. Cure53's report (PVY-01, February 2023) covered `3383ad927211615f3d70b5ceb5489f8a149be191`. Zellic's (review 2023-06-27 to 29, final report 2023-08-15) covered `cd8422d`. `ab86736` is 23 commits after Cure53's and 11 after Zellic's, and `src/index.ts` changed in both ranges: after Zellic, bounds checks on the field arithmetic, a refusal to evaluate at zero, and commit `33334519` (2025-01-10). With it, 0.0.4 does not force a non-zero top coefficient, which reverts the change made for Cure53's PVY-01-002. The reason upstream gave was not checked. Either way, no audit covers the published code | both PDFs fetched from the README's links and read with `pdftotext`; `npm view shamir-secret-sharing@0.0.4 gitHead`; `gh api repos/privy-io/shamir-secret-sharing/compare/<audited>...ab86736` | Ran it. The reports were read, not re-checked against the code. So neither audit covers the code that ships in 0.0.4 |
| Chromium: an X25519 key imported from 32 bytes (PKCS#8, public half read from the JWK of an extractable copy) opens 33 bytes sealed to it, sealed length 93. A non-extractable X25519 private key stored in IndexedDB opens, after a reload, what was sealed to it, and reads back with `extractable` false | `apps/web/e2e/escrow-crypto.spec.ts`, 2 passed | Ran it locally |
| IndexedDB does not survive a quit in the desktop window. At `app://aios` the two steps above pass, but after the app quits and `launch` starts it again on the same folder the stored key is gone (the read returned `undefined`). Cause: the product window's session is `session.fromPartition("aios")` (`apps/desktop/src/main.ts:291`), with no `persist:` prefix; `isPersistent()` is false and `storagePath` null, so its IndexedDB lasts only while the app runs. The brief's second outcome, applied as the controller ruled: `newRequestKey` also returns a request code from `newCode()`, the key is derived by `custodianKey`'s method with salt the request id and info `aios request v1`, and `requestKey(requestId, code?)` reads IndexedDB first and derives from the code when the store holds none. The desktop session was not changed | `apps/desktop/e2e/escrow-crypto.spec.ts`: the restart test first failed as written, then 3 passed with its third step asserting the store empty after the restart and the key derived again from the code opening what was sealed before it; a one-off probe spec that printed the window's session, not kept; `request-key.test.ts` for the code path in Node | Ran it locally |
| `sealShare` binds its context twice, as the HKDF `info` and as AES-GCM associated data, and keeps both. Each binds it alone, so removing either one leaves `a sealed share does not open under another context` passing: the associated data from sealing alone, or from sealing and opening. Removing both fails it (`promise resolved ... instead of rejecting`) | local breaks of `escrow.ts`, each put back | Ran it |

### Recovery plan, Task 2 (2026-12-03)

The spike: the five tables and `app.escrow_release` alone in `0009_escrow.ts`, run as `aios_app` through `withUser` on PGlite 0.6.1 and on PostgreSQL (`aios-test-pg`), with the stub auth tables seeded as their owner.

| Finding | How it was checked | Status |
|---|---|---|
| As written, `app.escrow_release` fails on both engines with `42501 permission denied for table user`, not `AIO04`. The function runs as `aios_owner`, which holds no grant on `auth."user"` (only `auth.member`, `auth.team` and `auth."teamMember"`, from `asAuth` in `migrate.ts`). Bypassing row-level security does not bypass table privileges, so the plan's line "a definer function reads any table" does not hold for `auth."user"`. The brief does not name this outcome | `packages/core/src/keys/escrow-spike.test.ts` (deleted before the commit), both engines | Ran it |
| With `grant select (id, role, banned, "createdAt") on auth."user" to aios_owner` added to `asAuth`, as `aios_app`: (1) `select * from app.escrow_shares` is refused, `42501 permission denied for table escrow_shares`; (2) a release under an unknown request id raises `AIO04`; (3) a release returns the stored share byte for byte with `first` true, and the same transaction reads back the `escrow_releases` row for the custodian. PGlite refused no statement | the same spike, 2 passed (pglite, postgres); the spike file was then deleted, and `escrow.test.ts` covers the three results | Ran it. The controller ruled for the column grant, kept in `asAuth` and pinned by `the owner role reads a user's role and not their email` |

### Recovery plan, Task 6 (2026-12-03)

The first run of the escrow pages and the shipped crypto modules in a browser. Chromium through Playwright 1.65.1 against the built web app and a fourth server started with `RECOVERY_MODE=escrow`, threshold 2 and alice, bob and carol named (`apps/web/e2e/escrow.spec.ts`, the `escrow` project), on PGlite and on PostgreSQL (`aios-test-pg`).

| Finding | How it was checked | Status |
|---|---|---|
| A key rebuilt in a real browser from two custodians' answers opens a personal space. Ann's page made the request key and stored it in IndexedDB; alice and bob, each in their own browser context, opened their stored shares with keys derived from their codes and sealed them to it; ann's page opened both, combined them, saved a new passphrase with the result, unlocked, rotated, and read the note written before | `two custodians bring a person back` and `a recovery after a rotation still opens the notes` | Ran it, both engines |
| The test fails when the custodian's side seals under the wrong context: with `releaseContext(request.userId, …)` in `answerRequest`, ann's page shows "The custodians' answers did not open your notes. Ask again." and never asks for a passphrase | a local break of `apps/web/src/escrow.ts`, put back | Ran it |
| The two shares the custodians released, opened in Node with their fixed codes and combined, give a key the server refuses after the recovery (`401 WRONG_KEY`): the rotation retired it | `the shares the custodians used open nothing afterwards` | Ran it |
| The browser's request key path holds: removing the `put` in `newRequestKey`, or the stored-key lookup the request key and its public half share, makes ann's page say the request was started in another browser; removing the body of `forgetRequestKey` leaves 1 key in IndexedDB after the recovery (expected 0) | three local breaks of `request-key.ts`, each put back, each failing `two custodians bring a person back` | Ran it |
| `openShare` in Chromium, given a sealed share of 0, 5 or 93 zero bytes or 93 random bytes, throws `ShareOpenError` and nothing else: the custodian page shows that error's own sentence for each | `one custodian is not enough`, with the release answer routed | Ran it |
| The code the member reads out comes from the public key this browser stored beside the private one (or derives again from a typed request code), never from the server's `recipientKey`. A server that answers another key gets no code shown and the sentence "This request does not match the key this browser made…". With the page taking the server's key instead, the test fails at that sentence | `the code read to the custodians comes from this browser's key`, and a local break of `AskCustodians.tsx`, put back | Ran it, routed |
| An expired request: the server holds its PGlite database, so no test can move `expires_at`. The page's handling of the 404 the server answers for one was checked with a routed answer | `an expired request leaves the page offering to ask again` | Ran it, routed |

### Recovery plan, Task 7 (2026-12-03)

The deployment settings and the guide `deploy/RECOVERY.md`. Helm v4.3.2 and kubeconform through `deploy/chart/check.mjs`, with `KUBECONFIG=/dev/null`. No cluster, and the compose stack was not started.

| Finding | How it was checked | Status |
|---|---|---|
| The chart passes `RECOVERY_MODE`, `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS` to the `migrate` and `app` containers, a value with a space in it whole. The names needed only the schema: the chart's shared helper already passes every accepted `env` name to both | `deploy/chart/check.mjs`: `the recovery settings reach both containers`; the run printed `chart ok` | Ran it locally; CI run id: pending |
| The check fails when one container lacks one of the three. With `RECOVERY_THRESHOLD` renamed in the `migrate` container alone, it printed `FAILED: the recovery settings reach both containers`, `migrate`, `undefined !== '2'` | a local break of `deploy/chart/templates/deployment.yaml`, put back | Ran it |
| `compose.yaml` passes the three from `deploy/.env` to `migrate` and `app`, as it passes `AUTH_PASSKEYS` | read in `deploy/compose.yaml` | Read, not started |
| Every test name the guide cites exists in a test file | a one-off script that searched the test files for each quoted name, not kept: 105 names, none missing | Ran it |
| Taking a custodian out of the settings deletes their key row with their shares, so putting the entry back needs a new key from that person. Since the final fixes this holds for a row with a key in use only: a row with only a pending key is kept | read in `0009_escrow.ts`, `escrow_sweep`; the pending row checked in the final fixes below | Read, not run |
| The audit log names the person in each `escrow.*` row about them, and owners and administrators read it. Only the escrow rows and the Members page are counts only | read in `apps/server/src/http/routes/personal.ts`, `audited`, and `routes/escrow.ts` | Read, not run |

### Recovery plan, final fixes (2026-12-03)

The fix wave after the two final reviews of the whole branch. Each fix was removed once, its test run on PGlite and seen to fail, and the fix put back. The tests themselves ran on both engines; the browser runs against the built web app and the escrow server.

| Finding | How it was checked | Status |
|---|---|---|
| A rotation sets `app.user_keys.dek_changed_at` and a passphrase change does not. With the assignment removed from `rotateUserKey`, the test failed with `expected null to be an instance of Date` | `core user-keys.test.ts`: `a rotation marks the data key changed, and a passphrase change does not` | Ran it: the test on both engines, the removal on PGlite |
| `me.rotationDue` is true after an unlock that completed a request, stays true after a passphrase change, and is false after a rotation and after a cancelled request. With it set to `false`, the test failed with `expected false to be true` | `server escrow.test.ts`: `a completed recovery makes a rotation due until the key is replaced, and a cancelled one does not` | Ran it: the test on both engines, the removal on PGlite |
| A tab closed after the new passphrase and before the rotation (the rotation request aborted) leaves the rotation due. A fresh page's unlock shows "Replace your key", does not unlock first, and after "Continue" shows new codes and opens the notes. The old key the two custodians' shares rebuild then answers `401`. The same test refuses the first replacement: the page opens the space with the old key, says it will ask again, and the next unlock does. With the page's `rotationDue` branch removed, the test failed waiting for the "Replace your key" heading; with the screen's `due` sentences turned off, it failed waiting for the first of them | `escrow.spec.ts`: `a recovery whose tab closed before the rotation demands it at the next unlock` | Ran it: the test on both engines, the removal on PGlite |
| A start under `escrow` whose `RECOVERY_CUSTODIANS` names a user id that is no user's is refused before the sweep, and the real custodian's key row and shares are unchanged. With the guard removed, the start went through and the test failed at the message | `server escrow.test.ts`: `a start with a custodian's user id mistyped is refused, and deletes nothing` | Ran it: the test on both engines, the removal on PGlite |
| Under `codes` the same entry is logged by its place and the start goes on. With the guard applied under `codes` too, the test failed with the `ConfigError`; with the log line removed, it failed at the log | `server escrow.test.ts`: `a start under codes with an unknown user id runs, and logs the entry by its place` | Ran it: the test on both engines, the removals on PGlite |
| The sweep keeps a row with only a pending key that the settings do not name, and a later sweep that names it puts it into use. With the rule removed, `removed` held the row's id | `core escrow.test.ts`: `a sweep keeps a row that holds only a pending key, and names it nowhere as removed` | Ran it: the test on both engines, the removal on PGlite |
| A refusal with a wrong key answers `401 WRONG_KEY`, as an unlock does, and records nothing. With `confirmKey` removed from the route, it answered `204` | `server escrow.test.ts`: `refusing needs the right key, and a wrong one records nothing` | Ran it: the test on both engines, the removal on PGlite |
| After a recovery the first rotation sends the list hash of the view the page showed, before any fresh view is read. On a routed `409 ESCROW_LIST_CHANGED` the page names the custodians with "Continue" and rotates again. With the page reading a fresh view first, the test failed at the order of requests (`view` before `rotate`) | `escrow.spec.ts`: `after a recovery the new shares go to the custodians the person was shown` | Ran it: the test on both engines, the removal on PGlite. Routed |
| `escrow.requested`, `escrow.released`, `escrow.completed` and `escrow.cancelled` carry `data: { requestId }`. With each of the three writes removed in turn, its tests failed on the row's `data` | the four `server escrow.test.ts` tests that read those rows | Ran it: the test on both engines, the removal on PGlite |
| The audit page shows a recovery row's request id. With the field removed, the line did not end in `request <id>` | `apps/web/src/pages/audit-line.test.ts`: `shows the request a recovery's row is about` | Ran it |
| The set-up page's not-yet-active paragraph shows under `escrow` with too few custodians. No browser state reaches it, since the escrow server names three custodians. With `inactiveNotice` returning null, the test failed | `web escrow.test.ts`: `set-up under escrow with too few custodians in place reads the not-yet-active paragraph` | Ran it |
| The guide's example `RECOVERY_CUSTODIANS`, with made-up fingerprints of 26 `A`, `B` and `C`, parses into three entries | `loadConfig` from `packages/core/dist` in a one-off `node` run | Ran it |

### Vault plan, Task 3 (2026-12-03)

The spike of Task 3: Argon2id in the main process of a started app. The unpackaged desktop app (Electron 45.5.0, Node 24.22.3) started through `launch` in `apps/desktop/e2e/app.ts` by a one-off Playwright spec, not kept, on an Apple M3 Pro.

| Finding | How it was checked | Status |
|---|---|---|
| `hash-wasm` 4.13.0's `argon2id`, loaded from `apps/desktop`'s dependencies in the main process (`process.type` is `browser`), derives 32 bytes at `VAULT_KDF`: 65,536 KiB, 3 passes, 1 lane. Three derivations took 281, 122 and 120 ms; the first includes compiling the WebAssembly | `app.evaluate` in the started app, timed with `performance.now()` | Ran it |

### Vault plan, Task 4 (2026-12-03)

The spike of Task 4: `openStore` over 5,000 vault notes of 10,000 characters. Not run in a started app's main process: the app has no vault session to call until Task 5. What ran instead is a one-off Vitest file in `apps/server/src`, not kept, on an Apple M3 Pro. It built the server's test kit on the Postgres test database, seeded the notes through `createVault` and `insertVaultNote` (each sealed with `sealNote` at revision 1), and called the desktop's `openStore(remoteOf(request))`, where `request` sent each call through the real vault routes in the same process (`kit.request`) and refused an answer past its `maxBytes`, as the app's sender does. The heap is that process's, after a forced collection before and after: it holds the server and the test kit too, and the database runs outside it. Run twice: under plain Node, and under Electron's own Node (`ELECTRON_RUN_AS_NODE=1`, the Electron 45.5.0 binary running Vitest).

| Finding | How it was checked | Status |
|---|---|---|
| Under Electron 45.5.0's Node 24.22.3, `openStore` took 802 ms and the heap in use went from 41.6 to 90.8 MiB. The 49 MiB it gained is the opened bodies: 5,000 one-byte strings of 10,000 characters are 47.7 MiB. The resident size went from 183 to 355 MiB, and a heap snapshot taken after was 79.5 MiB. Search for a word in every title took 3 ms, and the export (48.3 MiB, stored) 168 ms. Far under the stop: 1 GiB, or 30 seconds | `process.memoryUsage()`, `performance.now()` and `v8.writeHeapSnapshot` in the one-off file | Ran it, not in the app |
| Under plain Node 24.23.0 the same run took 907 ms, the heap went from 53 to 103 MiB, the resident size from 193 to 472 MiB, and the snapshot was 50.3 MiB | the same | Ran it, not in the app |
| In the started app's main process | would be the Task 3 harness: `launch` from `apps/desktop/e2e/app.ts` and `app.evaluate` against a seeded local server | Not run |

### Vault plan, Task 5 (2026-12-03)

The spikes of Task 5, kept as the first two tests of `apps/desktop/e2e/vault.spec.ts` ("spike: ..."). The unpackaged desktop app (Electron 45.5.0) in connect mode, signed in to the built server behind a front in the test that forwards to it and answers `/spike` with a page of the test's own, with no policy of its own. Run on an Apple M3 Pro, macOS, with the application firewall on.

From that page, loaded at `app://aios/spike`, with the vault window open and `localStorage` written in it:

| Finding | How it was checked | Status |
|---|---|---|
| `window.open("app://vault/")` returns null and no second vault window opens | the page's return value; `BrowserWindow.getAllWindows()` holds one `app://vault/` window | Ran it |
| `location.href = "app://vault/"` leaves the page at `app://aios/spike` | `page.url()` a second later | Ran it |
| An `iframe` of `app://vault/` holds an empty document with no `aiosVault`: the notes window's session answers `app://vault` through its own handler, which refuses the host | `contentDocument` is null; Playwright's frame reads empty text and `typeof aiosVault` "undefined" | Ran it |
| `fetch("app://vault/")` rejects | the page's catch | Ran it |
| `window.aiosVault` is absent | `typeof` is "undefined" | Ran it |
| `localStorage` written in the vault window is not readable from `app://aios` | `getItem` returns null | Ran it |

From the vault window, against an HTTP listener and a UDP socket on `0.0.0.0`, aimed at both 127.0.0.1 and the computer's network address (192.168.1.69). A control connection from the test reached each listener at each address first, so the firewall did not hide anything. Tried: `fetch("https://example.com")`, `fetch`, a `WebSocket`, `navigator.sendBeacon`, a `link` with `rel="dns-prefetch"` and one with `rel="preconnect"`, an `a download` link clicked, and `new RTCPeerConnection` with a STUN server at the UDP socket and a data channel, left 5 seconds to gather candidates. The link hints name addresses, so no DNS query was possible and none is claimed.

| Finding | How it was checked | Status |
|---|---|---|
| With the proxy and the WebRTC policy in place: nothing reached either listener at either address, and the offers held no candidate | the listeners' records; the offer's `a=candidate` lines | Ran it |
| With `setProxy` and `setWebRTCIPHandlingPolicy` taken out (the request filter, the policy header and `will-download` kept): the STUN binding requests got out, five to each address (`udp from 127.0.0.1` and `udp from 192.168.1.69`), and each offer held two host candidates (mDNS names). Nothing else reached the TCP listener: fetch, WebSocket, beacon, both link hints and the download stayed in | the same, on a build with the two lines commented out, then put back | Ran it |
| Which of the two lines alone stops the STUN requests | would be two more runs, one line out each | Not run |
| `powerMonitor.emit("lock-screen")`, then `suspend`, then `user-did-resign-active` in the started app's main process each lock the vault and keep the window; the page asks for the passphrase and gives back the unsaved form | "a screen lock locks the vault and keeps the window, and the passphrase brings back the unsaved text" in `vault.spec.ts` | Ran it |
| Which events Electron sends when the Mac's screen is locked by hand | lock the screen once with the app's vault window open, and read which of the three listeners ran | Not run, the owner's to do |

The second spike: two `launch` calls on two data folders run side by side. The second app showed its first-run window while the first stayed signed in and answered; each reported its own `userData`. So the tests that need two devices run both at once.

| Finding | How it was checked | Status |
|---|---|---|
| Two unpackaged apps on two `--user-data-dir` folders run at once | "spike: two launches on two data folders run side by side" | Ran it |
| A packaged build started with `--remote-debugging-port=0` or `--remote-debugging-pipe` exits with code 1 and logs one line, before any window | "a packaged build started with a remote-debugging switch quits", against `pnpm --filter @aios/desktop package:dir`'s unsigned `release/mac-arm64/AIOS.app` | Ran it |

### Vault plan, Task 7 (2026-12-03)

The done-when test, `the server never receives a vault key` in `apps/desktop/e2e/vault.spec.ts`, and its seeded leak. The unpackaged desktop app (Electron 45.5.0) in connect mode against the built server behind `recordingProxy` (`apps/desktop/e2e/proxy.ts`), on an Apple M3 Pro, macOS. CI run id: pending.

| Finding | How it was checked | Status |
|---|---|---|
| None of six values (the vault key, the vault recovery key with and without hyphens, both passphrases, a random canary in a note's body) is in any recorded request's address, headers or body, the server's two logs, a dump of the database with the vault and one after its delete, either app's log, or the addresses given to `shell.openExternal`. Each value searched as raw bytes, hex in either case, and base64 and base64url at each byte alignment: 9 forms | the test, after a whole run of make, write, read, search, show the key, delete and restore, an emitted `lock-screen`, export, change the passphrase, lock, unlock, quit, recover on a second data folder, and delete the vault. It printed `79 requests (64 with Electron's user agent, 25 to /api/vault), 2 server logs, two dumps of 26525 and 24757 characters, two app logs and 2 external addresses` | Ran it |
| The search finds a value inside a longer base64 or base64url field at each of the three alignments, and nothing in 64 KiB of random bytes | `the leak search finds a value at each byte alignment, and nothing in noise` | Ran it |
| Seeded leak: `confirm` changed to pass the key to `remote.create`, which sent it beside `checkValue` as `key`, in base64url. The server's route drops the unknown field, so the vault was made and the run went on to the end. The test failed with `request 24, POST /api/vault: the vault key as base64@0` and `request 24, POST /api/vault: the vault key as base64url@0`. The two files were restored with `git checkout`, and `git diff -- apps/desktop/src` printed nothing | a local edit of `apps/desktop/src/vault/session.ts` and `remote.ts`, rebuilt, run, then put back and rebuilt | Ran it |
| The updater makes no request in an unpackaged app | read in `apps/desktop/src/update.ts`, `updatePlan`: `off` when not packaged | Read |
| A standalone backup taken with a vault holds each vault note's ciphertext, in the gzipped database folder inside it, and none of the vault key, the vault recovery key, the vault passphrase or the note's text, in the same 9 forms, the stored secrets included | `apps/desktop/e2e/backup.spec.ts`: `a backup taken with a vault holds the ciphertext and no vault key`, which opens the file with `openBackup` and the backup key | Ran it |

## Database

| Finding | Status |
|---|---|
| PGlite 0.6.0 reports PostgreSQL 19.0, creates a database in about 0.8 s and reopens in about 46 ms | Ran it |
| Three forced kills mid-write lost no committed row | Ran it |
| Row-level security with a transaction-local role and setting filters rows on PGlite and resets after commit | Ran it |
| A `tsvector` GIN index and pgvector both work on PGlite | Ran it |
| PGlite and `node:sqlite` run inside Electron 45.5 with no native rebuild | Ran it |
| Hono serving Better Auth and an MCP Streamable HTTP endpoint runs inside an Electron utility process | Ran it |
| PGlite is one connection shared between callers | Reported |
| An upstream change that added recovery for a corrupt write-ahead log in PGlite's Node file system was closed unmerged on 2026-05-25 (see "Phase 3 research") | Ran it |
| Behaviour on power loss | Not verified |

PostgreSQL 18.7, in a throwaway container, with `postgres-18-checks.sql`:

| Finding | Status |
|---|---|
| Forced row-level security binds the table owner. An owner without `BYPASSRLS` inserts nothing and sees nothing | Ran it |
| An owner with `BYPASSRLS` inserts fixtures and `pg_dump` returns every row | Ran it |
| PostgreSQL validates a SQL function's body as its creator, so the owner needs `USAGE` on schema `auth` to create the policy functions | Ran it |
| The application role sees only permitted rows, sees none with the setting empty or unset, and cannot write the membership table | Ran it |
| A member role stored as `editor,admin` is honoured by an array-overlap test | Ran it |
| A unique index with `nulls not distinct` refuses two organization notes with one path | Ran it |
| A `security definer` function owned by the `BYPASSRLS` owner purges a departed member's rows, and refuses a non-administrator and a current member | Ran it |
| Update and delete on the audit table are refused for the application role | Ran it |
| The `postgres:18` image declares its volume at `/var/lib/postgresql` | Ran it |

On PGlite, from the plan review (`plan-review-scripts/`):

| Finding | Status |
|---|---|
| A Better Auth call made inside an open application transaction hangs, because Kysely's PGlite driver locks the whole instance | Ran it |
| An administrator's `setUserPassword` ends no session and fires no session hook | Ran it |
| `removeMember` takes a member id or email, not a user id | Ran it |
| `hasPermission` needs an active organization on the session | Ran it |
| `/change-email` is off by default, and there is no `setUserEmail` | Ran it |
| `hash-wasm` Argon2id at 64 MiB and 3 iterations takes about 0.1 s in Chromium, and needs `'wasm-unsafe-eval'` in the content security policy | Ran it |

## Sandboxing the assistant

OpenShell, at `github.com/ai-openshell/openshell`, release 0.1.10.

| Finding | Source | Status |
|---|---|---|
| Intel macOS is refused by the installer | `install.sh` | Checked at source |
| The support matrix lists Linux as supported, macOS with Docker Desktop as supported, Windows with WSL 2 and Docker Desktop as experimental, and native Windows on a separate branch | `docs/about/support-matrix.mdx` | Checked at source |
| Release files exist for Apple Silicon for the gateway, the VM driver and the command-line tool, with checksums | GitHub release 0.1.10 | Checked at source |
| Kubernetes needs a network plugin that enforces NetworkPolicy and a kernel with Landlock ABI 3. No privileged pods | `docs/kubernetes/setup.mdx` | Reported |
| The model key lives in a provider and is substituted at the proxy. The sandbox sees a placeholder | `docs/how-it-works/inference.mdx` | Reported |
| The Podman driver covers rootless Podman on Linux, and its code also handles `podman machine` on macOS, though the matrix does not list that | `crates/openshell-driver-podman` | Reported |
| The lightweight VM driver needs no container runtime and uses a fixed 2 vCPU and 2 GiB | `docs/how-it-works/sandboxes/runtimes.mdx` | Reported |
| The TypeScript SDK drives an external gateway and has no file-transfer call | `ai-openshell/sdk-typescript` | Reported |
| It is Apache-2.0, a CNCF Sandbox project, with weekly releases since 2026-09-25 | cncf.io/projects/openshell | Reported |
| An open bug leaves Windows WSL 2 sandboxes never ready | issue 3880 | Reported |
| No part of the assistant design was run end to end | | Not verified |

Podman on the desktop:

| Finding | Source | Status |
|---|---|---|
| Podman 6 installs on Windows 11 per user without admin rights. Enabling WSL 2 or Hyper-V needs admin and a restart | Podman and Microsoft docs | Reported |
| Podman's default WSL machine mounts every Windows drive inside it | `podman-machine-init` docs | Reported |
| The WSL kernel is built with Landlock | `microsoft/WSL2-Linux-Kernel` config | Reported |
| Docker Desktop needs a paid subscription above 250 staff or 10 million dollars in revenue | docs.docker.com/subscription/desktop-license | Reported |

## Encrypting the personal space

| Finding | Source | Status |
|---|---|---|
| Electron's built-in passkey support ignores the PRF extension | electronjs.org/docs/latest/api/app | Reported |
| 2026 reports show the same synced passkey giving different PRF outputs on an iPhone and a Mac | developer.apple.com/forums/thread/822523 | Reported |
| Bitwarden and 1Password give SSO users device keys with an organization recovery path | bitwarden.com/help/about-trusted-devices, 1Password security design | Reported |
| Microsoft's Double Key Encryption loses search and Copilot on protected content | learn.microsoft.com/en-us/purview/double-key-encryption | Reported |
| Apple's Advanced Data Protection grants web access for one hour after approval on a trusted device | support.apple.com/en-us/102651 | Reported |
| In Node 24, a zero-filled `Buffer` no longer appears in a heap snapshot, but a hex string copy of a key does | A script | Ran it |
| No design stops someone who controls the server or the code it serves | Reasoning | |

## Packaging and prior art

| Finding | Source | Status |
|---|---|---|
| Electron's utility process runs a Node server on the runtime Electron already ships | electronjs.org/docs/latest/api/utility-process | Reported |
| "First sign-up becomes admin" caused a bootstrap race in Open WebUI | docs.openwebui.com/security/accepted-risks/first-run-bootstrap-window | Reported |
| Outline requires an external identity provider and has no local passwords | docs.getoutline.com | Reported |
| No product found scopes knowledge as organization, team and personal the way this design does | Survey of six products | Reported |

## Threat model

The findings that changed the design, from a review of the first draft:

- The web UI's code comes from the server, so whoever controls the server could capture a passphrase.
- Row-level security trusts the membership tables, so those need their own schema and role.
- A stolen session could read personal notes while a key was held, so unlock is bound to one session.
- A stolen database could be attacked by guessing passphrases, so the key is also wrapped under a server secret.
- An assistant that reads private notes and shared notes and can write or reach the network can be turned against its user by a planted instruction. Source: simonwillison.net/2025/Jun/16/the-lethal-trifecta.

## Decisions the research did not settle

These were the owner's and are recorded in the design under "Owner decisions".

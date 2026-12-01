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
| An open upstream change adds recovery for a corrupt write-ahead log in PGlite's Node file system | Reported |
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

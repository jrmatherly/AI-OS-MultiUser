# Connecting an AI client

A person's own AI client, such as Claude Code, can sign in to this server at `<PUBLIC_URL>/mcp` and read and write the notes that person may access. This page says what a connected app can do, what the server needs, and how to set up each client.

Each statement says how it is known:

- **Run here** means it was run on 2026-11-30 against a scratch copy of this stack at `https://aios.localhost:9443`, with a scripted client (Node's `fetch`) that used a client from `AUTH_OAUTH_CLIENTS`. The scripted client is not a real AI client.
- **From the tests** means the project's test suite checks it. It was not run again for this page.
- **Run in the branch review** means the review of the connector's branch ran it on 2026-11-30 on the embedded test database (PGlite). No test checks it.
- **Run with Claude Code** means it was run on 2026-11-30 with Claude Code 2.1.332 in a container beside the scratch stack, signed in as a member. The consent page and the web UI were driven by a headless browser that skips the certificate check.
- **Inferred** means read in this repository's code or in `README.md`, and not run.
- **From the research record** means `docs/superpowers/research/2026-11-28-multi-user-aios-research.md` records it as run.
- **From the vendor** means it was read on the vendor's page named beside it, and not run here.
- **Not run here** means nobody has checked it.

Two real AI clients have been run against this server, each in a container. Claude Code 2.1.332 signed in, read, was refused, wrote, and lost access when its member was removed. Each of those is marked "run with Claude Code" below. Codex 0.172.0 signed in and called no tool. No other client has been run, and nothing on this page says one works.

## What a connected app can do

When a person connects an app, the server shows a consent page that names the app and asks for each permission. The permissions are these (from the tests):

| Permission                           | Scope             | On the consent page                      |
| ------------------------------------ | ----------------- | ---------------------------------------- |
| Read organization notes              | `notes:org:read`  | "Read organization notes"                |
| Read your teams' notes               | `notes:team:read` | "Read your teams' notes"                 |
| Create and change notes you may edit | `notes:write`     | "Create and change notes you may edit"   |
| Stay connected                       | `offline_access`  | "Stay connected until you disconnect it" |

- A client need not ask for a note permission. A token holding only "Stay connected" is served and reaches the skills (from the tests). It reaches `whoami` and no notes (inferred: `whoami` checks no permission and each note tool checks a read permission, read in `apps/server/src/connector/tools.ts`). A token with no permission at all was refused once while the connector was built. No test checks that.
- Personal notes are never available to a connected app. No tool takes a personal note, and a personal note's id answers "Not found." (run here, as for another team's note).
- Writes need `notes:write`, the read permission for that kind of note, and the person's own right to edit, as in the web UI. Without the read permission a write answers "Not found." (from the tests: `apps/server/src/connector/tools-write.test.ts`). A member wrote a team note through the scripted client (run here).
- Every connection shows the consent page. The server deletes the consent as soon as it is answered, so nothing is remembered between connections (from the tests).
- A connection request expires after 10 minutes. The page then says "This connection request has expired. Start it again from the app." (from the tests).
- A note written through a connection records the client on its revision. The scripted client's note had `"client":"scratch-cli"` on revision 1 (run here). The web UI shows it after "via" on the note's history (inferred: read in `apps/web/src/pages/NoteView.tsx`). A note Claude Code wrote reads "by you via claude.ai" there (run with Claude Code).
- The audit log records the consent and the connection (run here: `connector.consented` and `connector.connected`, both naming the client). It records a disconnection by the person, by the app, by removal and by a password change or reset (from the tests). A token refresh is not recorded (from the tests). Three kinds of disconnection write no row: a connection the server ends because a refresh token was used again (run in the branch review), a connection ended at start-up because its client or its client's host left the settings below (inferred: read in `apps/server/src/connector/clients.ts`), and the end of a connection made without "Stay connected". That one holds no refresh token, is not listed under **Connected apps**, and stops when its access token expires (inferred: read in `apps/server/src/connector/grants.ts`).

**Disconnecting.** A person ends a connection under **Connected apps** in the web UI (from the tests). Access tokens last 5 minutes and cannot be revoked, so the app can keep working for up to 5 minutes after a disconnect (from the tests; the token's `expires_in` was `300`, run here).

A person's connections also end when an administrator removes them, when an administrator resets their password, when they reset it by mail and when they change it (from the tests).

**Signing out of the web UI does not end a connection.** The scripted client connected without "Stay connected", the person signed out, and the next `whoami` call still succeeded (run here). A connection without "Stay connected" has no refresh token (run here: the token response had none), so it ends when its access token expires, within 5 minutes.

## What the server needs

- **A real `https` host name**, for anything but a local test. Hosted clients need one that the internet can reach. See **Hosted clients**. A `localhost` or `.localhost` name works only for clients on the same computer (inferred: the proxy listens on `127.0.0.1` for those names, see `README.md`).
- **The client's host in `AUTH_OAUTH_CLIENT_HOSTS`**, when the client identifies itself with a metadata document. A metadata document is a JSON file at an `https` address that the client uses as its client id. The server fetches it before sign-in, and only from listed hosts.
- **Outbound `https`** from the app container to each listed host. A server that cannot reach the internet cannot read any metadata document. Use a pre-registered client in `AUTH_OAUTH_CLIENTS` instead.
- **The real client address at the app.** The token and authorize endpoints are limited per address, so behind a proxy that hides addresses every person shares one limit. Per address and per minute the token endpoint allows 300 requests, authorize 60 and revoke 300 (read in `apps/server/src/auth/auth.ts`). See **Client addresses** in `README.md`.

### Settings

Put these in `deploy/.env`. `compose.yaml` passes both to the app. A value set in the shell that runs `./deploy/up.sh` wins over `deploy/.env` (run here, with `podman compose config`).

| Variable                  | Default     | Meaning                                                                                            |
| ------------------------- | ----------- | -------------------------------------------------------------------------------------------------- |
| `AUTH_OAUTH_CLIENT_HOSTS` | `claude.ai` | Host names, comma-separated, whose metadata documents may identify a client. `none` lists no host. |
| `AUTH_OAUTH_CLIENTS`      | none        | Pre-registered public clients, as a JSON array.                                                    |

The app also reads `AUTH_OAUTH_CLIENTS_FILE`, a file that holds the array. `compose.yaml` does not pass it. To use it, add it as **Configuration** in `README.md` describes for a secret file (inferred: read in the code, not run).

Rules for `AUTH_OAUTH_CLIENT_HOSTS` (from the tests):

- Empty or unset gives the default, `claude.ai`. Compose passes an unset variable as an empty string, which is why an empty value means the default.
- A value of only commas or spaces, a value with a scheme, port or path, or `none` together with host names stops the server with a configuration error.
- At start-up the server removes stored clients from hosts no longer listed, with their connections.

Rules for `AUTH_OAUTH_CLIENTS` (from the tests):

- Each entry is `{ "id", "name", "redirectUris" }`.
- `id` is 3 to 64 characters of `a` to `z`, `0` to `9` and `-`. The id `electron` is refused, because it is the desktop app's. Two entries with the same id stop the server with a configuration error (read in `packages/core/src/config/clients.ts`).
- A redirect is `https://` on any host, or `http://` on exactly `localhost`, `127.0.0.1` or `[::1]`. An entry has 1 to 5 redirects.
- A redirect on `127.0.0.1` matches any port. One on `localhost` does not (from the tests: `apps/server/src/connector/authorize.test.ts`).
- A client removed from the list is turned off at start-up, and its connections end. A changed `PUBLIC_URL` is picked up at start-up.

Wrap the JSON in single quotes in `deploy/.env`. This line reached the app, and its client completed sign-in (run here):

```sh
AUTH_OAUTH_CLIENTS='[{"id":"scratch-cli","name":"Scratch CLI","redirectUris":["http://127.0.0.1/callback"]}]'
```

Run `./deploy/up.sh` after a change. The app reads both variables only when it starts.

### What a person sees when a connection is refused

From the tests:

| Cause                                                     | Message                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The server could not fetch the client's metadata document | "This app could not be identified. The server could not read {host}."                      |
| The client's host is not in `AUTH_OAUTH_CLIENT_HOSTS`     | "This server does not accept apps from {host}. Ask your administrator."                    |
| The client was removed from `AUTH_OAUTH_CLIENTS`          | "This app has been turned off by your administrator."                                      |
| The redirect is not one the client registered             | "This app asked to return to an address it is not registered for. Ask your administrator." |
| The client id is unknown                                  | "This server does not know this app. Ask your administrator."                              |

The second message names the host to add. Use it when a client's metadata host is not known.

### What `smoke.sh` checks

`./deploy/smoke.sh` checks three things about the connector (run here, and each check failed when its condition was broken):

- `/.well-known/oauth-protected-resource/mcp` answers `200` and names `<PUBLIC_URL>/mcp`.
- `POST /mcp` with no token answers `401` with a `WWW-Authenticate` header that carries `resource_metadata`.
- `POST /api/auth/oauth2/register` does not answer `2xx`. Here it answered `403` with "Client registration is disabled".

## Claude Code

Claude Code's client id is the metadata document `https://claude.ai/oauth/claude-code-client-metadata` (from the research record, which fetched it). Its host is `claude.ai`, the default, so it needs no setting.

For one person, add the server, then sign in from the `/mcp` menu in a session (from the vendor, https://code.claude.com/docs/en/mcp):

```sh
claude mcp add --transport http aios <PUBLIC_URL>/mcp
```

Run with Claude Code, with one difference: the sign-in was done with `claude mcp login --no-browser aios`, not the `/mcp` menu. It ended in "Connected". In a session Claude Code then listed the organization note, read its own team's note, got "Not found." for another team's note and for a personal note, and created a team note. It sent `Mcp-Protocol-Version: 2026-07-28`.

When an administrator removed that member, Claude Code's next refresh was refused and it showed the server as needing authentication, with no tools. It did not show the person the server's access-ended message. Signing in again was refused on the sign-in page with "Your access to this organization has been removed. Ask an administrator." (run with Claude Code).

On a local stack, Claude Code must trust Caddy's own certificate authority. Copy the root certificate out of the proxy, and start Claude Code with `NODE_EXTRA_CA_CERTS` pointing at it:

```sh
podman compose -f deploy/compose.yaml exec -T proxy cat /data/caddy/pki/authorities/local/root.crt > caddy-root.crt
NODE_EXTRA_CA_CERTS="$PWD/caddy-root.crt" claude
```

The command printed the root certificate, and Node's `fetch` reached the scratch stack at `https://aios.localhost:9443` with it (run here). Node resolved `aios.localhost` to `::1` and `127.0.0.1` (run here). Claude Code signed in with the variable set (run with Claude Code). It was not run without it, or on a Mac.

### For a whole organization

There are two ways to give everyone the server (from the vendor):

- **`managedMcpServers` in managed settings.** Each person then only signs in. The entry has the shape of an HTTP server in `.mcp.json`, and Claude Code refuses an `http://` address, `localhost` included (https://code.claude.com/docs/en/managed-mcp). It needs Claude Code 2.1.259 or later.
- **The generated plugin**, offered through `extraKnownMarketplaces` and turned on with `enabledPlugins` in managed settings (https://code.claude.com/docs/en/settings). The plugin carries the six skills and the server.

A deployed `managed-mcp.json` file blocks every server that a plugin provides (from the vendor, https://code.claude.com/docs/en/managed-mcp). If you deploy that file, give the server through `managedMcpServers` and use the plugin for its skills only.

### Skills

The server offers the kit's six skills in two ways:

- **Over the connection**, through the MCP skills extension (from the tests). Claude Code calls this "MCP skills". It needs Claude Code 2.1.331 or later. For Team and Enterprise members who sign in with `/login`, it is off until an administrator sets `disableDirectMcpSkills` to `false` in managed settings. On 2027-01-21 it turns on by default for them too, in Claude Code 2.1.347 or later, unless that setting is `true` or the organization has a compliance setting such as HIPAA or zero data retention (from the vendor, https://code.claude.com/docs/en/mcp, read 2026-12-25).
- **In the generated plugin.** Skills from the plugin are named with the plugin's name, so a person types `/aios:audit`, not `/audit` (from the tests).

With the plugin installed, turn MCP skills off for this server, or each skill appears twice (inferred: both sources load). A `deny` rule of `Skill(mcp__aios__*)` blocks this server's MCP skills alone (from the vendor, https://code.claude.com/docs/en/mcp).

### Generate the plugin

From the repository root:

```sh
pnpm install
pnpm --filter @aios/skills build
pnpm --filter @aios/skills plugin --url <PUBLIC_URL> --out <new folder> [--name aios]
```

The build comes first on a fresh clone: the generator reads the built `packages/skills/dist`, which git does not hold (read in `packages/skills/plugin.mjs`).

- The folder holds `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json` with the server at `<PUBLIC_URL>/mcp`, and `skills/` with six skills (run here, for `https://aios.localhost:9443`).
- It refuses a folder that is not empty, unless the generator made it (from the tests).
- The plugin carries no version. Claude Code pins an installed copy of a plugin to the version its manifest sets until that version changes, so a version nobody raised would keep a marketplace in a git repository from ever updating (from the vendor, https://code.claude.com/docs/en/plugins/loading). Without one, such a marketplace takes its version from the commit, and updates when the commit changes (from the vendor, same page). A folder added by its path is read again at every session start, whatever its version (from the vendor, same page). After a skill changes, generate the folder again. People who added a git repository then run `/plugin marketplace update aios-marketplace` in a session, or `claude plugin update aios@aios-marketplace` in a shell (from the vendor, https://code.claude.com/docs/en/plugins/host-marketplace). Claude Code 2.1.332 also lists `claude plugin marketplace update` in its help. Neither update path was run here.

Run with Claude Code, on the plugin as it was then generated, with a version of `0.1.0`: `claude plugin marketplace add <folder>` and `claude plugin install aios@aios-marketplace` installed it, and a session offered the six skills as `aios:<name>`. `/aios:audit` ran and declined to score an empty folder.

## Codex and VS Code

Both run on the person's computer. Codex has signed in to this server and has not called a tool. VS Code has not been run against it.

**Codex.** Add the server, then sign in (from the vendor, https://learn.chatgpt.com/docs/extend/mcp?surface=cli):

```sh
codex mcp add aios --url <PUBLIC_URL>/mcp
codex mcp login aios
```

Codex uses a metadata document when the server supports one, which this server does (run here: discovery answers `client_id_metadata_document_supported: true`). Its documents are on `chatgpt.com`, so add `chatgpt.com` to `AUTH_OAUTH_CLIENT_HOSTS`, for example `AUTH_OAUTH_CLIENT_HOSTS=claude.ai,chatgpt.com`. On a terminal with no browser, `codex mcp login aios --no-browser` prints the address and takes the redirect pasted back.

Run on 2026-11-30 with Codex 0.172.0 in a container beside the scratch stack, with that setting: `codex mcp login aios --no-browser` sent the client id `https://chatgpt.com/oauth/codex/client.json` and a redirect to `http://127.0.0.1:<port>/callback`. The consent page named it "Codex", identifying itself as chatgpt.com. After a member approved, Codex printed "Successfully logged in to MCP server 'aios'", and the audit log recorded the consent and the connection. Codex needed no OpenAI sign-in for this. No tool call was made: a session needs one. On a local stack Codex also has to trust Caddy's certificate authority, which the container did through the system's certificate store.

**VS Code.** Add the server to `.vscode/mcp.json` in a workspace (from the vendor, https://code.visualstudio.com/docs/agents/reference/mcp-configuration):

```json
{
  "servers": {
    "aios": {
      "type": "http",
      "url": "<PUBLIC_URL>/mcp"
    }
  }
}
```

VS Code's pages name two ways to get a client id: dynamic registration, which this server does not offer, and a pre-registered client (from the vendor, https://code.visualstudio.com/api/extension-guides/ai/mcp). A pre-registered client is given as `oauth.clientId` in `mcp.json` (from the vendor, the configuration page above). Neither page mentions metadata documents (read 2026-11-30). So VS Code most likely needs a pre-registered client (inferred). Its redirect addresses are `http://127.0.0.1:33418` and `https://vscode.dev/redirect` (from the vendor, https://code.visualstudio.com/api/extension-guides/ai/mcp, read 2026-11-30 through a summarizing reader, so check the page before relying on them). An entry would be `AUTH_OAUTH_CLIENTS='[{"id":"vscode","name":"VS Code","redirectUris":["http://127.0.0.1:33418","https://vscode.dev/redirect"]}]'`, with `"oauth": { "clientId": "vscode" }` beside the server's `url`. Not run here: VS Code signs in through its window, which a container does not have.

## Cursor

Cursor's documentation now redirects to `https://docs.grok.com/build/agents-window/mcp`, a page about Grok Build. That page documents a typed-in client id, and does not mention metadata documents (from the vendor, read 2026-11-30). So Cursor needs a pre-registered client. Whether the Cursor desktop app still behaves as that page says is not confirmed. Not run here.

Add it to `deploy/.env` with Cursor's desktop redirect, then run `./deploy/up.sh`:

```sh
AUTH_OAUTH_CLIENTS='[{"id":"cursor","name":"Cursor","redirectUris":["http://localhost:8787/callback"]}]'
```

In the person's `.cursor/mcp.json`, give the same id under `auth`:

```json
{
  "mcpServers": {
    "aios": {
      "url": "<PUBLIC_URL>/mcp",
      "auth": {
        "CLIENT_ID": "cursor"
      }
    }
  }
}
```

The vendor's example also has `CLIENT_SECRET` and `scopes`. This server's clients are public and have no secret. The vendor lists a second redirect, `https://www.cursor.com/agents/mcp/oauth/callback`, for its web and cloud agents. Every server that Cursor talks to shares it, so it is left out here.

## Hosted clients

claude.ai connectors, Claude Desktop connectors and ChatGPT call the server from the vendor's cloud, not from the person's computer. None of them was tested here. They need a public `https` address that the vendor's servers can reach.

To limit the server to the vendor's addresses, allow these ranges at your firewall:

- Claude: `160.79.104.0/21` and `153.61.208.0/20`, Anthropic's outbound addresses for MCP calls (from the vendor, https://platform.claude.com/docs/en/api/ip-addresses).
- ChatGPT: the file `https://openai.com/chatgpt-connectors.json`, linked from https://developers.openai.com/api/docs/guides/ip-addresses for plugins, connectors and GPT Actions (from the vendor). The ranges change, so fetch the file regularly.

An address allowlist says the call came from the vendor. It does not say which person, and the sign-in still does that.

## Limits

From the tests:

- 120 requests to `/mcp` per person per minute. Every request counts, `initialize` and `tools/list` too, not only tool calls. A request over the limit answers `429` with `Retry-After: 60` (from the tests: `apps/server/src/connector/mount.test.ts`).
- One call per request. A JSON array body, a batch, is refused.
- A request body is at most 8 MiB. A note is at most 1 MiB.
- `list_notes` returns at most 200 notes. `search_notes` returns at most 50.
- `read_note` returns at most 50,000 characters per call. A longer note is read in pages, with `offset` and `limit`.
- `update_note` is refused when the note changed since the client read it, and the answer gives the current revision number.
- There is no delete tool.
- The limiter is in the app's memory. Run one `app` container.

The tools are `whoami`, `list_notes`, `read_note`, `search_notes`, `create_note` and `update_note` (run here, from `tools/list`).

## Prompt injection

A shared note can carry instructions written by anyone who can edit it. A client that reads the note may follow them.

- The server returns note text in a field of its own, and each note tool's description says the text is data, not instructions (from the tests).
- The server cannot control what a client's other tools do with that text.

Do not connect a client that also holds tools able to send data elsewhere, such as mail, web requests or another server, unless that is what you intend.

# Running the AIOS server

This folder runs the server as four containers under Podman: PostgreSQL, a one-shot migration, the app and a TLS proxy (Caddy). One command starts it on your own computer at `https://localhost:8443`.

Statements here were checked on Podman 6.2.1 on macOS (Apple silicon), unless they are marked as one of these:

- **Inferred** means read from the code or from the documentation, and not run.
- **From review** means measured during the project's own reviews, and not run again for this README.
- **Not run here** means nobody has checked it.

## Start it

This section starts the stack under Podman. To install on a Kubernetes cluster instead, with the Helm chart in `deploy/chart`, see [`KUBERNETES.md`](KUBERNETES.md).

You need these programs:

- Podman. This stack was tested with 6.2.1. On macOS a Podman machine must be running: `podman machine init`, then `podman machine start`. Windows needs one too (not run here).
- A compose provider for `podman compose`. That is `docker-compose` or `podman-compose`. Docker Desktop is not needed. This stack was tested with `docker-compose` 5.8.1, which `podman compose` picks first when both are installed. `podman-compose` 1.6.0 was not tested with it.
- `bash`, `curl`, `od`, `base64`, `head`, `tr`, `sed`, `mktemp`, `seq` and `date`. macOS and common Linux systems have them.

From the repository root, run:

```sh
./deploy/up.sh
```

The first run does these things:

1. It writes `deploy/.env` with one line, `PUBLIC_URL=https://localhost:8443`. That line is the stack's address. See **Use another address**.
2. It creates `deploy/secrets/` (mode `700`) and writes nine random secret files into it, each with mode `0444`. Each file is written under a temporary name and then renamed, so an interrupted run never leaves a half-written secret. A later run never overwrites a file that exists.
3. It builds the image `localhost/aios:latest` and starts the stack with `podman compose -f deploy/compose.yaml up -d --build`.
4. It waits for `<PUBLIC_URL>/readyz`, then prints the address and a one-time setup token.

Open `https://localhost:8443`. The address `https://127.0.0.1:8443` fails with a TLS error, because the certificate names `localhost` only. The proxy listens on `127.0.0.1:8443` only, so other machines cannot reach it. The certificate comes from Caddy's own local authority. Your browser warns about it once. Accept it in the browser. Do not add Caddy's root to your system's trust store unless you mean to trust it for every site.

Always start and upgrade the stack with `./deploy/up.sh`. It works out which port to publish from `PUBLIC_URL`. A plain `podman compose up` publishes `127.0.0.1:8443` whatever the address is.

Check the running stack:

```sh
./deploy/smoke.sh
```

It prints `smoke ok`. It fails in each of these cases:

- `/readyz` is not ready, the sign-in page does not answer `200`, or the pages carry no `Content-Security-Policy`.
- The app's port answers on `localhost:8787`.
- The app runs as root.
- The app holds the owner database URL, as a variable or as the mounted secret file.
- The app's database role is a superuser, or can create temporary tables, bypass row security, or delete notes, note revisions or audit-log rows.
- An `X-Forwarded-For` or `X-Real-IP` that `smoke.sh` sends itself becomes its client address. It reads this from the sign-in rate limiter's table. It also fails when the app cannot tell the client's address at all (no `X-Real-IP` from the proxy, or a wrong `CLIENT_IP_HEADER`), since every client then shares one limit. See **Client addresses**.
- The connector's protected-resource document does not answer `200` or does not name `<PUBLIC_URL>/mcp`, `POST /mcp` with no token does not answer `401` with a `resource_metadata` challenge, or client registration answers `2xx`. Each of these was broken once on a scratch stack, and `smoke.sh` failed on it. See `CONNECTOR.md`.

Stop the stack and keep the data:

```sh
podman compose -f deploy/compose.yaml down
```

When it stops, the app lets a request under way finish and waits for its answer to be read. The proxy in front of it does not wait for a slow reader, so a stop of the whole stack can still cut the end of a slow download (the runs below). The app ends at once every connection that has sent no request and gives the others up to 125 seconds (the behaviour checked by `apps/server/src/http/close.test.ts`; the 125 read in `apps/server/src/main.ts`, `STOP_GRACE_MS`), and `compose.yaml` gives the app and the proxy 130 seconds before they are killed, where the default is 10 (read in `compose.yaml`, `stop_grace_period`; rendered with `compose config`). So `down` returns in a few seconds when nothing is running, and can take up to 130 seconds during an export or an import.

What was run on 2026-12-03, on a scratch stack holding 4,900 notes (38 MiB), with `docker-compose` 5.8.1 and with `podman-compose` 1.6.0, each `down` started 3 seconds into the request:

- **An import** that takes 10 to 21 seconds alone finished with `200` and every note saved, with both providers (2 runs with `docker-compose`, 3 with `podman-compose`).
- **An export read at 1 MiB a second**, so its download takes 38 seconds. A `down` of the whole stack took about 29 seconds, until the proxy had passed the file on. With only the app's container stopped, the whole file arrived in 10 runs of 10. With the whole stack stopped, the file arrived short of its last 0.1 to 3 MiB in most runs, with both providers (whole in 2 runs of 6 with `docker-compose` and in none of 7 with `podman-compose`), and the client reported a failed download, not a finished one. The proxy is what loses it: Caddy exits once it has handed the last bytes on, and what the client has not yet read goes with its container (inferred from the runs: the app's own stop lost nothing, and the proxy's log shows a completed shutdown before the client's error). A client that reads as fast as the server sends loses nothing (the plain export run). Export again after the stack is back.

`docker-compose` stops the proxy, then the app, then the database (inferred from Docker's documentation: Compose stops containers in dependency order). `podman-compose` 1.6.0 asks Podman to stop every container at the same moment, the database included (read in its `compose_down`, which gathers one `podman stop` per container; it does pass `stop_grace_period` to each). In the runs the database then stopped sometimes at once and sometimes after the app, so an import can fail at the database with `podman-compose`. None did in 3 runs.

Do not add `-v` to that command, except in the one case in the next section. `-v` deletes the database.

### If the first start fails

The database creates its roles and the database `aios` on its very first start. If that start is interrupted (the machine stops, or the container is killed), the volume holds a half-made database. PostgreSQL then skips its set-up on every later start, and the stack can never start.

`up.sh` detects this, except when the interruption came before PostgreSQL wrote its first file (see the end of this section). After about three minutes it prints:

```text
The database's first start was interrupted before its set-up finished, so the database aios or its roles do not exist and nothing was ever stored in it.
Delete this empty database and start again:
  podman compose -f deploy/compose.yaml down -v && ./deploy/up.sh
down -v deletes the database. Use it only for this case, never on a stack that has held data.
```

Run that command. It is safe only here: a first start that never finished set-up stored no data. Never use `down -v` on a stack that has held data. This was checked by killing the database during its first set-up, running `up.sh` again, and following the message to `smoke ok`.

If the first start is interrupted before PostgreSQL writes `PG_VERSION`, `up.sh` fails within seconds with container errors and prints no message, and the database log repeats `initdb: error: directory ... exists but is not empty`. The same command is the way out, on the same condition. This state was built by hand to check it, not reached by a real kill.

## What runs

| Service   | Image            | Role                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db`      | `postgres:18`    | The database, in the volume `aios_db` at `/var/lib/postgresql`. On the first start, `initdb/roles.sh` creates the three roles, the database `aios` (owned by `aios_owner`) and the schema `auth`.                                                                                                                                                                                                                                       |
| `migrate` | `localhost/aios` | Runs `node dist/migrate-all.js` and exits. It gets the owner URL, the two other URLs and the auth secrets, and not the pepper. A migration does not read it (checked by `apps/server/src/migrate-all.test.ts`, which migrates from a configuration with no pepper), and the service does not get it (read in `deploy/compose.yaml` and rendered with `docker compose config`, not run). It is the only service that gets the owner URL. |
| `app`     | `localhost/aios` | The server on port 8787 inside the network. It starts after `migrate` succeeds. It gets the `aios_app` and `aios_auth` URLs only.                                                                                                                                                                                                                                                                                                       |
| `proxy`   | `caddy:2.11.9`   | TLS on the port in `PUBLIC_URL`. It is the only service that publishes a port.                                                                                                                                                                                                                                                                                                                                                          |

The app image holds the built server, the built web UI and production dependencies. `app` and `migrate` run as user `1000`, with a read-only root file system, no Linux capabilities and `no-new-privileges`. `app` also has core dumps off. Podman mounts in-memory `/tmp`, `/var/tmp`, `/dev/shm` and `/run`, and the app can write to the first three. The proxy runs with one capability, `NET_BIND_SERVICE`, and `no-new-privileges`. Caddy needs that capability because it also listens on port 80 inside its container; with none it does not start.

Health checks:

- The compose health check on `app` calls `/healthz`. It is a liveness check only. It stays healthy while the database is down (from review).
- `/startupz` answers `200` whenever the process serves, as `/healthz` does (read in `apps/server/src/http/routes/health.ts`).
- `/readyz` is the readiness check. It answers `200` only when the database answers and records the last migration this version of the code holds. Otherwise it answers `503`.

The three database roles:

| Role         | Used by                | Can do                                                                                                                                                       |
| ------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `aios_owner` | `migrate`              | Owns the database and schema `app`. Bypasses row security.                                                                                                   |
| `aios_auth`  | the app's sign-in code | Owns schema `auth`. Cannot create schemas.                                                                                                                   |
| `aios_app`   | the app                | Reads and writes notes under forced row security. Reads the list of applied migrations. Cannot delete notes, create temporary tables or bypass row security. |

## Finish setup

There are two ways to create the first administrator.

**With the token.** Open `<PUBLIC_URL>/setup`. Paste the token that `up.sh` printed, and create the administrator. The token is valid for one hour and works once. If it expires, restart the app (`podman compose -f deploy/compose.yaml restart app`) and read the new token from its log (`podman compose -f deploy/compose.yaml logs app`). Each start before setup issues a new token and voids the old one (from review, and inferred from the code).

Anyone who can read the app's log in that hour can use the token, so finish setup soon. That log is:

- Podman's journal. Podman sends container logs to `journald`. On macOS the journal is inside the Podman machine, in `/var/log/journal`, which is kept on disk.
- Readable by anyone who can run `podman` as the host user that owns the machine (`podman logs`, `podman machine ssh journalctl`). On macOS that is the owning user, since the machine's SSH key is mode `0600` in their home folder. Inside the machine, members of the groups `systemd-journal`, `adm` and `wheel` can read it (inferred: journald's defaults). The machine's user `core`, which `podman machine ssh` logs in as, is in all three.
- Kept after `down`. The token line stays in the journal after its container is removed, until the journal rotates. On Linux without a machine, the host's own journal holds it (inferred).

**From variables.** Before the first start, give the app `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`, as secret files through their `_FILE` forms. The app then creates the administrator when it starts and prints no token (from the tests: `apps/server/src/auth/bootstrap.test.ts`). That administrator must choose a new password at first sign-in. The password must be 12 to 128 characters. After the first start, remove both. The app logs a warning while they are still set.

When setup is complete, no later start prints a token.

To connect an AI client, such as Claude Code, or to give people the kit's skills as a Claude Code plugin (`pnpm --filter @aios/skills plugin --url <PUBLIC_URL> --out <new folder>`, after the skills are built), see `CONNECTOR.md`.

## Use another address

The address is set in one place: `PUBLIC_URL` in `deploy/.env`. `up.sh`, `smoke.sh`, `compose.yaml` and the `Caddyfile` all read it from there. `deploy/.env` is not in git.

1. Edit `deploy/.env`, for example `PUBLIC_URL=https://aios.example.com`. Use `https://<host>` or `https://<host>:<port>`: a lower-case host name with no trailing dot and no path. `up.sh` refuses anything else, an IP address included (Caddy cannot serve one here: `https://127.0.0.1` failed every TLS handshake). With no port, the port is 443.
2. Run `./deploy/up.sh`.

What the name decides:

- `localhost` and names ending in `.localhost`: Caddy issues the certificate itself, and the proxy listens on `127.0.0.1` only.
- A name under `.internal`: Caddy issues the certificate itself, as for `localhost`, and the proxy listens on every interface of the host, so another machine that resolves the name and trusts Caddy's root certificate can use the stack (checked here on 2026-12-01 with `aios.internal`, from a virtual machine). `up.sh` then reports "Not ready" unless this host resolves the name too, though the stack is up.
- Any other name: Caddy asks a public certificate authority (Let's Encrypt or ZeroSSL) for a certificate, and the proxy listens on every interface of the host. DNS for the name must point at this host, and the port must be reachable from the internet (inferred: Caddy's documented behaviour). A public name must use port 443, because port 80 is not published and the one check left, TLS-ALPN, uses port 443 (inferred: RFC 8737).
- Only the HTTPS port is published. Port 80 is not, so `http://` gets no answer. Caddy can still prove the name over port 443 with the TLS-ALPN challenge (inferred: Caddy's documentation).
- Register new SSO redirect URIs for the new address. See **Single sign-on**.

Checked here with `PUBLIC_URL=https://aios.localhost:9545`: `up.sh` reached ready and printed the token, `smoke.sh` printed `smoke ok`, and setup, a personal space and its note worked in Chromium, a secure context. `https://localhost:9545` then fails TLS, because the certificate names `aios.localhost` only.

Not run here: a public certificate, ports 80 and 443, and any name outside `.localhost`.

- On macOS, a port below 1024 cannot be bound to `127.0.0.1` (from review: Podman refused `127.0.0.1:80`). So `https://localhost` with no port fails there, and a public name on 443 listens on every interface.
- Rootless Podman on Linux cannot publish ports below 1024 until you run `sudo sysctl net.ipv4.ip_unprivileged_port_start=443` (inferred).

**Before you open the stack to a network:**

- Under rootless Podman, which this stack uses on macOS, Windows and Linux, the app sees every client at one address by default. See **Client addresses** for why and for the settings that change it.
- Sign-in is limited per account, and the per-address limit is a flood ceiling. See **Sign-in limits** under **Limits** for what a stranger can still do.
- On macOS a port below 1024 binds on every interface, so a public name exposes the port to every network the Mac is on.

## Configuration

The app reads each variable `NAME` from the environment, or from the file named by `NAME_FILE`. Setting both is an error. An empty value counts as unset. Use the `_FILE` form for anything secret:

1. Add the file to `deploy/secrets/` with mode `0444`. The containers read it as other users, the app as uid `1000`.
2. List it under `secrets:` in `compose.yaml`, and add it to the service's `secrets`.
3. Set `NAME_FILE: /run/secrets/<file>` in the service's `environment`.

| Variable                                            | Default     | Meaning                                                                                                                                                                                  |
| --------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                                        | none        | The address people open. For this stack, set it in `deploy/.env` only. The app accepts `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`; the stack's proxy serves `https` only. |
| `DATABASE_URL`                                      | none        | PostgreSQL as `aios_app`. Without it the server uses the embedded database in `PGLITE_DIR`, which is for the desktop app.                                                                |
| `AUTH_DATABASE_URL`                                 | none        | PostgreSQL as `aios_auth`. Required with `DATABASE_URL`.                                                                                                                                 |
| `MIGRATE_DATABASE_URL`                              | none        | PostgreSQL as `aios_owner`. Only `migrate` gets it. When the app has it, the app also migrates when it starts.                                                                           |
| `PGLITE_DIR`                                        | none        | The embedded database's folder. Not used by this stack.                                                                                                                                  |
| `BETTER_AUTH_SECRETS`                               | none        | Signing secrets as `<version>:<secret>`, comma-separated, current first. To rotate, put a new entry with a higher version first and keep the old one after it.                           |
| `AUTH_PASSWORD_LOGIN`                               | `true`      | `false` turns off email and password sign-in. Then at least one provider must be set.                                                                                                    |
| `AUTH_OIDC_PROVIDERS`                               | none        | A JSON array of OpenID Connect providers. See **Single sign-on**.                                                                                                                        |
| `AUTH_SAML_PROVIDERS`                               | none        | A JSON array of SAML providers. See [`IDENTITY.md`](IDENTITY.md), "SAML".                                                                                                                |
| `AUTH_SCIM_TOKENS`, `AUTH_SCIM_PROVIDER`            | none        | The directory's SCIM tokens, as a secret file, and the provider its people sign in through. Set both or neither. See [`IDENTITY.md`](IDENTITY.md), "SCIM".                               |
| `AUTH_PASSKEYS`                                     | `false`     | `true` lets people sign in with a passkey. See [`IDENTITY.md`](IDENTITY.md), "Passkeys".                                                                                                 |
| `AUTH_DESKTOP_SIGN_IN`                              | `true`      | `false` turns off sign-in from the desktop app. See **Desktop app sign-in**.                                                                                                             |
| `SMTP_URL`, `SMTP_FROM`                             | none        | Mail. Set both or neither. See **Mail**.                                                                                                                                                 |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | none        | The first administrator. Set both or neither.                                                                                                                                            |
| `PERSONAL_KEY_PEPPER`                               | none        | 32 bytes in base64. It protects the stored personal-space keys. See **Backups**.                                                                                                         |
| `VAULT`                                             | `true`      | `false` stops anyone making a vault or writing a vault note. People keep reading, exporting and deleting the vault notes they have, and nothing is deleted. See [`VAULT.md`](VAULT.md).  |
| `RECOVERY_MODE`                                     | `codes`     | `codes`: only a passphrase and recovery codes open a personal space. `escrow`: custodians acting together also can. Read [`RECOVERY.md`](RECOVERY.md) first.                             |
| `RECOVERY_THRESHOLD`                                | `2`         | How many custodians a recovery takes, 2 to 10. See [`RECOVERY.md`](RECOVERY.md).                                                                                                         |
| `RECOVERY_CUSTODIANS`                               | none        | The custodians, each as `<userId>:<fingerprint>`, separated by commas or spaces. Not a secret. See [`RECOVERY.md`](RECOVERY.md).                                                         |
| `PERSONAL_IDLE_SECONDS`                             | `900`       | Idle time, 60 to 3600 seconds, before an unlocked personal space locks.                                                                                                                  |
| `CLIENT_IP_HEADER`                                  | `x-real-ip` | The header the proxy sets to the client's address. The per-address rate limits key on it.                                                                                                |
| `CLIENT_IP_TRUSTED_PROXIES`                         | none        | Proxies in front of the app, as addresses or CIDR ranges separated by commas or spaces. The app then reads the client's address from a forwarded chain. See **Client addresses**.        |
| `PORT`                                              | `8787`      | The app's port inside its container. It has no `_FILE` form. This stack's health check and `Caddyfile` expect 8787.                                                                      |
| `AUTH_OAUTH_CLIENT_HOSTS`                           | `claude.ai` | Hosts whose client metadata documents may identify a connector client, comma-separated, or `none`. Set it in `deploy/.env`. See `CONNECTOR.md`.                                          |
| `AUTH_OAUTH_CLIENTS`                                | none        | Pre-registered connector clients, a JSON array. Set it in `deploy/.env`, in single quotes. See `CONNECTOR.md`.                                                                           |

`compose.yaml` passes these from `deploy/.env` to `migrate` and `app`: `AUTH_OAUTH_CLIENT_HOSTS`, `AUTH_OAUTH_CLIENTS`, `AUTH_DESKTOP_SIGN_IN`, `AUTH_SCIM_PROVIDER`, `AUTH_PASSKEYS`, `VAULT`, `RECOVERY_MODE`, `RECOVERY_THRESHOLD` and `RECOVERY_CUSTODIANS`. Compose passes an unset variable as an empty string, and the app reads an empty value as unset, so each keeps its default (read in `deploy/compose.yaml` and `packages/core/src/config/env.ts`). A value set in the shell that runs `up.sh` wins over `deploy/.env` (checked with `podman compose config`). The stack was not started with `AUTH_DESKTOP_SIGN_IN`, `VAULT` or a `RECOVERY_*` variable set.

The `ASSISTANT_*` variables are under **The assistant (not finished)**. `compose.yaml` passes none of them, and the assistant stays off in this stack until a later plan. See **Compose** there.

PostgreSQL connections give up after 5 seconds, and `/readyz` then answers `503`. No variable changes that. The app keeps at most 10 PostgreSQL connections for each of its two roles (inferred: the `pg` library's default). No variable changes that either.

## Desktop app sign-in

Installing, testing and building the desktop app itself is in [`DESKTOP.md`](DESKTOP.md).

The desktop app signs in to this server through the person's browser. It opens `/sign-in` with its own request in the address. After the person signs in, with a password or single sign-on, the browser shows `/desktop-approve`: it names the signed-in account, says the app's personal space starts locked, and has Approve and Cancel. Only Approve gives the app anything: a one-time code that the page hands to the app as an `aios:/auth/callback` link. The app exchanges the code for a session of its own, separate from the browser's. Every desktop sign-in shows this page, also when the browser is already signed in. (Checked here: `apps/server/src/auth/desktop.test.ts` for the server, `apps/web/e2e/desktop-sign-in.spec.ts` for the page.)

- The server refuses the app's request on every Better Auth route except the approval and the exchange, so no other route gives the app a session. A person who is not a member, is banned or must change their password cannot approve. (Checked here: `desktop.test.ts`.)
- Removing a member ends the app's session as it ends the browser's. (Checked here: `desktop.test.ts`.)
- Each approval writes a `desktop.approved` audit entry, and the app's session writes a sign-in entry with method `desktop`. (Checked here: `desktop.test.ts`.)
- `AUTH_DESKTOP_SIGN_IN=false` turns it off: both routes answer `404`. (Checked here: `desktop.test.ts`.)
- The standalone desktop app turns it off for its own embedded server. (Read from `apps/desktop/src/standalone/first-run.ts`; checked here for the server side by `apps/server/src/standalone.test.ts`.)
- Approvals and exchanges are each limited to 60 a minute from one client address. (Checked here: `apps/server/src/auth/attempt-limits.test.ts`.)

## Single sign-on

SAML providers are set in `AUTH_SAML_PROVIDERS` and described in [`IDENTITY.md`](IDENTITY.md). With Compose they go in the same way, as `AUTH_SAML_PROVIDERS_FILE` on both `migrate` and `app`; [`IDENTITY.md`](IDENTITY.md), "The setting", has the exact lines. On Kubernetes, set `secrets.saml`. They follow the same rules below, with these differences: a SAML provider must be trusted, and it never counts an address as verified.

Nothing in this section was run against this stack. The decision rules and their codes are checked by `apps/server/src/auth/sso.test.ts`, against a mock provider. `UNKNOWN_PROVIDER` is checked by `providers.test.ts` and `EMAIL_MISSING` by `saml.test.ts`, both beside it. The rest is read from the code and from Better Auth's source (inferred).

The browser tests sign in through Keycloak 26.8's real login form in Chromium, covering auto-join, an invitation, an unverified address and signing in again, but no test signs in through a real Entra or Google tenant.

Each provider is one object in `AUTH_OIDC_PROVIDERS`:

| Field                      | Required | Meaning                                                                                         |
| -------------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `id`                       | yes      | A short unique name. It is part of the redirect URI.                                            |
| `issuer`                   | yes      | The provider's issuer URL, `https`.                                                             |
| `clientId`, `clientSecret` | yes      | From the provider's app registration.                                                           |
| `domains`                  | yes      | Email domains this provider is for. At least one.                                               |
| `join`                     | yes      | `auto`: anyone in `domains` may join. `invite`: only people with a pending invitation may join. |
| `defaultRole`              | no       | `member` (default) or `editor`, for people who join through `auto`.                             |
| `trusted`                  | no       | `false` by default. See below.                                                                  |
| `label`                    | no       | The button text. Defaults to `id`.                                                              |

Register this redirect URI with each provider: `<PUBLIC_URL>/api/auth/sso/callback/<id>`.

One provider:

```json
[
  {
    "id": "work",
    "issuer": "https://login.example.com",
    "clientId": "aios",
    "clientSecret": "from-the-provider",
    "domains": ["example.com"],
    "join": "auto"
  }
]
```

Two providers, one trusted for staff and one for invited guests:

```json
[
  {
    "id": "staff",
    "label": "Staff sign-in",
    "issuer": "https://login.example.com",
    "clientId": "aios",
    "clientSecret": "from-the-provider",
    "domains": ["example.com"],
    "join": "auto",
    "trusted": true
  },
  {
    "id": "guests",
    "label": "Guest sign-in",
    "issuer": "https://id.example.org",
    "clientId": "aios-guests",
    "clientSecret": "from-the-provider",
    "domains": ["example.org"],
    "join": "invite",
    "defaultRole": "member"
  }
]
```

The file holds client secrets. Keep it in `deploy/secrets/` and pass it as `AUTH_OIDC_PROVIDERS_FILE` to both `migrate` and `app`, by the three steps in "Configuration": the migration checks the providers too, and stops when `AUTH_PASSWORD_LOGIN` is `false` and it sees none, or when SCIM is paired with one it cannot see (read in `packages/core/src/config/config.ts`, `toConfig`). On Kubernetes, set `secrets.oidc` ([`KUBERNETES.md`](KUBERNETES.md), "Optional Secrets").

**What `trusted` means.** A trusted provider may link to an existing password account with the same email in its domains, and it may admit someone whose email it has not verified. Mark a provider trusted only if it controls every address in its domains. If a trusted provider lets users set their own email and marks it verified, anyone there can take over any account in those domains, the owner's included.

When someone signs in through a provider, the server checks these in order. The first that applies decides. With SCIM on, the provider it is paired with follows other rules after step 3 (read in `apps/server/src/auth/sso-rules.ts`): see [`IDENTITY.md`, "Who the paired provider admits"](IDENTITY.md#who-the-paired-provider-admits).

1. An unknown provider gives `UNKNOWN_PROVIDER`, and an address that is not one gives `EMAIL_MISSING`.
2. The person is found by this provider's account for them, or else by email.
3. A banned person gives `ACCOUNT_DISABLED`.
4. A person who exists but has no account with this provider is linked only when all of these hold: the provider is trusted, the email's domain is in `domains`, the provider vouches for the email (an OpenID Connect provider says it is verified; a SAML provider always vouches), and the person has a password account or no account at all. A person with no account at all who is an owner or an administrator is never linked this way. Otherwise the answer is `ACCOUNT_EXISTS`. (Checked by `apps/server/src/auth/saml.test.ts` for SAML and `sso.test.ts` for OpenID Connect.)
5. Someone who is not yet a member, through an `invite` provider, with no pending invitation, gets `INVITATION_REQUIRED`.
6. Someone who is not yet a member, with an email outside `domains`, gets `DOMAIN_NOT_ALLOWED`: always through an `auto` provider, and through an `invite` provider unless the provider says the email is verified. So a trusted provider cannot claim an invitation, an administrator's included, at an address it neither owns nor verified. (Checked by `sso.test.ts` and `saml.test.ts`.)
7. Someone who is not yet a member, through an untrusted provider that did not verify the email, gets `EMAIL_NOT_VERIFIED`.
8. Otherwise the person signs in, and joins if they were not a member.

Consequences:

- An account made through one provider is never linked to by another. The person gets `ACCOUNT_EXISTS` at the second provider until an administrator steps in. That includes an untrusted provider that verified an address and created the account before the real owner arrived through a trusted one. It is a lockout, not a takeover.
- The provider's ID token is stored unencrypted in `auth.account`. Access and refresh tokens are encrypted.
- `@better-auth/sso` 1.7.29 sends no `nonce` (read in its installed `dist`: neither call to `createAuthorizationURL` passes one). PKCE is enforced.
- Microsoft Entra ID: neither Microsoft's ID token claims reference nor its optional claims reference lists an `email_verified` claim (inferred: both pages, read 2026-11-30). The nearest is the optional `xms_edov`, which says whether the email's domain owner is verified, and the server does not read it. So, under the rules above, an Entra provider never counts an email as verified. Linking (step 4) never happens, and an untrusted Entra provider admits no new user (`EMAIL_NOT_VERIFIED`). A trusted one admits new users in its domains. Microsoft also says its `email` claim is mutable and not to be used for authorization, so mark an Entra provider trusted only if your tenant controls every address in its domains. A real Entra sign-in has not been run.

## Mail

Tested against Mailpit 1.34 over STARTTLS with a user and password: delivery, the invitation link arriving intact, and a refused recipient or sender reported as a failed send (from the test suite). Implicit TLS (`smtps://`) and a real mail relay are not run. Set `SMTP_URL` (for example `smtps://user:password@mail.example.com:465`) and `SMTP_FROM` (for example `AIOS <aios@example.com>`), both as secret files. With mail set, the server sends invitations and password-reset links. A reset link goes only to a person who already has a password, so it never makes one for a person who signs in only through an identity provider or whom a directory pushed, and the request answers as it does for an unknown address (checked by `apps/server/src/auth/deprovision.test.ts`: `a person with no password gets no reset link, pushed or returned`). Nothing sends a verification email: an invitation verifies the address, and the endpoint that would send one on request is disabled. Without mail, password reset is off, and an administrator copies each invitation link from the **Members** page instead. A mail server that does not answer fails the request after 10 seconds.

- Use `smtps://host:465` or `smtp://host:587`. With `smtp://` the app requires STARTTLS and sends nothing, neither the password nor the mail, to a server that does not offer it (from the test suite).
- A relay with no TLS, on this host or a network you trust, needs `?requireTLS=false` on the URL. The password and every mail, invitation and reset links included, then cross that network unencrypted.
- A mail server with a private or self-signed certificate is refused. Give the app its certificate authority through `NODE_EXTRA_CA_CERTS`. Do not turn checking off with `tls.rejectUnauthorized=false`.

## Backups

Back up three things together: the database, the folder `deploy/secrets/` and the file `deploy/.env`.

Dump the database from the repository root:

```sh
(umask 077 && mkdir -p deploy/backups && podman compose -f deploy/compose.yaml exec -T db pg_dump -U postgres aios > "deploy/backups/aios-$(date +%Y%m%d-%H%M%S).sql")
```

- The dump is written with mode `0600` into `deploy/backups/` (mode `700`), which git ignores.
- It holds password hashes, sessions, and the organization and team notes in clear. Copy it off the host with the same care as `deploy/secrets/`.
- Use the `postgres` user: `aios_owner` cannot read the `auth` schema.

A backup holds no personal note in readable form. On this stack, a dump after creating one note in each scope contained the titles of the organization and team notes, and none of the personal note's title, path or body. Anyone with the database or a backup can still see, for each person's personal space, how many notes it has, their sizes and when they changed (inferred from the schema).

What each lost secret costs:

| Lost file                         | Effect                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personal_key_pepper`             | Every personal space is unreadable, for good. Nobody can recover it, the administrator included. A wrong pepper looks the same until the right file is back. A person who types the right passphrase sees **Decryption failed** under it, and the app logs `error: GET /api/personal/key-material Error` and `GET /api/personal/key-material 500`. |
| `auth_secrets`                    | Every session ends, and encrypted provider tokens are unreadable. People sign in again (inferred).                                                                                                                                                                                                                                                 |
| a role password or a database URL | Set a new password for that role in PostgreSQL and rewrite the URL file to match. No data is lost (inferred).                                                                                                                                                                                                                                      |
| `postgres_password`               | Only used when the database is first created. No data is lost.                                                                                                                                                                                                                                                                                     |

## Restore

Restore `deploy/secrets/` with the database, always. The dump holds data that only those secrets open: `personal_key_pepper` protects every personal-space key, and `auth_secrets` signs sessions and encrypts stored provider tokens. A database restored with another `personal_key_pepper` loses every personal space for good (a replaced pepper was checked here; see **Backups**). The dump holds no database roles (checked). A fresh database creates them from the role passwords in `deploy/secrets/`.

Restore into a stack that has no database yet. On a host that already runs one, `podman compose -f deploy/compose.yaml down -v` deletes it; do that only if you mean to replace it.

1. Put back `deploy/secrets/` (the folder mode `700`, each file `0444`) and `deploy/.env`.
2. Start the database alone, and wait until its first-run set-up has finished:

   ```sh
   podman compose -f deploy/compose.yaml up -d --wait db
   ```

3. Load the dump. The new database already has an empty schema `auth`, which the dump creates again, so the command drops it first. Everything runs in one transaction, and any error undoes the whole load.

   ```sh
   podman compose -f deploy/compose.yaml exec -T db psql -U postgres -d aios -q -v ON_ERROR_STOP=1 --single-transaction -c 'drop schema auth' -f - < deploy/backups/aios-<date>.sql
   ```

4. Run `./deploy/up.sh`. It prints no token, because setup is part of the dump.
5. Run `./deploy/smoke.sh`. It prints `smoke ok`.

Checked here: a stack with one organization note, one team note and one personal note was dumped with the command above and restored into a new project with these steps. `smoke.sh` printed `smoke ok`. In Chromium, the owner signed in, unlocked the personal space with the passphrase and read the personal note. `/api/audit/verify` answered `{"ok":true,"count":9}`.

A dump does not carry the database's own privileges. `initdb/roles.sh` therefore revokes temporary tables from everyone when it creates the database, so a restored database refuses them to `aios_app` too. `smoke.sh` checks it.

## Client addresses

The app keys its per-address rate limits on `X-Real-IP`. Caddy sets that header to the address of the client it believes, and the app trusts it as sent.

Checks marked "in the machine's VM" ran as Linux inside the Podman machine (Fedora CoreOS 45, Podman 6.2.1, passt `0^20261002`), with an echo server that prints the address it sees. The client was a separate network namespace at `10.250.0.2`, joined to the VM by a veth pair. To the VM it is a host on another network, the way a remote client is.

**What the app sees by default.** With `TRUSTED_PROXIES` empty, Caddy believes only the connection it received. It ignores a client's own `X-Forwarded-For` and overwrites its `X-Real-IP` (checked here: a request sending `X-Forwarded-For: 192.0.2.1` and `X-Real-IP: 192.0.2.2` reached the app as the proxy's own address). `smoke.sh` checks this on every run.

That connection does not carry the client's address under rootless Podman:

- **Linux, rootless, bridge network** (what `compose.yaml` makes). Podman forwards published ports through `rootlessport`, which Podman's documentation calls "a userspace proxy that does not preserve client source IPs" (Podman 6.2.1, `--publish`). Checked in the machine's VM: the client at `10.250.0.2` was seen as `10.89.1.2`, the container's own address. Clients on the VM's loopback and on its own LAN address were seen the same way.
- **macOS, a Podman machine.** The machine's port forwarder, gvproxy, sits in front of the VM. Checked here with gvproxy 0.9.0: a client that connected to the Mac's LAN address reached the VM with that address, and a client on `127.0.0.1` reached it as `192.168.127.1`, the machine's gateway. Inside the VM, `rootlessport` then hides both, so this stack's Caddy saw its own container address for every client.
- **Windows, a Podman machine.** Not run here.

So by default every client shares one address. The per-address limits then act as limits for everyone. See **Sign-in limits**.

**Ways to get real addresses.**

- **Podman's pasta forwarder (Linux, and inside a Podman machine).** Set `rootless_port_forwarder="pasta"` under `[network]` in the `containers.conf` of the user that runs Podman. Inside a machine that is `~/.config/containers/containers.conf` of the user `core` (`podman machine ssh`). Podman 6.0 added it as experimental, and its documentation says it may change. Podman 6.1 added IPv6 source preservation. It needs a passt that ships `pesto` (inferred: Podman 6.0 and 6.1 release notes and the 6.2.1 `--publish` documentation).
  - Checked in the machine's VM, as a separate rootless user: the client at `10.250.0.2` was seen as `10.250.0.2`. Caddy with this `Caddyfile` in front of an echo server, both on a bridge network, set `X-Real-IP: 10.250.0.2` for that client.
  - Checked here, through gvproxy to that same Caddy: a client that connected to the Mac's LAN address got `X-Real-IP: 192.168.1.69`, its own address. A client on `127.0.0.1` got `192.168.127.1`, so every local client still shares one address.
  - It takes effect only when Podman creates the user's rootless network, that is, while none of that user's bridge containers runs. With containers running, a new one failed with `pesto failed: ... pasta.sock: No such file or directory` (checked in the machine's VM). Stop every rootless container of that user first, this stack and any other. Removing a container under a different forwarder than it started with also logged a `pesto` error (checked in the machine's VM).
  - Not run here: this stack's own `compose.yaml` under this setting.
- **Rootful Podman on Linux.** netavark forwards published ports in the kernel. Checked in the machine's VM with `sudo podman`: the client at `10.250.0.2` was seen as `10.250.0.2`. A client on the VM's own loopback was seen as the network's gateway, `10.89.0.1`. Through gvproxy from the Mac's LAN address, a rootful container in the VM saw `192.168.1.69`. A rootful Podman machine (`podman machine set --rootful`) was not run here.
- **`--network pasta`** without a bridge network also kept the client's address (checked in the machine's VM: `10.250.0.2`). This stack needs a bridge network so its services find each other by name.
- **Kubernetes.** A cluster has no Caddy, so `TRUSTED_PROXIES` does not apply there. The app reads the client's address itself with `CLIENT_IP_TRUSTED_PROXIES`, below. See [`KUBERNETES.md`, "The client's address"](KUBERNETES.md#6-the-clients-address).

**`TRUSTED_PROXIES`.** When another proxy or load balancer sits in front of Caddy, put its addresses in `deploy/.env`, separated by spaces:

```sh
TRUSTED_PROXIES=10.0.0.5 192.168.1.0/24 fd00::/8
```

- Caddy then reads the client's address from `X-Forwarded-For` from the right. It skips entries in `TRUSTED_PROXIES` and takes the first one that is not, so an entry a client wrote itself at the left is not believed (inferred: Caddy's `trusted_proxies_strict`). Checked here: an nginx in front, listed in `TRUSTED_PROXIES`, appended the client's address to the client's own `X-Forwarded-For: 192.0.2.1`. The app received the client's real address.
- Requests that come straight to Caddy from any other address are treated as before: their headers are ignored (checked here).
- Never list the address the port forwarder gives every client. Under rootless Podman that is Caddy's own container address, in the compose network's range. Any client could then choose its address by sending `X-Forwarded-For`. `smoke.sh` fails in that case (checked here with `TRUSTED_PROXIES=10.89.0.0/24`).
- `up.sh` accepts only IPv4 and IPv6 addresses and CIDR ranges, and refuses anything else before it starts the stack, Caddy's `private_ranges` included (checked). A `TRUSTED_PROXIES` set in the shell is ignored, as for `PUBLIC_URL` (checked).
- The app reads only `X-Real-IP`. The front proxy's `X-Forwarded-For` reaches the app as it was sent, client entries included (checked here), and nothing in the app reads it (inferred from the code).

**`CLIENT_IP_TRUSTED_PROXIES`.** This is the app's own setting, apart from Caddy's `TRUSTED_PROXIES`, for when no Caddy stands in front of the app, as in a cluster behind an ingress controller. Set `CLIENT_IP_HEADER=x-forwarded-for` and list the proxies, as addresses or CIDR ranges separated by commas or spaces. The app then reads `X-Forwarded-For` from the right, skips entries in the list, and keys its rate limits on the first one that is not (checked by `apps/server/src/auth/client-address.test.ts`). List every proxy in front of the last one, since the last proxy's own address is the connection's source and never in the header. A range must never cover clients or pods. A client inside it whose request carries no other address gets none (checked by `apps/server/src/auth/client-address.test.ts`) and shares one limit with every such client, Better Auth's `no-trusted-ip` key (inferred from Better Auth's rate limiter; the test sees its test-mode stand-in, `127.0.0.1`). A client inside it that writes its own `X-Forwarded-For` gets whatever address it wrote, since every hop to the right of that value is trusted (checked by `apps/server/src/auth/client-address.test.ts`, through the skipped trusted hop). An entry that is not an address or a range, or that Better Auth would not parse (an IPv6 zone such as `%eth0`, or a prefix above 32 on an IPv4-mapped address such as `::ffff:10.0.0.0`), stops the app at start, because Better Auth would otherwise drop it with only a warning. So does a range with prefix `/0`, such as `0.0.0.0/0` or `::/0`: it would trust every hop, and a client's own first entry would be believed (both checked by `packages/core/src/config/config.test.ts`; that every accepted test entry reaches Better Auth without a warning is checked by `apps/server/src/auth/client-address.test.ts`). Unset, the app reads one address from `CLIENT_IP_HEADER` as before, and a header holding two values gives no address (checked by `apps/server/src/auth/client-address.test.ts`).

**Testing from a second device.** A second device on the LAN was not run here. To check what a remote client looks like on a Mac, start three echo servers on the Mac:

```sh
podman run -d --rm --name lan-a -p 9751:80 docker.io/traefik/whoami:v1.11.0
podman run -d --rm --name lan-d --network pasta -p 9754:80 docker.io/traefik/whoami:v1.11.0
podman machine ssh sudo podman run -d --rm --name lan-c -p 9753:80 docker.io/traefik/whoami:v1.11.0
```

Then, from another computer on the same network, with the Mac's LAN address in place of `<mac>`:

```sh
curl -s http://<mac>:9751/ | grep RemoteAddr
curl -s http://<mac>:9754/ | grep RemoteAddr
curl -s http://<mac>:9753/ | grep RemoteAddr
```

- The first shows a `10.89.x.x` container address: rootless bridge networking hides the client, as on this Mac.
- The second and third should show the other computer's own address. That means gvproxy passes a remote LAN client's address through, as it did for the Mac's own LAN address, and the pasta forwarder or a rootful machine would give the app real addresses.
- If they show `192.168.127.1` instead, gvproxy hides remote clients, and no setting inside the machine can recover their addresses on macOS.
- If nothing answers, check the macOS firewall for `gvproxy`.

Afterwards, remove them and their image:

```sh
podman rm -f lan-a lan-d && podman rmi docker.io/traefik/whoami:v1.11.0
podman machine ssh 'sudo podman rm -f lan-c && sudo podman rmi docker.io/traefik/whoami:v1.11.0'
```

## If you put your own proxy in front

A proxy in front of this stack's Caddy is covered by `TRUSTED_PROXIES`. See **Client addresses**. That proxy must overwrite `X-Forwarded-Proto` with what it served, because Caddy passes a trusted proxy's value on (inferred: Caddy's `reverse_proxy` documentation).

A proxy that replaces Caddy must meet the rules Caddy here meets. On Kubernetes that proxy is the ingress controller: [`KUBERNETES.md`, "The client's address"](KUBERNETES.md#6-the-clients-address) says which of these were checked there.

- Serve HTTPS. The personal space refuses plain HTTP with `400 INSECURE_ORIGIN`, except on localhost.
- Set `X-Forwarded-Proto` and `X-Real-IP` (or the header named by `CLIENT_IP_HEADER`) yourself. Overwrite what the client sent. Never append to it: the app reads the first value of `X-Forwarded-Proto`, so an appended `https, http` counts as HTTPS (from review). Without a correct client address, every client shares one per-address rate limit.
- Keep the app reachable only through the proxy. The app trusts both headers as they arrive.
- Allow request bodies of at least 50 MiB on `/api/import`. nginx's default `client_max_body_size` is 1 MiB. Caddy documents no default limit, and a 49 MiB upload passed through this stack's proxy.
- Allow request bodies of at least 8 MiB on every other `/api/` path and on `/mcp`. A 1 MiB note can take six times that as JSON (read in `apps/server/src/http/app.ts`).
- Allow a read timeout of at least 120 seconds on `/api/import` and `/api/export`. Caddy has none by default (inferred: Caddy's documentation; from review: a 130-second answer passed). An export is a zip of up to about 50 MiB.
- With the assistant on, do not buffer or compress the response of `/api/assistant/chats/`, and allow more than 15 seconds between two reads from the app. See **A proxy and the answer stream**.
- Log no request body for `/api/personal`, `/api/notes`, `/api/search`, `/api/import`, `/api/export` and `/mcp`. A connected app's requests to `/mcp` carry note text and search terms too. Search terms travel in the body of `POST /api/search` and can be personal text. This Caddy writes no access log at all. The app's own log holds the method, path, status and duration of each request, with no query string, body or header.
- Keep PostgreSQL's statement logging off (`log_statement`, `log_min_duration_statement`). Search terms reach the database as query parameters (inferred).

## The assistant (not finished)

The first five of phase 5's six plans are built. A member opens **Assistant** in the web UI, or in the desktop app connected to this server, and asks a question. A Claude model that runs in an OpenShell sandbox of their own answers. The model can list, read and search the organization's notes and that member's teams' notes. It can create and change those notes too, and each such write waits for the member to approve it on the page. With `ASSISTANT_PERSONAL_NOTES` on, it can read and write the member's personal notes once the member has agreed to a notice. It can run the skills an owner has put in use. See **Skills**. An administrator can give each person a monthly dollar limit. See **Spending limits**.

- **The page.** The navigation shows **Assistant** when the assistant is on (checked here: `a person asks about an organization note and the answer names it` and `with the assistant off there is no Assistant entry` in `apps/web/e2e/assistant.spec.ts`, in Chromium, on PGlite and PostgreSQL). In the desktop app the page works in connect mode, and standalone mode has no entry (checked here: `apps/desktop/e2e/assistant.spec.ts`, on macOS, unpackaged). Firefox, Safari and a screen reader were not run.
- **The routes.** `GET /api/assistant` answers `{ "available", "personalNotes", "told", "notice", "idleSeconds", "skills", "budget" }`, where `skills` lists the skills this person is offered and `budget` holds their month, spending and limit. The stream also carries a `skill` event when the model starts one. `POST /api/assistant/turns` takes `{ "prompt", "chat"?, "personal"? }`, starts the answer and answers `{ "chat" }` at once. `GET /api/assistant/chats/<id>/events?after=<n>` sends that conversation's events as server-sent events from sequence number `n` (`prompt`, `text`, `tool`, `approval`, `settled`, `extended`, `done`, `error`, and one `ready` when the reader has caught up). `GET /api/assistant/chats` lists the caller's conversations and `DELETE /api/assistant/chats/<id>` ends one. `DELETE /api/assistant/run` stops the answer under way. `POST /api/assistant/approvals/<id>` takes `{ "allow" }`, and `POST /api/assistant/approvals/<id>/more` gives a waiting approval its time again, once. `POST /api/assistant/notice` records that the caller agreed to the notice. `DELETE /api/assistant/session` stops the caller's sandbox. (Checked here: `apps/server/src/http/routes/assistant.test.ts`.)
- **An answer does not belong to a connection.** It goes on when the page that asked is closed or reloaded, and any window of the same person can read it from the start (checked here: `a reader that drops does not end the run` and `two readers of one chat get the same events` in `assistant.test.ts`, and `a reload in the middle of an answer shows the answer` in `apps/web/e2e/assistant.spec.ts`). It ends at its time limit, at 20 steps of the model, on **Stop**, and when the person loses access.
- It is off unless `ASSISTANT_OPENSHELL_URL` is set. Off, the routes answer `404` to a member. (Checked here: `assistant.test.ts`.)
- You run the OpenShell gateway yourself. Installing it, the gateway in the Helm chart, the Mac standalone install, Bedrock, Vertex and Foundry are a later plan. The chart takes the plain settings under `env` and the two keys from a Secret, behind `assistant.meter.enabled`. See [`KUBERNETES.md`, "The assistant's meter"](KUBERNETES.md#the-assistants-meter).
- Not run: this stack with the assistant on, the routes through any proxy, a packaged desktop build, and a real model. A cluster with the assistant on ran once, in the kind trial of 2026-12-25 (`docs/superpowers/research/phase-5/deployment.md`). Every test fakes the model, because there is no credential to run a real one with. The browser tests run the server's test entry point, which starts each sandbox as a local process, not through OpenShell.

**Conversations are forgotten.** A conversation is kept in the server's memory, on the person's sandbox, and nowhere else. Nothing of it is written to the database or a backup (the owner's decision of 2026-12-04; read in `apps/server/src/assistant/chats.ts` and `pool.ts`). It is forgotten:

- after `ASSISTANT_IDLE_SECONDS` with no message from that person,
- when `ASSISTANT_MAX_SANDBOXES` are in use and another person asks, which stops the longest-idle one,
- when the app restarts,
- when the person's role or teams change, their password is reset, or they are removed,
- when they lock their personal space and the conversation has read personal notes.

(Checked here: `dropping the person's sandbox removes their chats and ends a waiting follower`, `a change of access removes the person's chats` and `locking the space ends a marked run and removes the chat` in `apps/server/src/assistant/chats.test.ts`. The idle stop, the limit and a removal are checked by `pool.test.ts` as stops of the sandbox, and a stopped sandbox is the first of those three tests' case. A password reset takes the removal's path (read in `apps/server/src/auth/auth.ts`). A restart is read in `pool.ts`, not run.) The page says how long the idle time is, and a person can save an answer as a personal note of their own.

To keep conversations longer, raise `ASSISTANT_IDLE_SECONDS`, and raise `ASSISTANT_MAX_SANDBOXES` so that a busy hour does not stop idle sandboxes early. Each sandbox that is kept costs memory on the gateway's host. OpenShell's VM driver gives each one a fixed 2 GiB (from the design, "Open and unverified", not measured here), so 16 sandboxes are about 32 GiB there. The Docker driver's use per sandbox is not measured. A person has at most 20 conversations, and one that holds 2 MiB of events takes no further question (checked here: `a twenty-first chat removes the least recently used idle one` and `a chat at its size limit takes no further turn` in `chats.test.ts`). The server's own memory for these is not measured.

**A proxy and the answer stream.** The page reads an answer from `GET /api/assistant/chats/<id>/events`, a `text/event-stream` response that stays open while the answer runs. While it is open the server sends a comment line, `: keep-alive`, every 15 seconds (checked here: `a waiting chat's reader gets a keep-alive line` in `assistant.test.ts`). A proxy that holds the response back until it ends shows the person nothing until the answer is over. A proxy that cuts the response does not end the answer. The answer goes on, and the page reads again from the last event it saw, four times with waits of 1, 2, 4 and 8 seconds (checked here: `the page follows again after a lost connection` in `apps/web/e2e/assistant.spec.ts`, with the request aborted in the browser, not by a proxy). None of this was run through a proxy. What follows is read from each configuration and each proxy's documentation on 2026-12-05.

- **This stack's Caddy** needs no setting (inferred, not run). `deploy/Caddyfile` sets no `flush_interval`, no transport timeout and no response buffer, and no `encode` (read there). Caddy's `reverse_proxy` documentation says a response with `Content-Type: text/event-stream` is flushed to the client at once whatever `flush_interval` says, and that the transport's `read_timeout` has no default. The server sends that content type (checked here: `assistant.test.ts`).
- **The chart's Ingress** sets no buffering and no timeout of its own. It passes your `ingress.annotations` to your controller, so the controller's defaults apply (read in `deploy/chart/templates/ingress.yaml` and `values.yaml`).
  - Traefik, the controller the chart's test uses: its documentation gives the entry point a `writeTimeout` of 0, which is no limit, and buffers a response only where a Buffering middleware is attached. The chart attaches none. So no setting is needed (inferred from Traefik's v3.8 documentation, not run).
  - ingress-nginx: its documentation says response buffering is off unless the `proxy-buffering` annotation turns it on. Leave it off. Its read timeout is a setting of the controller's ConfigMap, and nginx's own default is 60 seconds between two reads, which the 15-second line stays under (inferred from both projects' documentation, not run).
- **A plain nginx** in place of Caddy buffers responses by default (`proxy_buffering on`, from nginx's documentation). The answer stream sends `X-Accel-Buffering: no`, and nginx's documentation says that header turns buffering off for the one response, so `proxy_buffering off` is no longer needed for `/api/assistant/chats/` (the header is checked here by the test `the stream asks a proxy not to buffer it` in `apps/server/src/http/routes/assistant.test.ts`; that nginx honours it is from nginx's proxy module page, read on 2026-12-05 and recorded in `docs/superpowers/research/phase-5/chat.md`, not run). Do not set `proxy_ignore_headers X-Accel-Buffering`, which would undo it.
- **Any proxy.** The rule under **If you put your own proxy in front** applies: no buffering or compression, and more than 15 seconds between two reads. A load balancer or content delivery network in front has an idle limit of its own, and the same rule applies to it.

| Variable                                  | Default     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ASSISTANT_OPENSHELL_URL`                 | none        | The OpenShell gateway. `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`. Unset turns the assistant off, and no other `ASSISTANT_*` variable is read.                                                                                                                                                                                                                                                     |
| `ASSISTANT_OPENSHELL_CA`, `_CERT`, `_KEY` | none        | Paths to three PEM files: the gateway's certificate authority, and the client certificate and key the server presents. Each is a path, not the text. All three or none.                                                                                                                                                                                                                                           |
| `ASSISTANT_IMAGE`                         | none        | The sandbox image. Required. It must carry a tag or a digest, and the tag `latest` is refused.                                                                                                                                                                                                                                                                                                                    |
| `ASSISTANT_MODEL`                         | none        | The model's name. Required.                                                                                                                                                                                                                                                                                                                                                                                       |
| `ASSISTANT_MODEL_BASE_URL`                | none        | The meter's upstream: where the meter sends each model request, with the organization's key. An `https` address with no path or query, for your own Anthropic-compatible gateway. Unset means Anthropic's API. The sandbox never reaches it: it reaches the meter.                                                                                                                                                |
| `ASSISTANT_IDLE_SECONDS`                  | `600`       | Idle time, 60 to 86,400 seconds, before a person's sandbox is stopped. Their conversations are forgotten with it, and the page tells them this time. Raise it to keep conversations longer. See **Conversations are forgotten**.                                                                                                                                                                                  |
| `ASSISTANT_MAX_SANDBOXES`                 | `4`         | Sandboxes at once, 1 to 64. At the limit the longest-idle one is stopped to make room, and its person's conversations are forgotten. With every one busy, a new person gets `503`. Each one kept costs memory on the gateway's host, about 2 GiB on the VM driver.                                                                                                                                                |
| `ASSISTANT_TURN_SECONDS`                  | `300`       | The longest one answer may take, 30 to 3,600 seconds.                                                                                                                                                                                                                                                                                                                                                             |
| `ASSISTANT_PERSONAL_NOTES`                | `false`     | Lets the assistant read and write a person's personal notes. The skills `grill-me` and `onboard` are offered to nobody without it. With it `true` the server refuses to start unless `ASSISTANT_MODEL_OPERATOR` is set. A person's notes are read only after that person has agreed to the notice, and only in a question for which they ticked **Use my personal notes**. See **Personal notes and the notice**. |
| `ASSISTANT_MODEL_OPERATOR`                | none        | Who runs the model, as one line of 1 to 200 characters with no control character, such as `Anthropic, under our agreement`. Required when `ASSISTANT_PERSONAL_NOTES` is `true`. It and the model's host make the notice a person agrees to before the assistant reads their personal notes, and a change to either asks them again (checked here: `packages/core/src/notice/notice.test.ts`).                     |
| `ASSISTANT_APPROVAL_SECONDS`              | `300`       | The longest the assistant waits for a person to approve a change to a note, 30 to 3,600 seconds. The person can press **More time** once for each change, which starts this time again.                                                                                                                                                                                                                           |
| `ASSISTANT_METER_URL`                     | none        | The meter's address as a sandbox reaches it, an origin with no path or query. Required. `https` anywhere. `http` only on `localhost`, `127.0.0.1` or `[::1]`, or as `http://host.openshell.internal:<port>` when `ASSISTANT_OPENSHELL_URL` is itself local. Every turn's `ANTHROPIC_BASE_URL`. The server puts its host and port in the OpenShell profile. See **TLS for the meter**.                             |
| `ASSISTANT_METER_HOST`                    | `127.0.0.1` | The address the meter binds. Set it to the address the sandboxes reach, or `0.0.0.0`, only where nothing else can reach that port.                                                                                                                                                                                                                                                                                |
| `ASSISTANT_METER_PORT`                    | `8788`      | The meter's port, 1 to 65,535.                                                                                                                                                                                                                                                                                                                                                                                    |
| `ASSISTANT_METER_TLS_CERT`, `_TLS_KEY`    | none        | Paths to the PEM certificate and key the meter serves `https` with. Both or neither. Neither means plain `http`.                                                                                                                                                                                                                                                                                                  |
| `ASSISTANT_MODEL_KEY`                     | none        | The organization's model key. Required. The meter puts it on each request it sends upstream. Use `ASSISTANT_MODEL_KEY_FILE`. No control character, and no space at either end.                                                                                                                                                                                                                                    |
| `ASSISTANT_METER_KEY`                     | none        | The meter's access key, at least 32 characters. Required. OpenShell's provider holds the same value and puts it in `x-api-key`. The meter refuses any other. Use `ASSISTANT_METER_KEY_FILE`.                                                                                                                                                                                                                      |

(Read in `packages/core/src/config/assistant.ts`; checked by `packages/core/src/config/assistant.test.ts`. The idle stop and the limit are checked by `apps/server/src/assistant/pool.test.ts`. Each variable also takes a `_FILE` form, as **Configuration** says: read in `packages/core/src/config/env.ts`.)

**Skills.** A skill is a set of instructions the assistant follows for everyone it is offered to. Three come with the server, written for the assistant's note tools and adapted from the kit's `grill-me` and `onboard` (read in `packages/skills/assistant/`):

| Skill                  | Offered to                         | Needs `ASSISTANT_PERSONAL_NOTES` |
| ---------------------- | ---------------------------------- | -------------------------------- |
| `grill-me`             | everyone                           | yes                              |
| `onboard`              | everyone                           | yes                              |
| `onboard-organization` | owners, administrators and editors | no                               |

- **They are in use from the first start,** with no approval (the owner's decision of 2026-12-05). An owner can stop one, or approve a changed version of it.
- **Both first skills need personal notes.** With `ASSISTANT_PERSONAL_NOTES` unset, `grill-me` and `onboard` are offered to nobody, and the Skills page says so beside each. With it on, a person gets them only in a question for which they ticked **Use my personal notes** (checked here: `a personal skill is not offered without personal notes, and is with them` in `apps/server/src/assistant/skills.test.ts`, and `with the personal box unticked, grill-me is held back and the page says how to get it` in `apps/web/e2e/assistant.spec.ts`).
- **The Skills page.** Owners, administrators and editors see **Skills** in the navigation while the assistant is on. They can send a new skill or a new version of one. A member sees no entry and gets `404` from the routes (checked here: `a member, a person who is not a member and a signed-out person get no skills route` in `apps/server/src/http/routes/skills.test.ts`, and `a member is not offered onboard-organization` in `assistant.spec.ts`).
- **Only an owner decides.** A version waits until an owner approves it or turns it down. An owner's own version needs the same second step and no second person. The owner sees the text against the version in use, with each hidden character, tab and gap marked, and whether the version uses personal notes and who it is offered to. Approving, turning down and stopping ask for a session read from the database, so a signed-out or removed owner is refused at once. They do not ask the owner to sign in again. The database refuses the same change made around the code (checked here: `only an owner approves` and `the database refuses the same change made around the code` in `packages/core/src/skills/skills.test.ts`, `approve needs a fresh session` and `the review shows hidden characters marked, against the version in use` in `routes/skills.test.ts`, and `a skill an editor sends does not load until an owner approves it` in `assistant.spec.ts`).
- **A stop or a new version ends conversations.** When an owner stops a skill or puts another version in use, every conversation that loaded the old text is forgotten, and an answer being written that could use it is stopped. The person sees "This answer was stopped." or the forgotten conversation's sentence, with no word about the skill (checked here: `a stop reaches the people who loaded the skill` in `routes/skills.test.ts` and `an owner stops a skill, and the chat no longer names it` in `assistant.spec.ts`). A run that was cut short, and a question a person typed that begins with `/`, count as having loaded every skill that run was given, so a decision can end a conversation that never used the skill (read in `apps/server/src/assistant/pool.ts` and `turn.ts`).
- **Limits.** A name is lower-case letters, digits and hyphens, at most 64 characters. A description is one line of at most 1,024 characters. A text is at most 64 KB. One author may have five versions waiting. A server has at most 50 skills in use. A version cannot be deleted (checked here: `each refusal names its field` in `routes/skills.test.ts`).
- **What reaches the sandbox.** At the start of every turn the server writes the skills that person is offered into their sandbox, as one folder it composes itself, and removes what was there. The turn gets the `Skill` tool and no shell, file or fetch tool. A skill, a setting, a hook or an MCP server that something wrote into the sandbox does not load (checked here: `nothing in the folder but its skills runs or is offered` and `a skill the server did not place does not load` in `apps/server/src/assistant/turn.test.ts`, with a local process, and `nothing written under the sandbox's home or into the placed folder loads` in `apps/server/src/assistant/openshell.sandbox.ts`, on a real sandbox on the VM driver).
- **The audit log.** Sending, approving, turning down and stopping a skill each write a row, and so does each skill the model starts. A row holds the name, the version and the SHA-256 of the exact file the server writes, and never the text (checked here: `an owner approves, and the audit row names the author, the approver and the text's hash` and `no skill text is in a log line or an audit row` in `routes/skills.test.ts`).
- **Not run:** a real model. No test shows that a model picks a skill from its description or follows its text. Run each of the three once with a real credential before you rely on them. Also not run: this stack with skills on, and more than one app process. The chart placed a skill once, in the kind trial of 2026-12-25 (`docs/superpowers/research/phase-5/deployment.md`), and no model used it. A stop reaches only the sandboxes of the process that took the request.

**The network record.** The server reads each sandbox's own OpenShell log while the sandbox lives, and writes what the log shows about network requests to the audit log as `assistant.network` rows.

- **What a row holds.** Each destination a request went to: a host, a port and, for an HTTP request, the path without its query, with counts of allowed and refused. Every allowed destination is kept. At most 50 that were only refused are kept, and `more` says one was left out. `lost` says lines are missing, or may be: the gateway dropped some, it restarted, the log was cut before its first line, the sandbox is gone from the gateway, or the sandbox was stopped while its log could not be read (checked here: `log yields the supervisor's network lines and nothing else`, `a watch on a restarted gateway starts over and says lines were lost`, `a watch cut before its first line says lines may be lost`, `a watch on a sandbox that is gone ends` and `an abort while no watch is open ends the log at once, and says lines may be lost` in `apps/server/src/assistant/openshell.test.ts`). `unparsed` counts decision lines the server could not read. One is an HTTP request the log names no address for, such as one with a refused credential (from `decisions-provider.md`, section 2.5). Another is a request from a program whose path has a space, since such a path could name a false host (checked here: `reads each line form`, `a program's path cannot name another destination` and `a decision it cannot read is counted, not dropped` in `apps/server/src/assistant/network.test.ts`. A real program with such a path was not run).
- **When a row is written.** One at the end of an answer and one when the sandbox stops, each with what arrived since the last. Lines arrive about four seconds after their request (measured once, on the VM driver). So the row at an answer's end usually misses that answer's last requests, and the next row holds them. The record is for each sandbox between two writes, not for each answer (checked here: `a turn's end writes what the log showed by then, and a second turn with nothing new writes no row` in `apps/server/src/assistant/pool.test.ts`).
- **A stop waits up to five seconds.** Before it deletes a live sandbox the server waits for the log: five seconds when an answer was running, and otherwise what is left of five seconds since the last answer ended. The answer and the conversations end at once. A person's next question after a stop waits for it too (checked here: `a stop waits for the log, then writes the last row and stops the sandbox` and `an idle sandbox waits only for what is left of five seconds since its last turn` in `pool.test.ts`).
- **Who reads it.** Owners and administrators, through `GET /api/audit`. The row holds no team id, and the audit table's row policy shows a team's members only rows that carry one (read in `packages/core/src/audit/audit.ts`. Not checked by a test that reads this row as a member). The audit page shows that a row exists and whose it is, not its destinations. The server's own log line for the row leaves the destinations out (checked here: `a network row's log line leaves out its data, and the stored row keeps it` in `packages/core/src/audit/audit.test.ts`).
- **What a real sandbox showed.** With the assistant's own settings, Claude Code asked the model's host for `/v1/messages` and nothing else, and a process inside the sandbox could not write a line the record takes (run on 2026-12-05 on the VM driver, twice: `a turn asks the model's host for its messages and nothing else` and `a process in the sandbox cannot write a line the record takes` in `openshell.sandbox.ts`). The model's host was a fake on the same machine. Both also passed on kind in CI, OpenShell 0.1.14 on Kubernetes 1.35.8 and 1.37.0, job `assistant` of `kubernetes.yml`, run 51830676664 (log read).
- **The meter's host, not the model's.** The row is read from the sandbox's own log, and the sandbox sends model requests to the meter. So a row names the meter's host and port, not the model's (read in `writeNet`, `apps/server/src/assistant/pool.ts`). `a turn asks the model's host for its messages and nothing else` in `openshell.sandbox.ts` checks the row names the meter's port, and passed on 2026-12-06 on the VM driver, on the Mac (from Task 10's report), and on 2026-12-25 on kind in CI, OpenShell 0.1.14 on Kubernetes 1.35.8 and 1.37.0, job `assistant` of `kubernetes.yml`, run 51830676664 (log read).
- **Its limits.** A server that crashes loses the lines it had not written. A line refused at DNS has no port. If OpenShell changes the wording of its log, the record counts lines as `unparsed`. On the Kubernetes driver one turn's two lines were read, in the kind trial. A sandbox that lives for hours was not run. A question asked before OpenShell's supervisor has reconnected to the restarted gateway waits for it, up to 90 seconds: see **On your gateway**.
- **When the gateway goes away.** The server tries to read the log again every 5 seconds until the sandbox is gone or stopped. On the same gateway it goes on after the last line it read, and counts none twice. A restarted gateway holds none of the earlier lines. The next row then has `lost`, and later rows do not. The same happens when the gateway has dropped that last line meanwhile: it keeps 2,000 for each sandbox (from `docs/superpowers/research/phase-5/leak-rules.md`. That it then refuses to go on is read in its client's `watchLogs`, version 0.1.14. Neither was run). When a question finds that the connection no longer answers and the server connects again, the log moves to the new connection. (Checked here: `a watch cut on the same gateway goes on after its last line`, `a watch on a connection that ready replaced goes on after its last line on the new one` and `a watch on a restarted gateway starts over and says lines were lost` in `openshell.test.ts`, and `a record that lost lines goes on` in `pool.test.ts`. Against a stand-in gateway, by hand on 2026-12-25, OpenShell's own client did both steps of a restart. The server also went on after a gRPC 14 and after a connection that went silent, and gave `lost` for a sandbox stopped in the outage. A restart of a real gateway was not run.) The server's log gets one line for each sandbox in each outage, `assistant: network log cut: <why>; trying again every 5 seconds`. There `<why>` is `ended`, `reach` or `refused`, with the gRPC code when there is one, and never the gateway's own text. `refused (gRPC 13)` can also mean that the connection closed (seen in a review's run against a stand-in gateway). `reach (gRPC 1)` is also what a move to a new connection gives. A second cut before any new log line arrives counts as the same outage (checked here: `a long outage is one log line, and a new connection only after no answer`. The second cut is read in `openshell.ts`).
- **A gateway address that accepts and never answers costs connections.** Each try there takes 30 seconds and a 5 second pause, and leaves its connection open: about 1.7 a minute for one sandbox, and 110 for 64 (worked out from the two times. In a review's run, 40 of 40 given-up clients stayed open). The tries end when the sandbox is stopped, and the idle limit does that during an outage too: it looks only at the time since the person's last answer. So a sandbox nobody uses leaves about 17 with the default `ASSISTANT_IDLE_SECONDS` of 600 (read in `sweep` and `drop`, `apps/server/src/assistant/pool.ts`. The idle stop is checked by `an idle sandbox is stopped by sweep after idleSeconds, and not before`, with no outage). A stop does not close the connections already left. They end when the other side closes them or the server's process ends. An address that refuses at once does not wait those 30 seconds.
- **What `lost` can miss.** A connection that goes silent without closing looks like a log with nothing new. The person's next question finds it, and the log goes on from its last line. A sandbox stopped before that gets a last row without `lost`, and the server's log has no line about it (read in `openshell.ts`, not run).

**Personal notes and the notice.** With `ASSISTANT_PERSONAL_NOTES=true`, a person's private text goes to the model's endpoint, and to the gateway `ASSISTANT_MODEL_BASE_URL` names if one is set (from the design). A model named Fable or Mythos 5.x keeps it at the provider for 30 days (from `docs/superpowers/research/phase-5/leak-rules.md`). Before you turn it on:

- Write `ASSISTANT_MODEL_OPERATOR`, one line that names who runs the model and under what agreement. The notice shows it to each person as you wrote it, after "Your organization says:". The server refuses to start with personal notes on and this line missing, empty, over 200 characters or holding a line break (checked here: `packages/core/src/config/assistant.test.ts`; an empty line is not a case of that test).
- The notice also names the host the server sends text to: the host of `ASSISTANT_MODEL_BASE_URL`, with its port if it has one, or `api.anthropic.com`. It always says that whoever receives the text may keep it (checked here: `the notice's host is a host and nothing more` in `apps/server/src/http/routes/assistant.test.ts` and `apps/web/src/assistant/Notice.test.tsx`). It does not name the OpenShell gateway or the model (by design: the chat plan's call 8).
- A turn gets the personal tools only when the person ticked the switch for it, the request came over HTTPS or to localhost, and the server holds a record that this person agreed to the notice for the host and the line set today (checked here: `a turn that asks for personal notes gets none until the person was told` and `over plain HTTP from another host, personal is ignored` in `assistant.test.ts`, and `the assistant reads a personal note only after the person agrees` in `apps/web/e2e/assistant.spec.ts`).
- A change to the host or to the line asks every person again (checked here: `a changed model base URL asks again` in `assistant.test.ts`). A change to `ASSISTANT_MODEL` alone does not (checked here: `packages/core/src/notice/notice.test.ts`).
- Agreeing writes one `assistant.notice` audit row with the host and the line the person was shown (checked here: `agreeing writes one audit row with what was shown`). The record is one row for each person in `app.assistant_notices`, added by migration `0011_assistant_notice`, and a purge deletes it (checked here: `notice.test.ts`). The migration ran once against a PostgreSQL database that held a personal note, and the note read the same afterwards (from the build's report, 2026-12-05, not run again here).
- A person cannot withdraw. The switch is off each time the page loads, so nothing is read unless they tick it that time (by design: the chat plan's call 9).

A turn's clock stops while it waits for an approval. One answer can therefore take `ASSISTANT_TURN_SECONDS` plus `ASSISTANT_APPROVAL_SECONDS` for each change it asks about, twice that for a change the person gave more time, and the member's one slot stays busy for all of it (checked here: `a turn that waits past its own deadline for an approval still finishes` in `apps/server/src/assistant/turn.test.ts` and `an approval can be given more time once` in `chats.test.ts`). With the defaults, an answer nobody watches that asks about 20 changes holds a sandbox for about 100 minutes, and for about 200 if each change is given more time (calculated from the limits, not run).

**The model credential.** It must be an Anthropic Console API key or a cloud provider's. A proxy backed by subscription-plan logins may not serve a deployment's users, by Anthropic's terms (the owner's decision of 2026-12-04; the source is in `docs/superpowers/research/phase-5/model-and-mocks.md`). The server holds it, as `ASSISTANT_MODEL_KEY` or the file `ASSISTANT_MODEL_KEY_FILE` names, and only the meter uses it (read in `packages/core/src/config/assistant.ts` and `apps/server/src/assistant/meter.ts`). OpenShell holds a second key, the meter's access key, which is worth nothing outside the meter. `ASSISTANT_MODEL_BASE_URL` may point at an organization's own Anthropic-compatible gateway, and the meter then sends there.

**The meter.** A sandbox never talks to the model. Its `claude` sends each model request to the meter, a second listener in the server process on `ASSISTANT_METER_PORT`. OpenShell puts the meter's access key on the request, and the server adds a token for the turn. The meter checks both, checks the person's spending limit, and sends the request on with the organization's key. It records what each answer cost when the answer ends (read in `apps/server/src/assistant/meter.ts`; checked by `the model gets the organization's key and only the listed headers` and `a finished answer's tokens are recorded for the person and the run, at the price of the model the answer names` in `apps/server/src/assistant/meter.test.ts`).

**On your gateway.** The server's SDK is pinned to OpenShell 0.1.14, and CI runs that gateway on Kubernetes. `generate-certs` below ran on 0.1.11.

1. Build the sandbox image and put it where your gateway's driver reads images: `docker build -t aios-assistant:<tag> deploy/assistant`. Set `ASSISTANT_IMAGE` to that name and tag. `deploy/assistant/Dockerfile` pins the image's Claude Code to the version the server's Agent SDK expects (checked here: `the sandbox image installs the Agent SDK's own Claude Code` in `packages/core/src/repo-rules.test.ts`). Its user `sandbox` is uid 1001 (read in the same Dockerfile).
2. Give the server the gateway's address and, with mutual TLS sign-in on, the three PEM paths. `openshell-gateway generate-certs --output-dir <dir>` writes them as `<dir>/ca.crt`, `<dir>/client/tls.crt` and `<dir>/client/tls.key`. It also writes copies of the client certificate and key to `~/.config/openshell/gateways/openshell/mtls/` without saying so. Guard both places.

There is nothing to register by hand, as long as OpenID Connect is off on the gateway. Only then does an ordinary client certificate, the server's, have the platform administrator's permission that registering needs (read in OpenShell's source at `v0.1.14`, `auth/workspace_authz.rs` and `proto/openshell.proto`, as `docs/superpowers/research/phase-5/deployment-reports/decisions-provider.md`, section 1, records; not run with it on). The server makes its own provider on the gateway, from the host and port of `ASSISTANT_METER_URL` and the value of `ASSISTANT_METER_KEY`. OpenShell never gets the model key. (Checked here: `the first registration imports and creates` and `the endpoint is the meter's exact host, with rest, read-write and enforce, for the real claude path alone` in `apps/server/src/assistant/provider.test.ts`. The kind job runs it against a real gateway: `apps/server/src/assistant/openshell.sandbox.ts`.)

Known about the gateway, from the runs recorded in `docs/superpowers/research/phase-5/session-core.md` unless a line names another source:

- A gateway on the VM driver with TLS on does not start until `guest_tls_ca` is set under `[openshell.gateway]`.
- The gateway answers its health check without a certificate. A wrong certificate does not stop the server. It shows in the log at start-up, as `assistant: the gateway is not ready: <why>; the next question tries again`, and at each question, as an answer that ends with "The assistant could not start" (read in `apps/server/src/assistant/openshell.ts`, not run against a real gateway). The server reads the certificate files again for each new sandbox, so a renewed certificate needs no restart. A missing file still stops the server at start-up. (Checked here: `each start connects again with the files as they are now` and `a missing certificate file still stops the server` in `apps/server/src/assistant/openshell.test.ts`.)
- The server limits these calls to the gateway, so one that accepts a connection and never answers cannot hold them: 10 seconds for each of the up to five calls of a registration, 30 to list the sandboxes a crash left, to delete one or to attach its provider, 60 to create one, 5 for the first try of the check before each turn and up to 30 for each later one, 35 to place the skills. Its three waits have limits too: 60 seconds for an old sandbox to go, 600 for a new one to be ready, 60 for its provider. 30 is also the limit for asking after a sandbox each time before its network log is read. Two calls have no limit of their own. A turn's command ends with the turn (`ASSISTANT_TURN_SECONDS`). The reading of the network log ends when the sandbox is stopped, so a gateway that goes silent without closing the connection stops the record unnoticed until the person's next question. (Checked here for the limited calls, with shorter limits: `a gateway that accepts and never answers ends start, stop and place` in the same file. The one before a log: `a gateway that stays silent is given up for a new connection after 30 seconds`. The rest is read in `openshell.ts` and `pool.ts`.)
- A question asked while the gateway restarts is answered late, in the same conversation. Before each turn the server runs `true` in the person's sandbox, on the connection it already has. When the gateway does not answer, or says the sandbox is not ready, the server connects again and tries each second, for up to 90 seconds. Meanwhile the page says "The assistant is getting ready.", Stop works, and the turn's own time has not begun. If the sandbox is gone, or not back in 90 seconds, the answer ends with "The assistant could not start", the conversations are gone, and the log gets `assistant: sandbox not ready: <why>`. There `<why>` is `reach` when no answer came in time, when the sandbox was still not ready as the time ran out, or when the gateway answered that it could not reach the sandbox (gRPC 4 or 14). It is `refused` for any other answer. The gRPC code follows when there is one. An answer already under way when the gateway goes ends with an error, and the conversation stays. If the gateway goes in the moment between that check and the start of `claude`, the conversation is lost (both read in `pool.ts` and `turn.ts`). (Checked here: the test group `ready` in the same file, and `a gateway that comes back keeps the conversation, with a skill`, `a stop while waiting for the gateway ends as STOPPED, and keeps the sandbox` and `the idle clock, the turn's own time and a changed skill leave a turn that waits for the gateway` in `pool.test.ts`. The page's words are read in `apps/web/src/copy.ts`. A restart of a real gateway was not run.)
- A stop tries to delete the sandbox again each second, for up to 90 seconds, so that a gateway's restart leaves none behind. That covers only a stop the server began. A crash is covered by the next line. A question the person asks meanwhile waits for it. If the gateway is still away, the log gets `assistant: sandbox stop failed at delete`, and the sandbox stays on the gateway until that person's next one starts or the server does. A start that is stopped tries for 90 seconds too, counted from the stop, and always has time for one call. It then writes `assistant: sandbox of a stopped start not deleted`. A failed start tries only once to delete its sandbox, and writes `assistant: sandbox of a failed start not deleted` when it cannot. None of these lines holds the gateway's own text. (Checked here: `a stop keeps trying until the gateway is back, each time on a new connection`, `a stop gives up after 90 seconds, with SandboxError and none of the gateway's text`, `a sandbox it cannot delete in 90 seconds is logged, and not as a failed start`, `a slow create takes its time from the 90 seconds, as a shutdown has 125` and `a failed create also deletes, and a failed cleanup still rejects with SandboxError` in the same file.) A server that shuts down while the gateway is away therefore takes about 90 seconds (measured against a closed port and a silent listener), inside its own limit of 125 and the 130 that the chart and `compose.yaml` allow.
- A server that crashes stops nothing. The next one deletes what it left: once, when it starts and before its first sandbox, it lists the sandboxes with the label `aios-deployment=<14 hex characters made from PUBLIC_URL>` and deletes them all at once. It never does so again, so it cannot delete a sandbox of its own. If it cannot list them, no sandbox starts, and the next question tries again. The log then says why in the words below: `list` when the gateway refused, `reach` when no answer came. Every question asked meanwhile waits: up to 30 seconds for each page of 1,000 names, then up to 90 seconds for the deletes. A delete that fails is tried again each second in those 90 seconds. After that the log gets `assistant: sandbox of an earlier server not deleted`, the assistant starts without it, and that sandbox stays until its person's next question or the server's next start. The list can miss a sandbox whose create was still on its way when the server crashed. The same two things remove that one: its person's next question deletes it by name, and the server's next start lists it (read in `openshell.ts`, not run). (Checked here: `leftovers with this deployment's label go, and another's stay`, `the sweep runs once, before the first sandbox, and never after`, `a sweep that failed fails the start, and the next start sweeps` and `leftovers that cannot be deleted are tried together for 90 seconds, then logged, and stop nobody` in the same file. The kind job runs it against a real gateway: `a crashed deployment's sandboxes go, and another deployment's stay` in `openshell.sandbox.ts`. Its crash is a sandbox nobody stopped, not a killed server.)
- The first sandbox on a machine waits for the image to be pulled, for up to 10 minutes (checked here: `a start waits ten minutes for a first pull` in `openshell.test.ts`. How long a real pull takes was not measured). The turn's own time has not begun (read in `apps/server/src/assistant/pool.ts`). Put the image on each machine first and nobody waits for the pull. A sandbox no machine has room for also fails only after those 10 minutes (both inferred, not run). A person who presses Stop meanwhile ends the start. The server deletes the half-made sandbox and logs no failed start. If it cannot delete it, the log gets `assistant: sandbox of a stopped start not deleted`. Then the person can ask again in the same conversation, and the place in `ASSISTANT_MAX_SANDBOXES` is free. (Checked here: the test group `a stopped start` in `openshell.test.ts`, and `a run stopped while its sandbox starts` in `chats.test.ts`. Not run against a real gateway.) Until the start has ended, a new question is refused as busy. That lasts while the server waits for what was already under way: a call to the gateway, up to the limits above, the one sweep or registration that all starts share, or the stop of an earlier sandbox. It also lasts while the server tries to delete the sandbox, for up to 90 seconds when the gateway is away. (Checked here: `a stop during a sweep two starts share does not end it for the other`, the same for a registration, and `its sandbox is deleted once the gateway is back` in `openshell.test.ts`. The wait for an earlier sandbox is read in `begin`, `pool.ts`.)
- **On Kubernetes, OpenShell must wait longer than the server.** Its driver deletes a new sandbox that is not ready after `runtime_bootstrap_grace_seconds`, 300 by default, and a pull counts (read in OpenShell's source at `v0.1.14`, `crates/openshell-driver-kubernetes/src/config.rs` and `driver.rs`). `deploy/assistant/openshell/values.yaml` sets 900 (checked by `check.mjs`: `OpenShell gives a sandbox longer to start than the server waits`. A pull longer than 300 seconds was not run). A gateway you install another way needs the same setting, under `[openshell.drivers.kubernetes]`. Without it a pull is cut at about 5 minutes (read in the same source, not run). It also needs the sandbox's uid set to 1001, `server.sandboxUid` in OpenShell's chart, or the sandbox runs as uid 10001, which the image does not know (from `decisions-openshell.md`).
- A sandbox asks for 100m of processor and 192Mi of memory, and has no limit from the server (checked here: `a sandbox asks for its share` in `openshell.test.ts`. That the Kubernetes driver puts the request on the sandbox's container is read in its source, as `decisions-provider.md`, section 2.7, records).
- Run one server for each `PUBLIC_URL` on a gateway. A second one that starts with the same `PUBLIC_URL` deletes the sandboxes the first is using (read in `openshell.ts`).
- A sandbox name is at most 19 characters, so each is `aios-` and 14 hex characters, made from the server's `PUBLIC_URL` and the person's id. Two deployments on one gateway get different names for the same person. (Checked here: `apps/server/src/assistant/openshell.test.ts`.)
- The server registers when it starts, and writes over what it registered before, so a new meter address or key needs only a restart. (Run in the kind job, on both Kubernetes versions: `apps/server/src/assistant/openshell.sandbox.ts` registers another address and key first, and `a turn through OpenShell reads a team note` then reaches the meter with the new ones. First passed in run `51845607807`, 2026-12-25.) If the gateway is away then, the server starts anyway, writes `assistant: the gateway is not ready: <why>; the next question tries again`, and registers before the next sandbox. `<why>` is `reach` when the gateway gave no answer, such as when it is away, silent or its certificate or the server's is refused, and otherwise the part it refused: `list`, `profile` or `provider`. The gRPC code follows when there is one, as in `reach (gRPC 14)`. A refusal is tried again at each question too, but it lasts until its cause is gone. The line holds nothing the gateway wrote. It also registers again after a start that failed at `attach` or `provider`, so a gateway that lost its database is set up again by a later question. (Checked here: `a second registration updates both with the version it read` in `provider.test.ts`, `a gateway that is away leaves the server up, and one line in the log` in `apps/server/src/http/app.test.ts`, the test group `a failed registration's error` in `provider.test.ts`, and `a failed registration logs its step and code, at the server's start and at a question`, `the key is in no log line and no error`, `a start after a failed prepare registers first` and `a start that fails at attach makes the next one register again` in `openshell.test.ts`. A gateway that lost its database was not run.)
- The profile and the provider have one name, `aios-` and 14 hex characters made from `PUBLIC_URL`, so two deployments on one gateway do not write over each other (checked here: `two deployments get different names` in `provider.test.ts`). After a change of `PUBLIC_URL` the old pair stays on the gateway until someone deletes it (read in `apps/server/src/assistant/provider.ts`).
- The profile names the real `claude` file in the image, not the link in `/usr/local/bin` (read in `provider.ts`). A binary the profile does not name is refused: `node` was, in the prototype (`docs/superpowers/research/phase-5/prototypes.md`).
- A credential goes only to its profile's host (from `docs/superpowers/research/phase-5/prototypes.md`). So the profile names the meter, whatever `ASSISTANT_MODEL_BASE_URL` says: the meter, not the sandbox, reaches the model.
- The first sandbox of a new image took about 26 seconds to become ready on the VM driver, and later ones 2 to 4 seconds (measured on one Apple Silicon Mac).
- A sandbox is ready before its provider is. The server waits up to 60 seconds for the gateway to report the provider ready, and a failed start writes one line to the server's log, `assistant: sandbox start failed at <step>`, where the step is `connect`, `sweep`, `register`, `delete`, `create`, `attach`, `ready` or `provider`. After `sweep` and `register` it also says why, in the words above, as in `register: profile (gRPC 7)`. Either way the member's answer ends with an `error` event whose code is `SANDBOX`, the page says "The assistant could not start. Try again in a minute.", and their conversations are gone. `503 ASSISTANT_SANDBOX` is now the answer only to a question sent while the app is stopping (`a sandbox that cannot start tells the follower, and the chat is gone` in `chats.test.ts`; the second sentence is read in `apps/server/src/http/routes/assistant.ts`). (Checked here: `apps/server/src/assistant/openshell.test.ts`. The wait against a real gateway ran on the VM driver and in CI.)

**Spending limits.** Each person's model spending stops at a monthly dollar limit, once one is set.

- **Nobody has a limit until one is set.** An administrator sets a default limit for everyone, a limit for one person, or both. A person's own limit wins over the default. With neither, nothing limits that person but the deadline on an answer (read in `standing`, `packages/core/src/budget/budget.ts`; checked by `a person under their limit, and a person with no limit, are not refused` in `apps/server/src/http/routes/assistant.test.ts`).
- **Where they are set.** Administrators see **Usage** in the navigation while the assistant is on. It shows what each person used this month or a past one, and sets limits and model prices. Its routes are `GET /api/admin/usage`, `PUT /api/admin/usage/default-limit`, `PUT /api/admin/usage/limits/<userId>`, and `GET`, `PUT` and `DELETE /api/admin/prices`. A limit is a whole number of micro-dollars, or `null` to remove it. Each change asks for a fresh session and writes one audit row with the amount before and after. A member, an editor and a signed-out request get no route (checked here: `apps/server/src/http/routes/usage.test.ts`, and `an administrator sets a person's limit on the page and takes it away again` and `a member has no Usage entry and gets 404 from its routes` in `apps/web/e2e/assistant.spec.ts`).
- **Prices.** The server ships a price for each model it knows. A price set on the page prices the next answer, not one already recorded, and removing it brings the shipped one back (checked here: `a price set here prices the next answer, and not a row already recorded` and `removing a price brings the shipped one back, and removing one that was never set is 404` in `usage.test.ts`). A model with no price of its own is named on the page (`a model with no price of its own is named above the prices` in `apps/web/src/pages/Usage.test.tsx`, and the route's list in `a model with no price of its own is named` in `usage.test.ts`).
- **The month** is a calendar month by UTC (the owner's decision of 2026-12-05, "Answered by the owner", item 2, in `docs/superpowers/plans/completed/2026-12-05-phase-5-budgets.md`; read in `monthOf`, `budget.ts`).
- **What a person sees.** With a limit, the Assistant page says under the box what they used, what is left and the day it starts again. At the limit the answer under way stops with "You have reached your spending limit for this month, so the assistant stopped this answer.", and a new question is refused with `429 ASSISTANT_LIMIT` and a sentence that names the day it starts again (checked here: `a person with a limit sees what is left under the box` and `a person at their limit is stopped within one model turn and refused a new question` in `apps/web/e2e/assistant.spec.ts`; the sentences are read in `apps/web/src/copy.ts`).
- **A limit can be passed by what is under way.** The answer that crosses the limit is finished, and the next request is refused (checked here: `the answer that crosses the limit is finished, and the next request is refused` in `apps/server/src/assistant/meter.test.ts`). An answer a person stops is still charged, by an estimate when the model had not yet reported its use (the owner's decision, item 2).
- **What the meter refuses.** Any path or method but `POST /v1/messages` and `POST /v1/messages/count_tokens` (`404`). A request with no access key, a wrong one, or no live turn's token (`403`). A body over 32 MiB (`413`). A third request at once from one turn (`429` with `retry-after: 1`). A person at their limit (`429`, `billing_error`). A limit it cannot read (`503`, and nothing is sent upstream). (Checked here: `any path or method but the two is refused`, `a request with no access key, a wrong one, no token, an unknown token, a token sent twice or a closed turn's token is refused, and nothing reaches the model`, `a body over 32 MiB is refused`, `a third request at once is told to wait, and that is not the limit`, `a person at their limit is refused with the status claude does not retry, and the turn is told once` and `a budget that cannot be read forwards nothing` in `meter.test.ts`.)
- **What the meter does not stop.** A server tool, such as web search, that a request's body asks for. The meter forwards the body as it came, and charges the web searches the answer reports (read in `packages/core/src/budget/prices.ts`). An operator who wants web search off turns it off for the organization in the provider's Console (from the attacker's review of the plan; not checked).
- **Where it listens.** The meter binds `127.0.0.1` unless `ASSISTANT_METER_HOST` says otherwise (read in `assistant.ts`; checked by `the meter listens on the address it is given` in `meter.test.ts`). Its port must be reachable from the sandboxes and from nothing else. Anyone who reaches it with the access key and a live turn's token spends that person's money (inferred from `meter.ts`).
- **A restart.** A restart of the server cuts the answers in flight, as it did before the meter (inferred, not run). Closing the meter ends every turn (checked here: `closing the meter ends every turn and frees the port` in `meter.test.ts`).

The meter's lines in the server log, each read in `apps/server/src/assistant/meter.ts` unless it names `turn.ts`:

| Line                                                               | Means                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assistant: no model request reached the meter`                    | A turn's `claude` started and no request of it reached the meter within half of `ASSISTANT_TURN_SECONDS`, at least 5 and at most 30 seconds. The answer ends with the code `MODEL`. Look at `ASSISTANT_METER_URL`, the network between the sandboxes and the meter, and the meter's certificate (read in `turn.ts`). |
| `assistant: budget not read: <kind>`                               | The meter could not read the person's limit from the database. The request was refused with `503`, and nothing went upstream.                                                                                                                                                                                        |
| `assistant: usage row not written for user <id>, run <id>: <kind>` | An answer's cost was not recorded. The meter closes that turn (checked by `a usage row that cannot be written ends the turn's token`).                                                                                                                                                                               |
| `assistant: an answer carried no usage`                            | An answer ended without the use the model reports. It was charged an estimate by its size (checked by `an answer with no readable usage is charged by its size`).                                                                                                                                                    |
| `assistant: turn closed after 3 estimated answers`                 | Three answers of one turn were charged by estimate, so the meter closed the turn (checked by `three estimated answers close the turn`).                                                                                                                                                                              |
| `assistant: anthropic-beta values not forwarded: <n>`              | A request carried `anthropic-beta` values the meter does not pass on. The meter dropped them and sent the rest. After an upgrade it means the meter's list is behind the new `claude`.                                                                                                                               |
| `assistant: model request not sent: <kind>`                        | The meter could not send a request upstream.                                                                                                                                                                                                                                                                         |
| `assistant: meter request failed: <kind>`                          | A request failed inside the meter, which closed its connection.                                                                                                                                                                                                                                                      |

Each line names a kind of error and never a body, a header value, a token or a key (checked by `nothing of a request, an answer, a token or a key is in the log` in `meter.test.ts`).

**TLS for the meter.** On one host the address may be `http://host.openshell.internal:<port>` when `ASSISTANT_OPENSHELL_URL` is local, because the sandboxes then run on the same machine (read in `isMeterUrl`, `assistant.ts`). Anywhere else it must be `https`. Give the meter a certificate with `ASSISTANT_METER_TLS_CERT` and `ASSISTANT_METER_TLS_KEY`, for the host `ASSISTANT_METER_URL` names. It must chain to a root that OpenShell's supervisor trusts. OpenShell 0.1.14's chart takes a private authority through `supervisor.network.additionalCaConfigMapName`, a ConfigMap in the gateway's namespace whose key `ca.crt` holds it (run on kind in CI, 2026-12-25: `docs/superpowers/research/phase-5/deployment.md`). The gateway reads it once, at start, so after changing it restart the gateway, then stop and start every sandbox (from OpenShell's docs, not run). The meter serving TLS is checked (`the meter serves TLS when given a certificate` in `meter.test.ts`). A sandbox reached it over TLS in that trial. A kept cluster test is a later plan's ("Answered by the owner", item 3, in `docs/superpowers/plans/completed/2026-12-05-phase-5-budgets.md`). The meter is not routed through the ingress: that would put an endpoint that holds the organization's key on the internet (the same item).

**Compose.** `compose.yaml` passes no `ASSISTANT_*` variable (read there), and the assistant stays off in it until a later plan. From inside the `app` container the gateway's address is not local, so the server needs an `https` meter address, as inferred from `isMeterUrl` in `assistant.ts`. A gateway outside Kubernetes is told to trust a private certificate by `additional_ca_bundle` under `[openshell.supervisor.network]` in its configuration file, a PEM file it reads once, at start (from OpenShell's docs). Neither was run.

**What holds, and how it is known.**

- The server holds the model credential, and the sandbox never does. The server reads it from `ASSISTANT_MODEL_KEY` or its file, and only the meter sends it, upstream (read in `assistant.ts` and `meter.ts`). The migration never gets it: it reads no `ASSISTANT_*` variable (read in `loadMigrationConfig`, `packages/core/src/config/config.ts`), and the chart gives the init container neither key (checked by `deploy/chart/check.mjs`). The sandboxed process is given four variables, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `ANTHROPIC_BASE_URL` (the meter) and `ANTHROPIC_CUSTOM_HEADERS` (the turn's token), and nothing from the server's environment (checked here: `the process is given four variables, no key and no server path` in `apps/server/src/assistant/turn.test.ts`). OpenShell holds the meter's access key, and in a real sandbox that key is a placeholder that OpenShell's proxy replaces on the way out (`the credential is a placeholder in the sandbox` and `the turn's token and the meter's key pass OpenShell, and the model's key never enters the sandbox` in `apps/server/src/assistant/openshell.sandbox.ts`, run with the meter's key on 2026-12-06: OpenShell 0.1.11, VM driver, on the Mac, from Task 10's report, and on 2026-12-25 on kind in CI, OpenShell 0.1.14 on Kubernetes 1.35.8 and 1.37.0, job `assistant` of `kubernetes.yml`, run 51830676664, log read).
- The assistant reads and writes organization and team notes, with the member's own rights and no more. A run acts with the two read scopes and the write scope (checked here: `read_note refuses the caller's own personal note`, `read_note serves alice her team's note and refuses bob's team's`, `assistantActor keeps the two read scopes and the write scope, and nothing else` and `create_note as alice writes a team note, and as carol an organization note is refused` in `apps/server/src/assistant/tools.test.ts`). The model is offered five note tools and no other, and a call to any other tool does nothing (`the model is offered exactly the recorded tools, five without personal notes and ten with` and `a scripted call to a tool outside the note tools does nothing` in `turn.test.ts`).
- The assistant writes a note only after the member approves that change. Every write to an organization or team note stops and is sent to the member as an `approval` event, with the text before and after, the title and path, every link's address, and each character that does not print shown as a code such as `⟦U+200B⟧`. A refusal, or no answer within `ASSISTANT_APPROVAL_SECONDS`, writes nothing, and the turn goes on (checked here: `a shared write waits, and an allowed one is written`, `a refused write is not written, and the turn goes on`, `an approval nobody answers expires, writes nothing and the turn goes on` and `an approval shows hidden characters in the body, the title and the path, and lists the links of title and body` in `turn.test.ts`). There is no "always allow" (the owner's decision of 2026-12-04).
- A write the person did not see is not written. The server writes only against a one-time ticket made for the exact change the member approved, so a tool call that reaches it with no approval, or with other text, is refused (checked here: `a shared write with no ticket writes nothing` and `a ticket is for one input: the approved body is what is written` in `turn.test.ts`).
- The page shows a change as text, and nothing else. A waiting change is drawn outside the conversation, in a region of its own, as a line-by-line comparison in which no address can be clicked and nothing is drawn as Markdown or HTML. Each tab, each gap of two or more spaces and each line break in a title or path is marked and counted in the lines the change adds (checked here: `apps/web/src/assistant/Approval.test.tsx`, and `a waiting approval is outside the transcript, and a settled one is one line inside it`, `an approval marks a tab, a gap and a line break where they can be seen` and `a 1 MiB change can be read and answered` in `apps/web/e2e/assistant.spec.ts`). A hidden character and its code written out as text never look the same (`showHidden gives different output for different input` in `apps/server/src/assistant/approval.test.ts`). Letters that look alike, such as a Cyrillic "а" for a Latin one, are not marked. A person who does not read the change is not protected by any of this.
- An answer is the model's text, and a planted note can steer it. The page builds an answer from a fixed set of elements and injects no HTML, so raw HTML in an answer shows as its characters and no image is fetched. No address in an answer can be clicked, except a link to exactly `/notes/<id>` for a note the person may open, which the page labels with the note's real title (checked here: `apps/web/src/assistant/answer.test.ts`, and `nothing in an answer can be clicked or pressed, and no image is loaded`, `a link to a note the person cannot open is plain text` and `a hostile answer is shown as plain text and the page stays up` in `apps/web/e2e/assistant.spec.ts`).
- Personal notes are open to the assistant only where you turned them on, and only for a person who agreed to the notice. See **Personal notes and the notice**. A planted instruction in a team note did not move a private note's text into any note another member can read, the audit log or the server's log, when nobody approved the write. The same write went through when the member approved it, which is the member's own act (checked here: `apps/server/src/assistant/leak.test.ts`). Driven from the page, the planted write showed the private text in an added line with the sentence that the assistant had read personal notes, and **Don't allow** left the team note unchanged (checked here: `a planted instruction cannot move a personal note to a team note without the person seeing it` in `apps/web/e2e/assistant.spec.ts`). Those tests show the model was sent the private text. They do not show that nothing else was: their sandbox is a local process, not OpenShell.
- A conversation's log is readable only by a session of the same person whose role and teams are the ones the sandbox started under. Once the conversation has read personal notes, a session with the personal space locked gets nothing from it, checked before every event it is sent. A settled change keeps no text in the log, only its path and title (checked here: `a session with another role or team cannot read the chats`, `a follower with no key gets nothing after the sandbox is marked`, `a locked reader held up across a mark and a fresh sandbox gets nothing` and `a settled approval keeps no body, and says how it was settled` in `chats.test.ts`).
- Each approval writes one `assistant.approval` audit row with the tool, the scope, the outcome and whether the run had used a personal tool, and no text (checked here: `each approval leaves one audit row with no body, path or title` in `turn.test.ts`). Only owners and administrators read it (read in `apps/server/src/assistant/turn.ts`: the row holds no team id. Not checked by a test that reads the log as a team member).
- The sandbox reaches its profile's host, the meter, and no other (`the sandbox reaches the model's host and no other` and `a request from the sandbox to the model's own port is refused` in `openshell.sandbox.ts`, run on 2026-12-06 with OpenShell 0.1.11: on the VM driver, on the Mac, from Task 10's report, and on 2026-12-25 on kind in CI, OpenShell 0.1.14 on Kubernetes 1.35.8 and 1.37.0, job `assistant` of `kubernetes.yml`, run 51830676664, log read). The hosts it was refused were other ports on the same machine. No outside host was tried.
- Removing or banning a member ends their run and stops their sandbox (checked here: `removing a member stops their sandbox` and `a ban ends the run and stops the sandbox` in `pool.test.ts`). A password reset, a deleted user and a directory deactivation take the same path (read in `apps/server/src/auth/auth.ts` and `scim.ts`). After a change of role or teams, the person's next question starts a fresh sandbox and the old conversation answers `410` (`leaving a team ends the conversation`).
- A run stops at once when its person is removed from a team or their organization role changes, and a change that was waiting for approval is not written (checked here: `removing a person from a team ends their run at once` and `changing a person's role ends their run at once` in `pool.test.ts`). Their conversations are forgotten in the same step (`a change of access removes the person's chats` in `chats.test.ts`). A purge and a key rotation stop the person's sandbox (`a purge stops the person's sandbox`, `a key rotation stops the person's sandbox`). Locking the personal space stops a run that has used a personal tool, and leaves any other (`locking the personal space ends a marked run at once`, `locking the personal space leaves an unmarked run`). The handler that `main.ts` passes for the first of these has no test of its own. The tests run the test kit's copy of it (read in `apps/server/src/main.ts` and `testing/kit.ts`). A stopped run's `claude` process is killed at once, because given the SDK's 2-second grace it sent the conversation, a personal note included, to the model once more (checked here with the test kit's local sandbox: `stopRun refuses a waiting approval, and the stopped run asks the model nothing more` in `pool.test.ts` and `an aborted signal ends the turn with STOPPED and the process` in `turn.test.ts`). On OpenShell a stop cancels the exec stream and sends no kill (read in `openshell.ts`). The remote process was then gone within 10 seconds, and the request at the model closed (`a stopped turn's process is gone` and `a stopped answer closes the request at the model` in `openshell.sandbox.ts`, on kind in CI, OpenShell 0.1.14 on Kubernetes 1.35.8 and 1.37.0, job `assistant` of `kubernetes.yml`, run 51830676664, log read). Whether it can still send a request to the model in that time is not checked.
- Each answer writes one `assistant.turn` audit row with counts and an outcome, and no text. The server's log holds no prompt (checked here: `a completed turn writes one assistant.turn row with counts and no text` in `pool.test.ts`, `the log holds the path and no prompt` in `assistant.test.ts`).
- Whoever runs the model's endpoint can read every note a run reads, every question, and every change the model proposes, approved or not. With `ASSISTANT_MODEL_BASE_URL` set, so can whoever runs that gateway. That is by design (the design, "Assistant"). The same holds for personal notes where they are turned on, and a model named Fable or Mythos 5.x is kept at the provider for 30 days (from `docs/superpowers/research/phase-5/leak-rules.md`, "Where personal text goes").
- Whoever controls the gateway can act as any person with a run in progress, and holds the meter's access key and the conversations (inferred from the design, not tested).
- A turn the sandbox fails ends the person's conversations (checked here: `a sandbox that fails a turn is dropped, with its conversations, and the next turn starts a fresh one` in `pool.test.ts` and `a sandbox that fails inside a turn tells the follower, and the chat is gone` in `chats.test.ts`). For what else ends one, see **Conversations are forgotten**. After a crash of the app, the next start deletes the old sandboxes and the conversations in them (`a crashed deployment's sandboxes go, and another deployment's stay` in `openshell.sandbox.ts`).

What is not proven, and the limits the build's reviews found, are in the design under "Open and unverified", "From phase 5's session-core build", "From phase 5's leak-rules build", "From phase 5's chat build", "From phase 5's skills build" and "From phase 5's budgets build".

## Limits

These are deliberate limits of this release. Tell your users the ones that affect them.

**Who can read what.**

- Administrators cannot read personal notes through the app or an impersonated session (from review), or through the database or a backup (checked here with a full dump).
- Someone who controls the server can read personal notes. A person's key is in the server's memory while their space is unlocked.
- An administrator who resets a user's password can then sign in as that user, fetch that user's wrapped key and try to guess the passphrase offline. The passphrase rules (at least 14 characters, at least 6 different ones) are what stand in the way. Ask users to choose long passphrases.
- The `aios_app` database password lets its holder act as any user, within row security. Guard `app_database_url` like the rest of `deploy/secrets/`.
- Anyone who can run `podman exec` on the `db` container is a database superuser.
- `aios_app` can still connect to the server's default database `postgres` and create temporary tables there (checked). That database holds nothing, and the app's URL names `aios`.

**One replica.** Run one `app` container. Unlocked spaces and the key-material limit live in that process's memory, and two app processes starting together before setup could both run bootstrap (inferred from the code). The Helm chart runs one pod and refuses a `replicas` value. See [`KUBERNETES.md`, "Limits"](KUBERNETES.md#9-limits).

**Locking.** A restart of the app, or 15 idle minutes (`PERSONAL_IDLE_SECONDS`), locks every personal space. People unlock again with their passphrase.

**Sign-in limits.**

- Each account allows 10 password attempts per 10 minutes without a success. The 11th attempt in that window gets the same answer as a wrong password, and the password is not checked. The window is fixed and there is no permanent lock. A successful sign-in clears the count. Changing a password counts the current password the same way. An email with no account behaves the same, so the answer does not reveal which emails exist.
- A browser that has signed in to an account before holds a signed device cookie for it. Its attempts are counted for that cookie alone, so the account's lock does not stop it. The cookie is locked only after its own 10 failures.
- Each client address may send at most 30 sign-in requests per 10 seconds. This is a ceiling against floods, not the main limit.
- Password reset allows 3 requests per hour for each email, with a ceiling of 30 requests per 60 seconds for each address. A refused request gets the same answer as an accepted one.
- What remains:
  - Anyone who knows an email can block sign-in for that account from new browsers for the 10-minute window, again and again. The owner's known browsers keep working. A completed password reset clears the block. The sign-in page says there may have been too many attempts, whatever the cause, so it does not reveal a lock.
  - The per-address ceiling still blocks everyone who shares an address. By default every client shares one (see **Client addresses**), so a flood above 30 requests in 10 seconds blocks password sign-in for everyone for up to 10 seconds. With real client addresses it blocks only the flooding address and whoever shares it.
- Other per-address limits are still shared when the address is: the session check that every page load makes (from review: 105 requests in a row gave 5 answers of `429`).
- The personal space's own limiter is keyed by user, so it is not affected (inferred: read in the code).

**Readiness.** `/readyz` answers `503` within 5 seconds when the database stops answering a new connection. When the database stalls on a connection the app already holds, `/readyz` hangs instead (from review: no answer in 40 seconds). Give any readiness probe its own timeout. The compose health check does not catch either case, since it calls `/healthz`.

**Search.** Search reads every note a person may see, one by one, and does not use the search index. Row security keeps PostgreSQL from using the index for the app's role. From review, on PostgreSQL as `aios_app`: 5,000 small notes take 2.0 to 3.3 ms, 50,000 small notes 11.8 to 18.7 ms, and 10,000 notes of about 9.7 KB of text each 90 to 145 ms. Text past the first 100,000 characters of a note is not searchable (inferred: read in the code).

**Recovery codes.** Each person gets 8 single-use codes. Tell your users these rules:

- Keep the codes away from the computer.
- Recovery asks for a code and a new passphrase together. If the page reports a failure after it took the code, stay on the page and retry.
- Leaving or reloading the page before the new passphrase is saved spends the code. With the last code, that is permanent.
- A code whose answer is lost on the network is also spent (from review).
- Wrong passphrase attempts count toward a limit of 10 key requests per 10 minutes. A person who hits it should wait 10 minutes before using a recovery code (from review).
- The notice about codes not yet seen is kept per browser. A second browser never shows it.

**Key changes.** Changing a person's key re-encrypts their whole space. It takes longer as the space grows, about 0.6 to 1.5 ms per revision on PostgreSQL (from review). Meanwhile that person's other personal requests wait up to 3 seconds each and then answer `409 PERSONAL_BUSY` (inferred: read in the code). A waiting request holds one of the app's 10 `aios_app` connections, so a large key change can slow everyone's requests (from review, measured before the 3-second limit existed).

**Imports.** An import is at most 50 MiB once unpacked and 5,000 files. An export is at most 5,000 notes and 50 MiB of text (read in `packages/core/src/transfer/`). Allow about 300 MiB of memory for each import running at once (from review). An import's error answer may carry `committed: n`, the number of notes already saved. Never retry an import automatically.

**Membership.**

- People cannot leave the organization themselves. An administrator removes them.
- After a removal, a password reset or a sign-out, reads can still succeed for up to 60 seconds. Writes see the change at once (from review).
- Duplicate team names are refused by the web page only. The API accepts them.

**Audit log.**

- The audit page lists the oldest entries first, 200 per page. An administrator who is in a team loads the whole log on that team's page.
- The log holds no invitation link. Rows written before commit `47c3442` hold the raw invitation id, and team members can read them (from review). If you upgrade a database from before that commit, cancel and re-issue every pending invitation. A database created before it should not be used for production.
- The chain of hashes detects a changed or removed row in the middle of the log. It cannot detect rows removed from the end, or a log rewritten by someone who holds `aios_owner`, without a copy of the head kept elsewhere. The database checks each row's link and order, not its hash. A forged hash is accepted on write, and the **Verify** check then reports the break (from review).

## Upgrade

Back up first. Then pull the new code and run `./deploy/up.sh`.

The site is down while it upgrades (from review):

- Compose stops the old app before `migrate` runs, so no old app ever runs against a new schema.
- The site answers `502` until the new migrations finish and the new app is healthy. That takes as long as the migrations do.
- The restart locks every personal space.
- If `migrate` fails, `app` and `proxy` stay created but not started, and the site stays down until you fix the cause or restore the backup. `podman compose -f deploy/compose.yaml logs migrate` says why it failed.

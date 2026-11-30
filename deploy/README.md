# Running the AIOS server

This folder runs the server as four containers under Podman: PostgreSQL, a one-shot migration, the app and a TLS proxy (Caddy). One command starts it on your own computer at `https://localhost:8443`.

Every statement here was checked on Podman 6.2.1 on macOS (Apple silicon), unless it is marked as one of these:

- **Inferred** means read from the code or from the documentation, and not run.
- **From review** means measured during the project's own reviews, and not run again for this README.

## Start it

You need these programs:

- Podman. This stack was tested with 6.2.1. On macOS and Windows, a Podman machine must be running: `podman machine init`, then `podman machine start`.
- A compose provider for `podman compose`. That is `docker-compose` or `podman-compose`. Docker Desktop is not needed. This stack was tested with `docker-compose` 5.8.1, which `podman compose` picks first when both are installed. `podman-compose` 1.6.0 was not tested with it.
- `curl`, `od` and `base64`.

From the repository root, run:

```sh
./deploy/up.sh
```

The first run does these things:

1. It creates `deploy/secrets/` (mode `700`) and writes nine random secret files into it, each with mode `0444`. A later run never overwrites a file that exists.
2. It builds the image `localhost/aios:latest` and starts the stack with `podman compose -f deploy/compose.yaml up -d --build`.
3. It waits for `https://localhost:8443/readyz`, then prints the address and a one-time setup token.

The proxy listens on `127.0.0.1:8443` only, so other machines cannot reach it. The certificate comes from Caddy's own local authority. Your browser warns about it once. Accept it in the browser. Do not add Caddy's root to your system's trust store unless you mean to trust it for every site.

Check the running stack:

```sh
./deploy/smoke.sh
```

It prints `smoke ok`. It fails if the app port is reachable from the host, if the app runs as root, if the app holds the owner database URL, or if the app's database role can create temporary tables, bypass row security or delete notes.

Stop the stack and keep the data:

```sh
podman compose -f deploy/compose.yaml down
```

Do not add `-v` to that command unless you mean to delete the database.

## What runs

| Service   | Image            | Role                                                                                                                                                                                              |
| --------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db`      | `postgres:18`    | The database, in the volume `aios_db` at `/var/lib/postgresql`. On the first start, `initdb/roles.sh` creates the three roles, the database `aios` (owned by `aios_owner`) and the schema `auth`. |
| `migrate` | `localhost/aios` | Runs `node dist/migrate-all.js` and exits. It is the only service that gets the owner URL.                                                                                                        |
| `app`     | `localhost/aios` | The server on port 8787 inside the network. It starts after `migrate` succeeds. It gets the `aios_app` and `aios_auth` URLs only.                                                                 |
| `proxy`   | `caddy:2.11.9`   | TLS on port 8443. It is the only service that publishes a port.                                                                                                                                   |

The app image holds the built server, the built web UI and production dependencies. It runs as user `1000`, with a read-only root file system and core dumps off. Podman still mounts an in-memory `/tmp`.

The three database roles:

| Role         | Used by                | Can do                                                                                                                 |
| ------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `aios_owner` | `migrate`              | Owns the database and schema `app`. Bypasses row security.                                                             |
| `aios_auth`  | the app's sign-in code | Owns schema `auth`. Cannot create schemas.                                                                             |
| `aios_app`   | the app                | Reads and writes notes under forced row security. Cannot delete notes, create temporary tables or bypass row security. |

## Finish setup

There are two ways to create the first administrator.

**With the token.** Open `https://localhost:8443/setup`. Paste the token that `up.sh` printed, and create the administrator. The token is valid for one hour. If it expires, restart the app (`podman compose -f deploy/compose.yaml restart app`) and read the new token from its log (`podman compose -f deploy/compose.yaml logs app`). Each start before setup issues a new token (inferred from the code). Anyone who can read the app's log in that hour can use the token, so finish setup soon.

**From variables.** Before the first start, give the app `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`, as secret files through their `_FILE` forms. The app then creates the administrator when it starts and prints no token (inferred from the code). The password must be 12 to 128 characters. After the first start, remove both. The app logs a warning while they are still set.

When setup is complete, no later start prints a token.

## Use a real hostname

1. In `compose.yaml`, set `PUBLIC_URL` to `https://<your hostname>`.
2. In `Caddyfile`, replace `localhost:8443` with your hostname and delete the `tls internal` line. Caddy then gets a certificate from Let's Encrypt. DNS for the name must point at this machine, and ports 80 and 443 must be reachable from the internet (inferred: Caddy's documented behaviour, not run here).
3. In `compose.yaml`, change the proxy's `ports` to `["80:80", "443:443"]`.
4. Run `./deploy/up.sh` again.

`PUBLIC_URL` must be `https`. The only exception is `http` on `localhost`.

## Configuration

The app reads each variable `NAME` from the environment, or from the file named by `NAME_FILE`. Setting both is an error. An empty value counts as unset. Use the `_FILE` form for anything secret: add the file to `deploy/secrets/`, list it under `secrets:` in `compose.yaml`, add it to the service's `secrets`, and set `NAME_FILE: /run/secrets/<file>`.

| Variable                                            | Default     | Meaning                                                                                                                                                        |
| --------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                                        | none        | The address people open. `https`, or `http` on localhost.                                                                                                      |
| `DATABASE_URL`                                      | none        | PostgreSQL as `aios_app`. Without it the server uses the embedded database in `PGLITE_DIR`, which is for the desktop app.                                      |
| `AUTH_DATABASE_URL`                                 | none        | PostgreSQL as `aios_auth`. Required with `DATABASE_URL`.                                                                                                       |
| `MIGRATE_DATABASE_URL`                              | none        | PostgreSQL as `aios_owner`. Only `migrate` gets it. When the app has it, the app also migrates when it starts.                                                 |
| `PGLITE_DIR`                                        | none        | The embedded database's folder. Not used by this stack.                                                                                                        |
| `BETTER_AUTH_SECRETS`                               | none        | Signing secrets as `<version>:<secret>`, comma-separated, current first. To rotate, put a new entry with a higher version first and keep the old one after it. |
| `AUTH_PASSWORD_LOGIN`                               | `true`      | `false` turns off email and password sign-in. Then at least one provider must be set.                                                                          |
| `AUTH_OIDC_PROVIDERS`                               | none        | A JSON array of OpenID Connect providers. See the next section.                                                                                                |
| `SMTP_URL`, `SMTP_FROM`                             | none        | Mail. Set both or neither. See **Mail**.                                                                                                                       |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | none        | The first administrator. Set both or neither.                                                                                                                  |
| `PERSONAL_KEY_PEPPER`                               | none        | 32 bytes in base64. It protects the stored personal-space keys. See **Backups**.                                                                               |
| `PERSONAL_IDLE_SECONDS`                             | `900`       | Idle time, 60 to 3600 seconds, before an unlocked personal space locks.                                                                                        |
| `CLIENT_IP_HEADER`                                  | `x-real-ip` | The header the proxy sets to the client's address. Sign-in rate limits key on it.                                                                              |
| `PORT`                                              | `8787`      | The app's port inside its container.                                                                                                                           |

PostgreSQL connections give up after 5 seconds, and `/readyz` then answers `503`. No variable changes that.

## Single sign-on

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

Register this redirect URI with each provider: `<PUBLIC_URL>/api/auth/sso/callback/<id>` (inferred from Better Auth's source).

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

The file holds client secrets. Keep it in `deploy/secrets/` and pass it as `AUTH_OIDC_PROVIDERS_FILE`.

**What `trusted` means.** A trusted provider may link to an existing password account with the same email in its domains, and it may admit someone whose email it has not verified. Mark a provider trusted only if it controls every address in its domains. If a trusted provider lets users set their own email and marks it verified, anyone there can take over any account in those domains, the owner's included.

When someone signs in through a provider, the server checks these in order. The first that applies decides:

1. An unknown provider gives `UNKNOWN_PROVIDER`.
2. The person is found by this provider's account for them, or else by email.
3. A banned person gives `ACCOUNT_DISABLED`.
4. A person who exists but has no account with this provider is linked only when all of these hold: the provider is trusted, the email's domain is in `domains`, the provider says the email is verified, and the person has a password account. Otherwise the answer is `ACCOUNT_EXISTS`.
5. Someone who is not yet a member, through an `invite` provider, with no pending invitation, gets `INVITATION_REQUIRED`.
6. Someone who is not yet a member, through an `auto` provider, with an email outside `domains`, gets `DOMAIN_NOT_ALLOWED`.
7. Someone who is not yet a member, through an untrusted provider that did not verify the email, gets `EMAIL_NOT_VERIFIED`.
8. Otherwise the person signs in, and joins if they were not a member.

Consequences:

- An account made through one provider is never linked to by another. The person gets `ACCOUNT_EXISTS` at the second provider until an administrator steps in. That includes an untrusted provider that verified an address and created the account before the real owner arrived through a trusted one. It is a lockout, not a takeover.
- The provider's ID token is stored unencrypted in `auth.account`. Access and refresh tokens are encrypted.
- `@better-auth/sso` 1.7.28 sends no `nonce`. PKCE is enforced.
- Whether Microsoft Entra ID sends `email_verified` is unchecked. Without it, linking (step 4) never happens, and an untrusted Entra provider admits no one new.

## Mail

Set `SMTP_URL` (for example `smtps://user:password@mail.example.com:465`) and `SMTP_FROM` (for example `AIOS <aios@example.com>`), both as secret files. With mail set, the server sends invitations, password-reset links and email verification. Without mail, password reset is off, and an administrator copies each invitation link from the **Members** page instead. A mail server that does not answer fails the request after 10 seconds (inferred from the code).

## Backups

Back up these two things together:

- The database. Run `podman compose -f deploy/compose.yaml exec -T db pg_dump -U postgres aios > aios.sql`. Use the `postgres` user: `aios_owner` cannot read the `auth` schema.
- The folder `deploy/secrets/`.

A database restored without its secrets is of little use. What each lost secret costs:

| Lost file                         | Effect                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `personal_key_pepper`             | Every personal space is unreadable, for good. Nobody can recover it, the administrator included.              |
| `auth_secrets`                    | Every session ends, and encrypted provider tokens are unreadable. People sign in again (inferred).            |
| a role password or a database URL | Set a new password for that role in PostgreSQL and rewrite the URL file to match. No data is lost (inferred). |
| `postgres_password`               | Only used when the database is first created. No data is lost.                                                |

A backup holds no personal note in readable form. On this stack, a full dump after creating notes contained the titles of the organization and team notes, and none of the personal note's title, path or body. Anyone with the database or a backup can still see, for each person's personal space, how many notes it has, their sizes and when they changed (inferred from the schema).

## If you put your own proxy in front

Caddy here meets these rules. Any other proxy must too.

- Serve HTTPS. The personal space refuses plain HTTP with `400 INSECURE_ORIGIN`, except on localhost.
- Set `X-Forwarded-Proto` and `X-Real-IP` (or the header named by `CLIENT_IP_HEADER`) yourself. Overwrite what the client sent. Never append to it: the app reads the first value of `X-Forwarded-Proto`, so an appended `https, http` counts as HTTPS (from review). Without a correct client address, every client shares one sign-in rate limit.
- Keep the app reachable only through the proxy. The app trusts both headers as they arrive.
- Allow request bodies of at least 50 MiB on `/api/import`. nginx's default `client_max_body_size` is 1 MiB. Caddy documents no default limit, and a 49 MiB upload passed through this stack's proxy.
- Allow a read timeout of at least 120 seconds on `/api/import` and `/api/export`. Caddy has none by default (inferred: Caddy's documentation). An export is a zip of up to about 50 MiB.
- Log no request body for `/api/personal`, `/api/notes`, `/api/search`, `/api/import` and `/api/export`. Search terms travel in the body of `POST /api/search` and can be personal text. This Caddy writes no access log at all. The app's own log holds the method, path, status and duration of each request, with no query string, body or header.
- Keep PostgreSQL's statement logging off (`log_statement`, `log_min_duration_statement`). Search terms reach the database as query parameters (inferred).

## Limits

These are deliberate limits of this release. Tell your users the ones that affect them.

**Who can read what.**

- Administrators cannot read personal notes through the app or an impersonated session (from review), or through the database or a backup (checked here with a full dump).
- Someone who controls the server can read personal notes. A person's key is in the server's memory while their space is unlocked.
- An administrator who resets a user's password can then sign in as that user, fetch that user's wrapped key and try to guess the passphrase offline. The passphrase rules (at least 14 characters, at least 6 different ones) are what stand in the way. Ask users to choose long passphrases.
- The `aios_app` database password lets its holder act as any user, within row security. Guard `app_database_url` like the rest of `deploy/secrets/`.
- Anyone who can run `podman exec` on the `db` container is a database superuser.

**One replica.** Run one `app` container. Unlocked spaces and the key-material limit live in that process's memory, and two app processes starting together before setup could both run bootstrap (inferred from the code).

**Locking.** A restart of the app, or 15 idle minutes (`PERSONAL_IDLE_SECONDS`), locks every personal space. People unlock again with their passphrase.

**Client addresses under rootless Podman.** On this machine, every request reached the app from one address, the proxy container's own. So all clients share one sign-in rate limit. Rootless Podman's port forwarding hides the client's address, and on macOS and Windows the Podman machine hides it too. Whether rootful Podman on Linux keeps it is unchecked.

**Readiness.** `/readyz` answers `503` within 5 seconds when the database stops answering a new connection. When the database stalls on a connection the app already holds, `/readyz` hangs instead: it did not answer in 25 seconds.

**Recovery codes.** Each person gets 8 single-use codes. Tell your users these rules:

- Keep the codes away from the computer.
- Recovery asks for a code and a new passphrase together. If the page reports a failure after it took the code, stay on the page and retry.
- Leaving or reloading the page before the new passphrase is saved spends the code. With the last code, that is permanent.
- A code whose answer is lost on the network is also spent (from review).
- Wrong passphrase attempts count toward a limit of 10 key requests per 10 minutes. A person who hits it should wait 10 minutes before using a recovery code (from review).
- The notice about codes not yet seen is kept per browser. A second browser never shows it.

**Key changes.** Changing a person's key re-encrypts their whole space. It takes longer as the space grows, about 0.6 to 1.5 ms per revision on PostgreSQL (from review). Meanwhile that person's other personal requests answer `409 PERSONAL_BUSY`.

**Imports.** Allow about 300 MiB of memory for each import running at once (from review). An import's error answer may carry `committed: n`, the number of notes already saved. Never retry an import automatically.

**Membership.**

- People cannot leave the organization themselves. An administrator removes them.
- After a removal, a password reset or a sign-out, reads can still succeed for up to 60 seconds. Writes see the change at once (from review).
- Duplicate team names are refused by the web page only. The API accepts them.

**Audit log.**

- The audit page lists the oldest entries first, 200 per page. An administrator who is in a team loads the whole log on that team's page.
- The log holds no invitation link. Rows written before commit `47c3442` hold the raw invitation id, and team members can read them (from review). If you upgrade a database from before that commit, cancel and re-issue every pending invitation. A database created before it should not be used for production.
- The chain of hashes detects a changed or removed row in the middle of the log. It cannot detect rows removed from the end, or a log rewritten by someone who holds `aios_owner`, without a copy of the head kept elsewhere. The database checks each row's link and order, not its hash. A forged hash is accepted on write, and the **Verify** check then reports the break (from review).

## Upgrade

Pull the new code and run `./deploy/up.sh`. The `migrate` service applies new migrations before the new app starts. Back up first.

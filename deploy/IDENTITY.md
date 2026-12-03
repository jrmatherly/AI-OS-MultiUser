# Connecting an identity provider

This page is for whoever deploys the server and connects it to their organization's identity provider. OpenID Connect providers are in [`README.md`](README.md#single-sign-on). This page covers SAML, SCIM, passkeys and the providers an owner adds in the app.

Each statement says how it is known:

- **checked by** a named test: a test in this repository that fails when the statement stops being true. `saml.test.ts` is `apps/server/src/auth/saml.test.ts`. It signs answers with `samlify` 2.15.1 as a mock provider and runs on PGlite and PostgreSQL. No real provider is involved.
- **read in** a file: read in the code, not run.
- **tested against Keycloak**: a browser test in `apps/web/e2e/` (`saml.spec.ts`, `directory.spec.ts`, `identity.spec.ts`, or the whole suite where it says so) signs in through Keycloak's own SAML form in Chromium. See "Keycloak" below.
- **run locally, not in CI**: run on one machine, with no CI run that shows it. **CI run id: pending** marks a statement whose run is local so far and whose CI run is the next push's.
- **inferred from** a named document: read in that document, not run here.
- **from memory**: neither run nor checked in a document. Treat it as a lead.
- **measured** or **seen**: a number or an output observed once, as stated.
- **not run**: nobody has checked it.

## SAML

Keycloak 26.8.2 is the one real identity provider run (tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208). Entra, Okta and Google Workspace: not run.

### The setting

`AUTH_SAML_PROVIDERS` (or `AUTH_SAML_PROVIDERS_FILE`) is a JSON array with one object per provider. Both `migrate` and `app` need it: the migration checks the same settings, and with SCIM on it stops with `Missing or invalid: AUTH_SCIM_PROVIDER` when the paired provider is missing (read in `packages/core/src/config/config.ts`, `toConfig`).

- With Compose, `compose.yaml` does not pass it from `deploy/.env`. Put the JSON in `deploy/secrets/auth_saml_providers`, mode `0444`, and add it by the three steps in [`README.md`](README.md#configuration), "Configuration": `auth_saml_providers: { file: ./secrets/auth_saml_providers }` under the top-level `secrets:`, `auth_saml_providers` in the `secrets` list of both `migrate` and `app`, and `AUTH_SAML_PROVIDERS_FILE: /run/secrets/auth_saml_providers` in the `environment` of both (a copy of `compose.yaml` with these lines rendered with `docker compose config` on 2026-12-02; the stack was not started).
- On Kubernetes, set `secrets.saml` to a Secret with the key `auth_saml_providers` ([`KUBERNETES.md`](KUBERNETES.md), "Optional Secrets"). The chart mounts it in both containers (checked by `deploy/chart/check.mjs`: `the SAML Secret reaches both containers`).

| Field            | Required | Meaning                                                                                                                             |
| ---------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `id`             | yes      | Letters, digits, `-` and `_`. It is part of the three addresses below, so changing it is a new provider.                            |
| `label`          | no       | The button text. Defaults to `id`.                                                                                                  |
| `domains`        | yes      | Email domains this provider is for. At least one. Only domains the provider controls: see "What `trusted` means".                   |
| `join`           | yes      | `auto`: anyone in `domains` may join. `invite`: only people with a pending invitation at an address in `domains` may join.          |
| `defaultRole`    | no       | `member` (default) or `editor`, for people who join through `auto`.                                                                 |
| `trusted`        | yes      | Must be `true`. See "What `trusted` means".                                                                                         |
| `entityId`       | yes      | The provider's entity ID, from its metadata.                                                                                        |
| `ssoUrl`         | yes      | The provider's sign-in address for the HTTP-Redirect binding. `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`.            |
| `certificate`    | yes      | The provider's signing certificate as PEM text, with its BEGIN and END lines, or a list. See "Changing the provider's certificate". |
| `emailAttribute` | no       | The attribute that holds the email address. Defaults to `email`.                                                                    |
| `nameAttribute`  | no       | The attribute that holds the display name. Defaults to `displayName`.                                                               |

The server refuses to start when an entry breaks one of these rules, and the message names the entry and the field, never its value: an `id` with another character, `trusted` that is not `true`, an `http` sign-in address off `localhost`, an empty `entityId`, or a certificate Node cannot read (checked by `packages/core/src/config/providers.test.ts`). Two entries with one `id` are refused (read in `packages/core/src/config/providers.ts`). An `id` in both `AUTH_OIDC_PROVIDERS` and `AUTH_SAML_PROVIDERS` is refused, and a SAML provider alone counts as a sign-in method when `AUTH_PASSWORD_LOGIN` is `false` (checked by `packages/core/src/config/config.test.ts`).

One provider:

```json
[
  {
    "id": "idp",
    "label": "Example IdP",
    "domains": ["example.com"],
    "join": "auto",
    "trusted": true,
    "entityId": "https://idp.example.com/saml",
    "ssoUrl": "https://idp.example.com/app/aios/sso/saml",
    "certificate": "-----BEGIN CERTIFICATE-----\nMIIC...\n-----END CERTIFICATE-----",
    "emailAttribute": "email"
  }
]
```

In JSON, each line break of the PEM text is written `\n`. A certificate given as bare base64, with no BEGIN and END lines, is refused at start with the field named: Node's `X509Certificate`, which the check uses, refuses it (run with Node 24.23.0 on 2026-12-02: `ERR_OSSL_PEM_NO_START_LINE`). Wrap such a value in `-----BEGIN CERTIFICATE-----` and `-----END CERTIFICATE-----` lines.

### What to give the provider

With `PUBLIC_URL` `https://aios.example.com` and `id` `idp`:

| The provider asks for                         | Give it                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------ |
| Entity ID, audience or identifier             | `https://aios.example.com/saml/idp`                                      |
| Assertion consumer service (ACS) or reply URL | `https://aios.example.com/api/auth/sso/saml2/sp/acs/idp`                 |
| Metadata URL, if it reads one                 | `https://aios.example.com/api/auth/sso/saml2/sp/metadata?providerId=idp` |

The metadata names the entity ID and asks for signed assertions (checked by `saml.test.ts`: `our metadata names us and asks for signed assertions`). The ACS address is the one in that metadata (read in `@better-auth/sso` 1.7.29, `dist/index.mjs`, `createSP`). A provider given these two addresses signs people in (tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208).

Ask the provider for:

- **A persistent NameID.** The provider's administrator sets it in the provider: our sign-in request names no NameID format, and our metadata lists none, so the provider's own setting decides (checked by `saml.test.ts`: `our sign-in request asks for no NameID format`). Keycloak, set to `persistent`, sends a persistent NameID for that request (tested against Keycloak 26.8.2, run locally on 2026-12-02, not in CI, by a one-off capture of the posted answer), and the same person comes back to the same account (tested against Keycloak 26.8.2 by `saml.spec.ts`: `signing in again finds the same person`, run locally on 2026-12-02; CI run id: 47036844208). The server keys the person's account on the NameID (checked by `saml.test.ts`: `an auto-join SAML provider signs a new person in as a member`). With an email address as the NameID, a person whose address changes arrives as a stranger. Microsoft documents that Entra ID, given no format in the request, sends the NameID its own configuration names (inferred from Microsoft Learn, "Single sign-on SAML protocol", the NameIDPolicy section, as read for this plan on 2026-12-02; not run against Entra).
- **The email address as an attribute,** named as `emailAttribute` says. Without it the server uses the NameID, and a NameID that is not an address is refused with `EMAIL_MISSING` (checked by `saml.test.ts`: `a NameID that is not an address, with no email attribute, is refused`, and `the email comes from the configured attribute`).
- **A signed assertion,** with SHA-256. See below. Keycloak's assertion signature with RSA-SHA256 passes both checks (tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208).

Each SAML sign-in is bound to the browser that started it, so an answer posted from another browser signs nobody in there. When a sign-in starts, the server sets a cookie that holds the sign-in's RelayState, and the ACS refuses an answer whose RelayState differs with `saml_other_browser`, or carries none with `unsolicited_response` (checked by `saml.test.ts`: `an answer posted by a browser that did not start the sign-in is refused`, `an answer posted with no RelayState is refused`, `the starting browser's answer is accepted once, and its cookie is cleared`). So the provider must send RelayState back unchanged. The SAML POST binding requires it (from memory of the OASIS SAML 2.0 bindings, not checked), and Keycloak does (tested against Keycloak 26.8.2 by the whole browser suite, run locally on 2026-12-02 on PGlite and PostgreSQL; CI run id: 47036844208). Entra and Okta: not run. A sign-in started in two tabs at once fails in the first with `saml_other_browser`, because the second start replaces the cookie, and works when tried again (read in `apps/server/src/auth/auth.ts`; not run in a browser). The cookie is `Secure` with `SameSite=None`, since the provider's post comes from another site (checked by `saml.test.ts`: `the start cookie is limited to the ACS, cross-site, secure and short`). A browser keeps such a cookie only from an `https` address or `localhost`, so SAML needs an `https` `PUBLIC_URL`, or `localhost` for development (Chromium on `http://localhost` tested against Keycloak as above; the rule for other names from memory of the browsers' secure-context rule, not run).

### Where the provider's values come from

For Keycloak, see "Keycloak" below. For the two others, none of this was run:

| Our field        | Entra ID                                                                                                      | Okta                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `entityId`       | "Microsoft Entra Identifier", in the section titled "Set up" and the app's name, on its "Single sign-on" page | "Identity Provider Issuer", in "View SAML setup instructions" (from memory)                     |
| `ssoUrl`         | "Login URL", in the same section                                                                              | "Identity Provider Single Sign-On URL", in the same place (from memory)                         |
| `certificate`    | "Certificate (Base64)", downloaded from the "SAML Signing Certificate" section                                | "X.509 Certificate", in the same place (from memory)                                            |
| `emailAttribute` | `email`, after you add a claim named `email`, source `user.mail`, with no namespace                           | `email`, after you add an attribute statement `email` with the value `user.email` (from memory) |
| `nameAttribute`  | `displayName`, after you add a claim named `displayName`, source `user.displayname`                           | `displayName`, with the value `user.displayName` (from memory)                                  |

The Entra names are inferred from Microsoft Learn, read on 2026-12-02 and not run: "Enable single sign-on for an enterprise application with a relying party STS" and the gallery tutorials such as "Configure Flipsnack SAML for Single sign-on with Microsoft Entra ID" for the three portal values and the sections that hold them, and "Customize SAML token claims" and "Claims customization using a policy" for "Attributes & Claims", "Add new claim", the namespace being optional, and the sources `user.mail` and `user.displayname`. Whether Entra's "Certificate (Base64)" file holds BEGIN and END lines is from memory; if it does not, wrap it as above. Whether the "Login URL" accepts our redirect-binding request is from memory, not run.

With Entra's default claims, leaving `emailAttribute` at `email` refuses every sign-in with `EMAIL_MISSING`. Entra names its email claim with a URI, not `email` (from memory: `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`; the Learn pages above say the default token carries the email address but do not name its claim), so no attribute named `email` arrives. The server then takes the NameID as the address (checked by `saml.test.ts`: `a NameID that is not an address, with no email attribute, is refused`), and the NameID this guide asks for, the object id, is not one. Add the `email` claim as in the table, or set `emailAttribute` to the URI the claim carries. Inferred, not run against Entra.

### What is fixed

None of these is a setting:

- The assertion must be signed. A response signed on the `Response` only is refused, and so is an unsigned one (checked by `saml.test.ts`: `a response signed on the Response only is refused`, `an unsigned response is refused`).
- A signature by a key whose certificate is not listed is refused, and so is an answer changed after signing (checked by `saml.test.ts`: `a response signed by another key ends at the sign-in page`, `a NameID changed after signing is refused`). With another certificate in place of Keycloak's, its sign-in ends at `/sign-in?error=saml_error` and the page shows the `saml_error` sentence (tested against Keycloak 26.8.2, run locally on 2026-12-02, not in CI, by a change that was put back).
- SHA-1 is refused, in the signature method and in every digest. A signature must be RSA or ECDSA with SHA-256, SHA-384 or SHA-512. The server checks every signature in the answer itself, before the plugin, because the plugin alone does not refuse SHA-1 over POST: its `algorithms.onDeprecated` check reads only a redirect binding's `SigAlg`, which `samlify` leaves empty for POST (read in `@better-auth/sso` 1.7.29, `dist/index.mjs`, `validateSAMLAlgorithms` and `verifySAMLAssertionSignature`, and `samlify` 2.15.1, `build/src/flow.js`). Checked by `saml.test.ts`: `a SHA-1 signature is refused`, `a SHA-1 algorithm written with a character reference is refused`, `a response that is not XML is refused`, and by `apps/server/src/auth/saml-algorithms.test.ts`, which also covers a SHA-1 digest under a SHA-256 method.
- The assertion must carry `NotBefore` or `NotOnOrAfter`, and the clocks may differ by 5 minutes (checked by `saml.test.ts`: `an assertion with no Conditions times is refused`, and `an assertion that expired 15 minutes ago is refused, and one that expired 3 minutes ago is accepted`).
- A sign-in must start here, in the same browser. A click on the app's tile at the provider ends at our sign-in page with `unsolicited_response` (checked by `saml.test.ts`: `a response nobody asked for is refused`). An answer to a sign-in another browser started ends with `saml_other_browser` (see "What to give the provider").
- An answer is used once (checked by `saml.test.ts`: `the same response twice is refused the second time`, `the same signed assertion sent twice is refused the second time`). An answer made for one provider is refused at another's address (checked by `saml.test.ts`).
- An answer with a second, unsigned assertion beside the signed one is refused, and an XML comment inside the NameID does not shorten it (checked by `saml.test.ts`: `a forged assertion beside the signed one is refused`, `an XML comment inside the NameID does not shorten it`). Both rest on `samlify` and the plugin, which is why `samlify` is held at 2.15.1 in `pnpm-workspace.yaml`.
- Single logout is off. A logout request to `/api/auth/sso/saml2/sp/slo/<id>` answers 400 and ends no session (checked by `saml.test.ts`: `single logout ends no session`).
- Our sign-in requests are not signed, and assertions are not encrypted (read in `apps/server/src/auth/sso-rules.ts`, `samlConfigOf`: neither is set, and the plugin's default for each is off).

### What `trusted` means

A SAML provider can sign in as anyone with an address in its `domains`. SAML has no claim that says an address was verified, so the server takes the provider's word for every address in its domains. That is why `trusted` must be `true`: mark it so only for a provider that controls every address in its domains.

When someone signs in, the rules in [`README.md`](README.md#single-sign-on), "Single sign-on", decide, with the provider counted as vouching for the address:

- A person who already has a password account, or no account at all, with an address in the provider's domains, is linked to the provider (checked by `saml.test.ts`: `a password account on the provider's domain is linked`, `a person with no account at all is linked`). An owner or an administrator with no account at all is not, nor a holder of the global administrator role that the setup owner gets (checked by `saml.test.ts`: `an administrator with no account at all is not linked by address`, `a holder of the global admin role with no account is not linked by address`).
- An account another provider made is not linked: `ACCOUNT_EXISTS` (checked by `saml.test.ts`).
- A provider with `join` `invite` admits an invited person only when the invitation's address is in its domains. Otherwise `DOMAIN_NOT_ALLOWED`, and the invitation stays pending (checked by `saml.test.ts`: `an invite-only SAML provider refuses an invited address outside its domains`).

### Changing the provider's certificate

List both certificates, old and new, in `certificate`, and restart. Answers signed by either are accepted (checked by `saml.test.ts`: `a second certificate is accepted`). When the provider has switched, remove the old one and restart. The server reads the setting only when it starts, and each of these two restarts locks every personal space, as any restart does ([`README.md`](README.md), "Locking"). A provider an owner added in the app is changed there, with no restart: see "Providers in the app".

### What the person sees

A refused sign-in ends at `/sign-in` with a code, and the page says what it means (codes read in `apps/web/src/pages/SignIn.tsx`; the redirects checked by `saml.test.ts`):

| Code                                                                              | Meaning                                                                                      |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `EMAIL_MISSING`                                                                   | The provider sent no email address, or one the server does not read as an address.           |
| `saml_error`                                                                      | The answer could not be checked: often a changed certificate.                                |
| `unsolicited_response`                                                            | The sign-in started at the provider, not here.                                               |
| `saml_other_browser`                                                              | The answer was for a sign-in started in another browser or tab. Starting again works.        |
| `invalid_saml_response`                                                           | The answer took too long or was used twice.                                                  |
| `invalid_request`                                                                 | Someone opened the ACS address with no answer.                                               |
| `INVITATION_REQUIRED`, `DOMAIN_NOT_ALLOWED`, `ACCOUNT_EXISTS`, `ACCOUNT_DISABLED` | As in [`README.md`](README.md#single-sign-on).                                               |
| `DIRECTORY_NOT_PROVISIONED`                                                       | SCIM is on and the directory has not sent this person. See "Who the paired provider admits". |

A sign-in started without our sign-in page's error address also ends at `/sign-in` (checked by `saml.test.ts`: `a refusal of a sign-in started without an error page ends at the sign-in page`), and so does a signed-out visit to the ACS address, with `invalid_request` (checked by `saml.test.ts`: `a GET to our ACS reaches the plugin and makes no session`).

An app that asked to connect (the connector's approval) continues after a SAML sign-in: the sign-in returns to `/sign-in` with the app's request, and the page continues it to the consent page (the server side checked by `saml.test.ts`: `an app's authorize request continues after a SAML sign-in`; the page's part by `apps/web/e2e/saml.spec.ts`: `an app's connect request continues after a SAML sign-in at Keycloak`, tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208). The desktop app's approval page follows a SAML sign-in too (tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208).

Every SAML sign-in logs one line from `samlify`, `Construct identity provider - missing endpoint of SingleLogoutService`, on the server's standard error (read in `samlify` 2.15.1, `metadata-idp.js`; seen on standard error in this repository's SAML test runs on 2026-12-02). It means single logout is off, as intended.

### Keycloak

The browser tests sign in through Keycloak 26.8.2's SAML form (`apps/web/e2e/saml.spec.ts`, provider `kc-saml`; tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208). A person on the provider's domain with `join` `auto` joins as a member (checked by `saml.test.ts`: `an auto-join SAML provider signs a new person in as a member`; in the browser against Keycloak 26.8.2 at commit 3a7b0f0, CI run id 47003546534, before `kc-saml` was paired with SCIM, after which no browser test signs a stranger in there). The sign-in page with a SAML button passes axe (tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47036844208). The client in `apps/web/e2e/keycloak/aios-realm.json` is a working example:

- `clientId` is our entity ID, and the ACS address is the only redirect URI and `saml_assertion_consumer_url_post`.
- `saml.assertion.signature` `true`, `saml.server.signature` `false`, `saml.signature.algorithm` `RSA_SHA256`: the assertion is signed with SHA-256 and the `Response` is not.
- `saml.client.signature` `false`: our sign-in requests are not signed, and Keycloak's import turns the check on when the attribute is missing (read in Keycloak 26.8.2, `SamlProtocolFactory.setupClientDefaults`).
- `saml_name_id_format` `persistent` with `saml_force_name_id_format` `true`. With no format in the request Keycloak uses the client's (read in Keycloak 26.8.2, `SamlProtocol.getNameIdFormat`), so the force is only a guard.
- Two `saml-user-property-mapper` mappers: `email` to `email`, and `firstName` to `displayName`. Keycloak has no SAML mapper for the full name, so the display name is the first name (read in Keycloak 26.8.2, `services/.../protocol/saml/mappers`; the response Keycloak sent carried the first name).

`entityId`, `ssoUrl` and `certificate` come from `<issuer>/protocol/saml/descriptor` (`apps/web/e2e/keycloak/descriptor.ts`). The entity ID is the realm's address, and the redirect sign-in address is `<issuer>/protocol/saml` (read in Keycloak 26.8.2, `SamlService.getIDPMetadataDescriptor`).

The assertion Keycloak sent: signed inside `saml:Assertion`, `Response` unsigned, `rsa-sha256`, NameID `urn:oasis:names:tc:SAML:2.0:nameid-format:persistent` (tested against Keycloak 26.8.2, run locally on 2026-12-02, not in CI, by a one-off capture of the posted answer).

Entra, Okta and Google Workspace: not run.

## SCIM

An organization's directory (Entra ID, Okta and others) can push its people to the server over SCIM 2.0. This part covers the endpoint and its tokens. Nothing here was run against a real directory. `scim.test.ts` is `apps/server/src/auth/scim.test.ts`; it sends requests through the app with `@better-auth/scim` 1.7.29 and runs on PGlite and PostgreSQL.

### Before you switch SCIM on

- Assign everyone who uses the paired provider in the directory first. From the moment SCIM is on, the paired provider refuses anyone the directory has not sent.
- Expect a wait. Entra provisions about every 40 minutes after a longer first cycle, and its "provision on demand" sends one person at once, for someone who cannot wait (`docs/superpowers/research/phase-4/identity.md`, "Four decisions, researched", from Microsoft Learn; not run).
- List every domain the directory will send in the paired provider's `domains`. A pushed person whose address is outside them cannot sign in there over SAML: `DOMAIN_NOT_ALLOWED` (see "Who the paired provider admits").
- Keep two owners. An owner or an administrator the directory has not linked still signs in and is shown as not managed.

### The settings

| Setting              | Meaning                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_SCIM_TOKENS`   | One to five tokens, separated by commas or spaces. Each is at least 32 characters, and no two are equal. Set it as a secret file, `AUTH_SCIM_TOKENS_FILE`. |
| `AUTH_SCIM_PROVIDER` | The `id` of the provider the directory's people sign in through, from `AUTH_OIDC_PROVIDERS` or `AUTH_SAML_PROVIDERS`. It must be `trusted`. Not a secret.  |

Set both or neither. The server and the migration refuse to start when one is set alone, when a token is too short, repeated or one of more than five, or when the provider is unknown or not trusted. The message names the setting, never a token (checked by `packages/core/src/config/config.test.ts`: `a SCIM token needs its provider`, `a short token is refused`, `two equal tokens are refused`, `more than five tokens are refused`, `the paired provider must exist and be trusted`, `tokens split on commas and spaces`).

With Compose: set `AUTH_SCIM_PROVIDER` in `deploy/.env`, which `compose.yaml` passes to `migrate` and `app` (read in `deploy/compose.yaml`). Add the tokens as a secret file by the three steps in [`README.md`](README.md#configuration), "Configuration", to both `migrate` and `app`: the migration checks the same settings, so a provider without its tokens stops it (read in `packages/core/src/config/config.ts`, `loadMigrationConfig`). On Kubernetes, set `secrets.scim` to a Secret with the key `auth_scim_tokens`, and `env.AUTH_SCIM_PROVIDER` ([`KUBERNETES.md`](KUBERNETES.md), "Optional Secrets"; checked by `deploy/chart/check.mjs`: `the SCIM Secret reaches both containers`, `AUTH_SCIM_PROVIDER is an accepted env name`).

### What to give the directory

| The directory asks for       | Give it                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| Tenant URL or SCIM base URL  | `<PUBLIC_URL>/api/auth/scim/v2`, for example `https://aios.example.com/api/auth/scim/v2` |
| Secret token or bearer token | One of the tokens in `AUTH_SCIM_TOKENS`                                                  |

Make a token with `openssl rand -hex 32`, which prints 64 characters (not run here).

- Each listed token can list users, and a request with no token or a wrong one is refused with `401` (checked by `scim.test.ts`: `each configured token lists users`, `without a token the list is refused`, `a wrong token is refused`).
- A token can read and write users and list groups, and cannot write a group: that answers `403` (checked by `scim.test.ts`: `the token cannot write groups and can list them`). Group reads are allowed because a directory may list groups while it tests the connection, and an empty list is a quieter answer than `403`. Which directories do so was not run.
- A create sent as a directory sends it, with no browser origin and no cookie, makes the person (checked by `scim.test.ts`: `a create through the app makes a user`).
- `/ServiceProviderConfig` answers without a token, as SCIM asks of discovery (checked by `scim.test.ts`: `discovery answers without a token`). `/Schemas` and `/ResourceTypes` were not run.
- Without the settings every SCIM path answers `404`, discovery included (checked by `scim.test.ts`: `with SCIM off every SCIM path answers 404`).
- Requests are limited to 1000 per 10 seconds from one address on one path, so a directory's first sync is not slowed by the default of 100 (the ceiling read in `apps/server/src/auth/auth.ts`, `rateLimit.customRules`; checked by `scim.test.ts`: `150 creates in a row from one address are not rate limited`, `150 reads of one person from one address are not rate limited`).

### Where the token is kept

- Only in the setting. The server hands the tokens to the plugin as code-defined credentials, which it compares in memory and never writes to the database (read in `apps/server/src/auth/scim.ts`, `buildScim`, and in `@better-auth/scim` 1.7.29, `dist/index.mjs`, `createSCIMConnectionMiddleware`). The plugin's own stored tokens are not used: each must expire (read in `@better-auth/scim` 1.7.29, `dist/index.mjs:2420`, where a stored credential's `expiresAt` is a required date), and an expired token would silently stop deactivations.
- Never in the log. A refused token is one log line, `scim: a request was refused for its token`, with nothing of the request (checked by `scim.test.ts`: `no token reaches the log`, `a refused token is logged without the token`).

### Rotating and revoking a token

To rotate: add the new token to `AUTH_SCIM_TOKENS` and restart, switch the directory to it, then remove the old one and restart. To revoke a token, remove it and restart. The server reads the tokens only when it starts (read in `apps/server/src/auth/scim.ts`, `buildScim`). Each of these restarts locks every personal space, as any restart does ([`README.md`](README.md), "Locking").

### What a push does

The directory's people are matched to their accounts here by address and by the directory's record, as below. `scim.test.ts` names the tests; its paired provider is a SAML one with `join` `invite` and `defaultRole` `editor`.

- A person the directory sends who has no account here is a member at once, with the paired provider's `defaultRole`, whatever its `join` says. The audit log gets "Added by the directory" with the role (checked by `scim.test.ts`: `a pushed person is a member at once with the default role, whatever the join rule`).
- An existing person whose address is in the paired provider's `domains` is linked, not made again. They keep their role, name and address, and the audit log gets "Linked to the directory" with their role (checked by `scim.test.ts`: `an existing member on the provider's domains is linked and keeps their role, name and address`).
- An existing person outside those domains is not linked: the push answers `409` with `scimType` `uniqueness` (checked by `scim.test.ts`: `an existing person outside the domains is not linked`).
- An owner or an administrator is linked only when the push's `externalId` is the id they already sign in with at the paired provider, for SAML their NameID. Otherwise `409` `uniqueness`. See "Linking an owner or an administrator" (checked by `scim.test.ts`: `an owner or administrator is linked only by the id they sign in with`).
- An address whose account the directory deactivated is not taken by a push with another `externalId`: `409` `uniqueness` until an administrator releases the address. See "When the directory deactivates someone".
- A person an administrator removed stays removed: the push answers `201` and they get no membership back (checked by `scim.test.ts`: `a member an administrator removed stays removed when the directory pushes them`).
- The directory must send an `externalId` with each person. A person whose record has none cannot sign in at the paired provider, because the server asks the plugin for the active record by that id (read in `apps/server/src/auth/sso-rules.ts`, `resolveUser`).

### What the directory can and cannot change

- It ends and restores access: a person whose record is inactive is refused at the paired provider with `ACCOUNT_DISABLED` (checked by `scim.test.ts`: `a person whose directory record is inactive is refused at the paired provider`).
- It never sets a name or an address here, for the people it created too. A change answers `200` and is kept on the directory's own record, which a `GET` of the person shows, and the account keeps its old name and address (checked by `scim.test.ts`: `the directory cannot change a person's email or name`, `a person the directory created and an owner then made an administrator keeps their address`). So a person renamed in the directory keeps the old name and address here. They still sign in, by their NameID.
- The token is a way to add a member with the default role, and to end or restore the access of anyone the directory sent. It is not a way to sign in as anyone, and it cannot move an address to one its holder controls (the tests above). A person it creates has no password and is mailed no reset link, so a pushed address at a mailbox the token's holder reads gives them no way in (checked by `deprovision.test.ts`: `a person with no password gets no reset link, pushed or returned`).

### Who the paired provider admits

With SCIM on, the paired provider admits only people the directory has sent. Anyone else, a new person, an invited person or an existing member, ends at `/sign-in?error=DIRECTORY_NOT_PROVISIONED`, and nothing is made (checked by `scim.test.ts`: `someone the directory has not sent is refused at the paired provider`). The page says the directory has not sent their account yet (checked by `apps/web/src/pages/sign-in.test.ts`; tested against Keycloak 26.8.2 by `apps/web/e2e/directory.spec.ts`: `a person the directory has not sent sees why`, run locally on 2026-12-02; CI run id: 47014324577). Other providers, passwords and passkeys are not affected (checked by `scim.test.ts`: `another provider still follows its join rule`).

A person the directory sent signs in at the paired provider, SAML or OpenID Connect, even when the NameID is not their `externalId` and an OpenID Connect provider has not verified the address (checked by `scim.test.ts`: `a pushed person signs in through the paired SAML provider`, `a pushed person signs in through a paired OpenID Connect provider`; tested against Keycloak 26.8.2 by `apps/web/e2e/saml.spec.ts`: `a person the directory sent signs in at Keycloak's SAML form`, run locally on 2026-12-02; CI run id: 47014324577). One who already signed in there under another NameID is refused with `ACCOUNT_EXISTS` (checked by `scim.test.ts`: `a pushed person who has this provider's account under another NameID is not linked`). A pushed person whose address is outside the paired provider's `domains` cannot sign in there over SAML, which never verifies an address, until the domain is listed: `DOMAIN_NOT_ALLOWED` (checked by `scim.test.ts`: `a pushed person outside the paired provider's domains cannot sign in there`). Over OpenID Connect such a person signs in only when the provider verified the address (read in `apps/server/src/auth/sso-rules.ts`, `resolveUser`).

An owner or an administrator the directory has not sent still signs in at the paired provider, as before SCIM was on (checked by `scim.test.ts`: `an owner and an administrator the directory has not sent still sign in at the paired provider`). The directory cannot end their access.

The Members page shows "Managed by the directory" beside each person the directory has sent: the directory can end their access (tested against Keycloak 26.8.2 by `apps/web/e2e/directory.spec.ts`: `a pushed person is marked as managed by the directory`, run locally on 2026-12-02; CI run id: 47014324577). Nobody else carries it (checked by `scim.test.ts`: `an existing member on the provider's domains is linked and keeps their role, name and address`).

### Linking an owner or an administrator

1. They sign in through the paired provider once. That writes the id they sign in with, the NameID for SAML.
2. In the directory, map the `externalId` it sends and the provider's NameID to one attribute. For Entra that is `objectId` (from memory; not run against Entra).
3. The directory's next push links them (checked by `scim.test.ts`: `an owner or administrator is linked only by the id they sign in with`).

Under an Entra OpenID Connect provider they cannot be linked: the provider's account key is the token's `sub`, which differs for each application and so can never equal a directory attribute (`docs/superpowers/research/phase-4/identity.md`, the row on `sub`, from Microsoft Learn; not run). Raise a person to administrator only after their first sign-in: one raised before it is refused at the paired provider with `ACCOUNT_EXISTS` until an owner lowers them again (checked by `scim.test.ts`: `an owner or administrator is linked only by the id they sign in with`). A rewritten `externalId` lets nobody else in as them (checked by `scim.test.ts`: `rewriting a linked administrator's externalId lets nobody else in`).

### When the directory deactivates someone

`deprovision.test.ts` is `apps/server/src/auth/deprovision.test.ts`. It sends requests through the app, on PGlite and PostgreSQL. Its person is an editor with a password whom a push has linked, in a team, signed in, with their personal space unlocked and an app connected.

- One request ends everything. A `PATCH` that sets `active` false answers `200`, and at once: their sessions are gone, their unlocked key is dropped, their app's refresh token is refused and its unexpired access token is refused at `/mcp`, they are banned, their membership, teams, password, passkeys and every provider's link are deleted, and the invitations they sent and nobody has accepted are cancelled. The audit log gets "Removed by the directory" with the role they held and the number of apps they had connected. They are listed under "Removed members" (checked by `deprovision.test.ts`: `one request ends everything`; the passkeys by `apps/server/src/auth/passkeys.test.ts`: `a deprovisioned person's passkey is gone and stays gone`). Okta's body, a `PUT` with `active` false and a `DELETE` do the same (checked by `deprovision.test.ts`: `Okta's body does the same`, `a PUT with active false does the same`, `a DELETE does the same`).
- All of it happens in the plugin's one transaction. A deactivation that fails part way answers `500` and changes nothing but the unlocked key, which is dropped either way (checked by `deprovision.test.ts`: `a deactivation that fails changes nothing`, on both engines). The same deactivation sent twice writes one audit row (checked by `deprovision.test.ts`: `the same deactivation twice writes one audit row`).
- Every sign-in method is closed, not only the paired provider: another trusted provider of their domain refuses them with `ACCOUNT_DISABLED` (checked by `deprovision.test.ts`: `after a deactivation another trusted provider of the domain refuses them`). A person the directory creates with `active` false is banned at once and is never a member (checked by `deprovision.test.ts`: `a push created inactive leaves a person who cannot sign in anywhere`).
- A deactivated person is left as an administrator's removal leaves one: banned, signed out, no membership, no teams, no live app connection, no pending invitation of theirs and no unlocked key (checked by `deprovision.test.ts`: `a removed member and a deprovisioned one are left alike`). The deactivation also deletes the password and provider links, which a removal keeps.
- Entra sends `active` false when a person is unassigned from the application, soft-deleted or blocked from signing in, and a `DELETE` only at the hard delete about 30 days later (`docs/superpowers/research/phase-4/identity.md`, from Microsoft Learn, "How provisioning works"; not run against Entra). So a short block in Entra costs the person what the next point lists.
- Reactivation (`active` true) lifts only a ban the directory set. The person returns as a member with the paired provider's `defaultRole`, whatever they held before, with no teams and no password, and signs in again through the paired provider, which links them anew. Their old sessions stay gone, even within the minute the browser's session cookie is cached: an old cookie answers `401`, and approves neither an app's connection nor the desktop app. A password reset link mailed before the deactivation no longer works, and they get no new one: a reset link is mailed only to a person who has a password, and the request answers as it does for an unknown address (checked by `deprovision.test.ts`: `a person with no password gets no reset link, pushed or returned`). The audit log gets "Added by the directory" (checked by `deprovision.test.ts`: `reactivation brings the person back with the default role, no teams and no credentials`, `a reset link mailed before a deactivation does not work after a reactivation`). For anyone who joined after their session began, a returning person or one who joined at their first sign-in, the server reads the session from the database on each request until they sign in again (read in `apps/server/src/http/session.ts`, `memberGate`). An administrator's removal stands: reactivation does not undo it (checked by `deprovision.test.ts`: `reactivation does not undo an administrator's removal`).
- The directory never deactivates the only owner. A `PATCH`, `PUT` or `DELETE` that would leave no owner answers `400` with `scimType` `mutability` and the `detail` `The only owner cannot be deactivated. Make a second owner first.`, and changes nothing: the owner stays signed in with their space unlocked. The audit log gets "The directory was refused", and the server logs `scim: the directory tried to deactivate the only owner and was refused` (checked by `deprovision.test.ts`: `the only owner is not deactivated`). Entra shows that `detail` in its provisioning log and Okta in its task list (from memory; not run). Whether either retries is not known. Keep two owners: one of two is deactivated like anyone and returns with the default role (checked by `deprovision.test.ts`: `one of two owners is deactivated, and returns with the default role`). The owner made at setup also loses the global administrator role, so after a reactivation they sign in through the paired provider as a plain member (checked by `deprovision.test.ts`: `the setup owner, deactivated and reactivated, signs in through the paired provider as a member`). Two owners deactivated at once leave one (checked by `deprovision.test.ts`: `two owners deactivated at once leave one owner`, PostgreSQL only).
- A push of a deactivated person's address under another directory id answers `409` `uniqueness`, before and after the directory deletes their record, until an administrator releases the address: in Members, under "Removed members", "Release the address" on their row (checked by `deprovision.test.ts`: `a reused address with another directory id is refused until it is released`; the page by `apps/web/e2e/directory.spec.ts`: `an administrator releases a deactivated person's address`, tested against Keycloak 26.8.2, run locally on 2026-12-02; CI run id: 47014324577). Releasing deletes the directory's record of them, so the directory can send the same `userName` again, and gives the old account the address `released-<id>@released.invalid` (checked by `deprovision.test.ts`: `releasing an address deletes the directory's record of it`). An account named by its address, as a person pushed with no `displayName` is, is renamed "Released account" (checked by `deprovision.test.ts`: `a release renames an account named by its address, in any case`). The audit log gets "Released an address". Only a person the directory deactivated can be released, and only once: the button leaves their row and a second release answers `404` (checked by `deprovision.test.ts`: `an address is released only for a person the directory deactivated`, `a reused address with another directory id is refused until it is released`). Releasing also deletes the plugin's record that the old `externalId` belonged to the account, so a later push of that `externalId` with the address makes a new person, and the released account stays banned under its placeholder address (checked by `deprovision.test.ts`: `after a release, a push of the old directory id makes a new person`).
- Their personal notes stay, locked, through a deactivation and a release, until an administrator deletes them in Members, under "Removed members" (checked by `deprovision.test.ts`: `one request ends everything`, `a reused address with another directory id is refused until it is released`).

## Passkeys

`passkeys.test.ts` is `apps/server/src/auth/passkeys.test.ts`. It signs in through the app with a software authenticator (`apps/server/src/testing/soft-authenticator.ts`), on PGlite and PostgreSQL, with `@better-auth/passkey` 1.7.29. No browser and no real authenticator is involved.

### Before you switch it on

- A passkey signs in without the identity provider. The provider's own rules, such as its second factor or its conditional access, never see that sign-in (read in `@better-auth/passkey` 1.7.29, `dist/index.mjs`, `verifyPasskeyAuthentication`: the session comes from the `passkey` row alone). An organization that relies on its provider's rules leaves passkeys off.
- A passkey is bound to `PUBLIC_URL`'s host. Changing the host makes every passkey useless, and people add new ones (from memory of the WebAuthn rule that a credential belongs to one relying-party id; not run). Only `PUBLIC_URL`'s own origin is accepted, even though the server trusts each OpenID Connect provider's origin for other requests (checked by `passkeys.test.ts`: `a ceremony from a provider's origin is refused though that origin is trusted`).

### The switch

- `AUTH_PASSKEYS=true` lets people add a passkey and sign in with it. With Compose, set it in `deploy/.env`, which `compose.yaml` passes to `migrate` and `app` (read in `deploy/compose.yaml`). On Kubernetes, set `env.AUTH_PASSKEYS` ([`KUBERNETES.md`](KUBERNETES.md); checked by `deploy/chart/check.mjs`: `AUTH_PASSKEYS is an accepted env name`). It is off by default, and anything but `true` or `false` stops the server at start (checked by `packages/core/src/config/config.test.ts`: `AUTH_PASSKEYS is false unset, true when true, and refused otherwise`).
- Off, every passkey path answers `404` and `/api/sign-in-options` says `"passkey": false` (checked by `passkeys.test.ts`: `with passkeys off every passkey path answers 404, and sign-in options say so`). The table is made either way, so switching it on needs no migration (read in `apps/server/src/auth/auth.ts`: the plugin is always registered).
- The standalone desktop app has no passkey paths (checked by `apps/server/src/standalone.test.ts`: `standalone has no passkey paths`).

### What a passkey needs

- The authenticator must verify the person, with a PIN or a fingerprint, so a security key with no PIN cannot be used (checked by `passkeys.test.ts`: `a passkey that did not verify the user is refused`). The passkey must be one the device keeps for this site, a discoverable credential (read in `apps/server/src/auth/passkeys.ts`; not run in a browser).
- Adding one needs a sign-in from the last 10 minutes, and a session (checked by `passkeys.test.ts`: `registering needs a sign-in from the last ten minutes`, `registering without a session is refused`). A sign-in with one is recorded as "Signed in" with the method `passkey`, and adding one as "Added a passkey" (checked by `passkeys.test.ts`: `a signed-in person registers a passkey and signs in with it`).
- A passkey sign-in that started from an app's connection request continues to the consent page (checked by `passkeys.test.ts`: `a passkey sign-in continues an app's authorize request`).
- A person held for a password change who signs in with a passkey is still held until they choose a password (checked by `passkeys.test.ts`: `a held person who signs in with a passkey is still held`).
- A passkey never unlocks a personal space. It opens only with its passphrase or a recovery code (read in `apps/server/src/http/routes/personal.ts`).
- Passkey sign-in has no rate rule of its own: four quick starts from one address are answered (checked by `apps/server/src/auth/attempt-limits.test.ts`: `four passkey sign-in starts in 10 seconds from one address are not rate limited`). It checks no password, so no per-account count applies.

### In the browser

`passkey.spec.ts` is `apps/web/e2e/passkey.spec.ts`. It was tested in Chromium with a virtual authenticator, a platform one that keeps its keys and verifies the person. Safari, Firefox and a real authenticator: not run. Run locally on 2026-12-02; CI run id: 47030284250.

- With passkeys on, the sign-in page offers "Sign in with a passkey", and the account menu links the Passkeys page beside "Connected apps". There a person names and adds a passkey, sees each one's name and the date it was added, and removes one after a confirmation (checked by `passkey.spec.ts`: `a person adds a passkey, signs out and signs in with it`, `a removed passkey no longer signs in`). A removed passkey's sign-in ends on the sign-in page with "That passkey did not sign you in. It may have been removed. Sign in another way." (the same test).
- Adding a passkey with a session older than 10 minutes shows "Sign in again to add a passkey." with a link to the sign-in page (read in `apps/web/src/pages/Passkeys.tsx`; not run in a browser).
- A person who closes the browser's passkey prompt sees nothing (read in `apps/web/src/passkey.ts`, `cancelled`; not run).
- The Passkeys page has no accessibility violations axe finds, for the list and the confirmation (checked by `passkey.spec.ts`: `the passkeys page has no accessibility violations`).

### The desktop app

The desktop app's own window cannot make or use a passkey: Electron refuses public-key credentials on its `app://` origin (`docs/superpowers/research/phase-4/identity.md`, "Passkeys"; run on macOS only). So that window offers no passkey button, no Passkeys link and no Passkeys page, and the removal notice names the page without linking it. The rule is checked by `apps/web/src/passkey.test.ts`: `the desktop window offers no passkey`, for the `app:` protocol. The pages' use of it is checked by `passkey.spec.ts`: `a window that cannot use passkeys offers no passkey page, link or button`, in a Chromium page with `PublicKeyCredential` removed, which stands in for the desktop window (the `app:` window itself: not run). In connect mode the app signs in in the system browser at the server's address, where a passkey sign-in goes on to the approval page (checked by `passkey.spec.ts`: `a desktop sign-in with a passkey reaches the approval page`; the app's side, inferred from the same research page, not run). A passkey sign-in that carries the desktop app's query is refused (checked by `apps/server/src/auth/desktop.test.ts`: `a passkey sign-in that carries the desktop query is refused`).

### What removes passkeys

The audit log gets "Removed a passkey" with who removed it, `by`, and how many went. Each of these is checked by `passkeys.test.ts`:

- The person removes one of their own on the Passkeys page, which is also the way for a lost one: sign in another way and remove it. Nobody removes another's that way (`a person removes their own passkey and cannot remove another's`; the page by `passkey.spec.ts`: `a removed passkey no longer signs in`).
- Changing the password, a reset by mail and an administrator's reset remove all of the person's passkeys, since whoever knew the old password may have added one (`changing the password removes the passkeys`, `a reset by mail removes them`, `an administrator's reset removes them`). A reset by mail is recorded with `by` `password`, as the app connections it ends are.
- An administrator removes them in Members, for a person who lost a device, with "Remove passkeys" on their row: `DELETE /api/admin/users/<id>/passkeys` (the page by `passkey.spec.ts`: `an administrator removes a member's passkeys and the member is told`). Only an owner removes an owner's or an administrator's, nobody uses it on their own, and an editor or a member cannot use it (`an administrator removes a member's passkeys, and the member is told`, `only an owner removes an owner's or an administrator's passkeys`, `nobody uses the administrator's route on their own passkeys`, `an editor and a member cannot remove anyone's passkeys`). The person is told in the app: `/api/me` says `passkeysRemoved` until they add a passkey again, and every page shows a notice meanwhile (the notice by `passkey.spec.ts`, the same test) and, where mail is set up, by mail with the subject "Your passkeys were removed". A mail that fails is logged and the removal stands (`a mail that fails leaves the removal standing`). Their sessions are not ended: removing the member does that. A removal with nothing to remove tells nobody (`a removal with nothing to remove tells nobody`).
- Removing a provider in the app removes the passkeys of everyone who signed in through it but the owner removing it, recorded with `by` `provider` (checked by `apps/server/src/auth/providers.test.ts`: `removing a provider signs its people out and keeps the owner in`).
- A directory deactivation or delete removes them with the rest of the person's credentials (`a deprovisioned person's passkey is gone and stays gone`; the delete through the same code, read in `apps/server/src/auth/end-access.ts`).

Removing a member keeps their passkeys, and their ban refuses them (checked by `passkeys.test.ts`: `a banned person's passkey is refused`). A removed passkey stays on the person's device, where it no longer works: the server answers `PASSKEY_NOT_FOUND` (checked by `passkeys.test.ts`: `a deprovisioned person's passkey is gone and stays gone`). A passkey on a lost device still needs that device's own unlock, since every sign-in asks the authenticator to verify the person (checked as above for the server's side; the device's unlock is the authenticator's, not run).

## Providers in the app

`providers.test.ts` is `apps/server/src/auth/providers.test.ts`. It signs answers with the same mock provider as `saml.test.ts`, on PGlite and PostgreSQL. `identity.spec.ts` is `apps/web/e2e/identity.spec.ts`: an owner uses the Identity page against Keycloak 26.8.2, with the realm's second SAML client, `http://localhost:8787/saml/kc-ui`, and its user `finn`. Run locally on 2026-12-02 on PGlite and PostgreSQL; CI run id: 47030284250. `identity.test.ts` is `apps/web/src/pages/identity.test.ts`.

### Who may

- The Identity link is in the navigation for an owner only. An administrator who opens `/identity` gets the not-found page (checked by `identity.spec.ts`: `an administrator has no Identity link and gets the not-found page`).
- Only an owner. `GET`, `POST`, `PUT` and `DELETE` on `/api/admin/providers` answer `404` for an administrator, an editor and a member, as if the routes were not there (checked by `providers.test.ts`: `an administrator, an editor and a member are told the routes are not there`).
- The single sign-on plugin's own seven provider paths, `/api/auth/sso/register`, `/sso/providers`, `/sso/get-provider`, `/sso/update-provider`, `/sso/delete-provider`, `/sso/request-domain-verification` and `/sso/verify-domain`, answer `404` to everyone, an owner included (checked by `providers.test.ts`: `the plugin's own provider paths are closed`). The last two are not served at all while domain verification is off, which it is (read in `@better-auth/sso` 1.7.29, `dist/index.mjs`, where the plugin lists its endpoints): they are closed in case it is switched on.
- Behind those, two more checks: the plugin lets only an owner register a provider, even from inside the server (checked by `providers.test.ts`: `an administrator cannot register through the plugin even server-side`), and it refuses a change or a removal that does not come through the owner's routes (checked by `providers.test.ts`: `the plugin refuses a change or removal made outside the owner's routes`).

### SAML only

An owner adds SAML providers only. An OpenID Connect provider has a client secret, which in the deployment is a mounted file. Stored, it would be plain text in the database and in every backup. OpenID Connect providers stay in `AUTH_OIDC_PROVIDERS`.

### What an owner gives

The same fields as one `AUTH_SAML_PROVIDERS` entry (see "The setting"), checked by the same parser, so an owner's entry meets every rule a deployment's does: `trusted` must be `true`, the certificate must be one Node can read. A refused entry answers `400` with `INVALID` and the failing field, such as `certificate`, never its value (checked by `providers.test.ts`: `a bad certificate is refused with its field`). The addresses to give the provider are the ones in "What to give the provider", with the provider's `id`, and the routes return them.

What follows is checked by `providers.test.ts`:

- A stored provider signs people in under the rule it was saved with: its `join`, its `domains` and its `defaultRole` (`an owner adds a SAML provider and people sign in through it`, `a stored provider's rule is the one it was saved with`). Everything in "What is fixed" applies to it, SHA-1 included (`a SHA-1 answer through a stored provider is refused`).
- The provider's certificate can be replaced while people sign in through it, and the same people keep their accounts (`the certificate can be replaced while people are linked`). To rotate without a gap, list both certificates, then remove the old one.
- Its entity ID cannot change while anyone has signed in through it: `409` `IN_USE` (`the entity ID cannot change while people are linked`). Nor can its sign-in URL: the plugin counts the provider's sign-in address as part of who it is (run once while planning this task, recorded in the research record under "Identity plan, Task 8"; through the page, checked by `identity.spec.ts`: `while finn is linked its sign-in URL cannot change, and a change of label alone keeps his sign-in working`). To move people to a new entity ID or sign-in URL, add a second provider and remove the first.
- A certificate past its date is not refused by our check, which reads only that the text is a certificate (read in `packages/core/src/config/providers.ts`). The routes return each certificate's end date, and the page marks one already past "(expired)" (checked by `identity.test.ts`: `marks a certificate already past as expired, and only that one`). Whether `samlify` refuses an answer signed with an expired certificate: not run.

### The Identity page

An owner manages all of this at `/identity`, linked as "Identity" in the navigation. It shows:

- Sign-in methods: whether passwords and passkeys are on, each set by the deployment.
- Provisioning: whether SCIM is on, its address and the provider it is paired with. Never a token.
- Identity providers: every provider. A deployment's is marked "set by the deployment" and has no controls. A stored one has Change and Remove. One the server reads as invalid has Remove only (checked by `identity.test.ts`: `offers nothing for a deployment's, Remove alone for an invalid one, both otherwise`).

The add form has the fields of one `AUTH_SAML_PROVIDERS` entry, the certificate as a text area, and a required box: "Whoever controls this provider can sign in as anyone with an address in these domains." Once saved, the page shows our entity ID, ACS address and metadata address to give the provider, and the list keeps them on the provider's line (checked by `identity.spec.ts`: `an owner adds Keycloak as a SAML provider and a person signs in through it`). An owner who adds Keycloak this way can at once be signed in through it by a new person on its domain, who joins as a member, and the sign-in page shows its button (checked by `identity.spec.ts`: `an owner adds Keycloak as a SAML provider and a person signs in through it`). A refusal names the field: for `certificate`, "That is not a certificate. Paste the PEM text, from BEGIN CERTIFICATE to END CERTIFICATE." (checked by `identity.test.ts`). The page sends `trusted` as whether the box is ticked, and the browser will not submit the form unticked. The server is the check: a request without `trusted`, or with `false`, is refused with that field (read in `packages/core/src/config/providers.ts`, `trusted: z.literal(true)`; a page that left it out failed the first `identity.spec.ts` test at the save, showing the refusal for `trusted`: run locally on 2026-12-02, not in CI).

Change starts from the provider's saved values, its certificates and attribute names included: the routes return those for a stored provider, and nothing else that a deployment's provider does not already show (checked by `providers.test.ts`: `an owner adds a SAML provider and people sign in through it`). A change of the label alone keeps the rest, and people still sign in through the provider (checked by `identity.spec.ts`: `while finn is linked its sign-in URL cannot change, and a change of label alone keeps his sign-in working`).

Remove asks first. It says that everyone else who signed in through the provider is signed out and loses their app connections and passkeys, that an owner who signed in through it stays signed in here and is signed out everywhere else, and that the server refuses while an owner or administrator has no other way to sign in (the last sentence read in `apps/web/src/pages/Identity.tsx`; no test asserts it). After it the sign-in page no longer shows the provider (checked by `identity.spec.ts`: `the owner removes it and the button is gone`; for the confirmation's present wording, run locally on 2026-12-02; CI run id: 47036844208). If a removal fails part way, the page reads the list again, so the provider shows as not valid with Remove only (checked by the same test, with the server's answers replaced in the browser). axe passes on the list (with no stored provider, a stored one and an invalid one), the add form, the screen after a save and the remove confirmation (checked by `identity.spec.ts`: `the identity page has no accessibility violations` and the add and remove tests). The Change form and a refused save are not checked by axe.

### Where it is kept

A stored provider is a row in the database (`auth."ssoProvider"`), so it is in every backup. It holds no secret: an identity provider's signing certificate is public. Anyone who can write to the database can change a row, so the server reads the row's join rule and default role on every sign-in and refuses a value it does not write. A row whose join rule is not `auto` or `invite`, or whose default role is not `member` or `editor`, admits nobody (`UNKNOWN_PROVIDER`), is left off the sign-in page, and is listed for the owner as invalid so they can remove it (checked by `providers.test.ts`: `a stored rule the server did not write is refused`).

### When a stored and a deployment provider share an id

The deployment's wins: an owner cannot add a provider with a deployment provider's `id` (`409` `ID_TAKEN`, checked by `providers.test.ts`: `a deploy-time id cannot be stored`). If the deployment later adds an `id` that is already stored, the server refuses to start with `Provider id "<id>" is set by the deployment and is also stored. Rename the deployment's.` (checked by `providers.test.ts`: `the server refuses to start with a stored id the deployment also sets`; that `main.ts` runs the check at start: read). A stored provider is never the one SCIM is paired with: `AUTH_SCIM_PROVIDER` must name a deployment provider (checked by `packages/core/src/config/config.test.ts`), and the deployment's provider is looked up first (read in `apps/server/src/auth/sso-rules.ts`). A row written to the database with a deployment's `id` cannot be changed or removed through the owner's routes either: they answer `404`, and the deployment provider's people keep their accounts and sessions (checked by `providers.test.ts`: `a deployment's id is not changed or removed through the owner's routes`).

### Removing a provider

Removing a provider first closes it: from then on every sign-in through it is refused with `UNKNOWN_PROVIDER`, a linked person's included, and makes no session (checked by `providers.test.ts`: `a sign-in during a removal is refused and leaves no session`). Then it signs out everyone who signed in through it, ends their app connections and removes their passkeys. The app's routes refuse their sessions at once, even one the browser still holds in its one-minute session cache (checked by `providers.test.ts`: `removing a provider signs its people out and keeps the owner in`, with the cache cookie kept). An owner who signed in through it keeps the session they removed it from, and only their other sessions end: their app connections and passkeys stay. An owner who did not is not signed out at all (read in `apps/server/src/auth/providers.ts`, `removeProvider`, which ends sessions only for people with an account through the provider, and skips the connections and passkeys of the owner who removes it). Then the provider and every account made through it are deleted, and those people's sessions are deleted once more, for a listed person who signed in again another way, by password or passkey, while the removal ran (checked by the same test as the close, which adds such a session itself). The audit log gets "Removed an identity provider" with how many people had signed in through it (checked by `providers.test.ts`: `removing a provider signs its people out and keeps the owner in`).

They stay members. Someone with a password still signs in with it: the removal deletes only the accounts made through the provider (read in `@better-auth/sso` 1.7.29, `dist/index.mjs`, `deleteSSOProvider`). A member with no other way in is linked again by a trusted provider that owns their address's domain, such as the provider's replacement (checked by `providers.test.ts`: `a person whose provider was removed signs in through its replacement`). An owner or an administrator is never linked by address, and a reset by mail needs a password, so the server refuses to remove a provider while an owner or administrator has no account but one through it: `409` `ONLY_WAY_IN` with how many, never who, before anything changes, and the provider keeps signing people in. The page says, for two of them, "2 owners or administrators sign in only through this provider and would be locked out. Another owner must first change each of them to member: see "Removing a provider" in deploy/IDENTITY.md." Nothing gives such a person another way in while they hold the role: no path gives a password to a person who has none (a reset by mail and an administrator's reset both refuse), and no other provider links an owner or an administrator by address (read in `apps/server/src/auth/membership.ts`, `adminResetPassword`, and `apps/server/src/auth/sso-rules.ts`, `resolveUser`). The way through is the role. Another owner changes each of them to member. The app has no page for this, so it is Better Auth's `POST /api/auth/organization/update-member-role` with `{ "memberId": ..., "role": "member" }`, sent with that owner's session (read in `apps/server/src/auth/auth.ts`; tested through the server's API by `membership.test.ts`: `an owner can change a peer administrator's role and a global administrator's`; not run from a browser). Then remove the provider. Each signs in through a trusted provider that owns their address's domain, such as the replacement, and the owner gives the role back. A sole owner in this position first makes a second owner the same way. The whole sequence: not run. A member in the same position does not block it (checked by `providers.test.ts`: `a provider that is an owner's only way in is not removed`; the page's sentence by `identity.test.ts`: `says how many owners or administrators a removal would lock out`).

The sign-outs come before the delete. A removal that fails before the delete leaves the provider and its accounts, closed: it admits nobody, is left off the sign-in page, lists as invalid, has already signed people out, and can be removed again (checked by `providers.test.ts`: `a removal that fails leaves the provider`). The audit row is written last. If writing it fails after the delete, the route answers `500`, the provider and its accounts are gone, a second removal answers `404`, and no "Removed an identity provider" row is written; the server logs the failed request (read in `apps/server/src/auth/providers.ts` and `apps/server/src/http/app.ts`; not run).

### What the audit log records

"Added an identity provider", "Changed an identity provider" and "Removed an identity provider", each with the owner and the provider's `id`. A change also names the fields that changed and, when a certificate changed, the SHA-256 fingerprints of the certificates now accepted. No row holds a certificate (checked by `providers.test.ts`: `an owner adds a SAML provider and people sign in through it`, `the certificate can be replaced while people are linked`).

## What was run, and what was not

"Run locally" means on one Apple Silicon Mac on 2026-12-02, against the test PostgreSQL container and Keycloak 26.8.2 from CI's pinned image. A CI run id is a run of workflow `CI` on pull request 31. Read a run with `gh run view <id>`.

### Run

- **The server tests,** on PGlite and PostgreSQL, in job `check`: `saml.test.ts`, `saml-algorithms.test.ts`, `sso.test.ts`, `scim.test.ts`, `deprovision.test.ts`, `passkeys.test.ts`, `providers.test.ts`, `attempt-limits.test.ts`, `membership.test.ts` and `desktop.test.ts` in `apps/server/src/auth/`, and `config.test.ts` and `providers.test.ts` in `packages/core/src/config/`, `apps/server/src/standalone.test.ts`, and the web unit tests `identity.test.ts`, `sign-in.test.ts` and `passkey.test.ts` in `apps/web/src/`, which run in the same job (read in `.github/workflows/ci.yml`). Job `check` passed on each of the three pushes: CI runs 47003546534 (commit `3a7b0f0`, SAML and the SCIM endpoint), 47014324577 (commit `b194609`, the directory and deprovisioning) and 47030284250 (commit `680251e`, passkeys and providers in the app).
- **Keycloak 26.8.2 as a SAML provider,** in Chromium, in job `browser`, on PGlite and PostgreSQL: `saml.spec.ts` and `directory.spec.ts` (CI run 47014324577 and 47030284250), `identity.spec.ts` (CI run 47030284250).
- **Passkeys in Chromium with a virtual authenticator,** in job `browser`: `passkey.spec.ts` (CI run 47030284250).
- **The chart's two Secrets and two `env` names,** by `deploy/chart/check.mjs` in job `render` of workflow `kubernetes`, which passed on each push (runs 47003546572, 47014324573 and 47030284255).
- **Run locally only, never in CI:** each break that showed a browser test fails when its behaviour is removed (another certificate for Keycloak, the "Managed by the directory" marker, "Release the address", the passkey sign-in call, the Passkeys page guard, a missing `trusted`), and the capture of the answer Keycloak posted. Each was put back and none was committed.

### Not run

Nobody has run any of these. Each says what to do to run it.

- **Entra ID.** This is the owner's to run or to ask for. It needs a test tenant, a non-gallery enterprise application and a public `https` address for the server.
  1. Set up SAML as in "What to give the provider", with the NameID set to `user.objectid`. Sign in. Check that the NameID that arrives is the object id: the account's `accountId` in `auth.account`.
  2. Set up provisioning with the address and a token from "What to give the directory". Press "Test Connection". Note whether it passes with a token that cannot write groups, and whether Entra lists groups while it tests.
  3. Map `externalId` to `objectId`. Use "provision on demand" for one person, and check that they are a member and can sign in.
  4. Assign a second person and wait for the cycle. Note how long they wait.
  5. Block the first person's sign-in in Entra. Note what request arrives and when, and check "Removed by the directory" in the audit log.
  6. Sign in as an owner through SAML, then let the directory push that owner. Check "Linked to the directory".
  7. With one owner only, unassign that owner. Read what the provisioning log shows for the `400`, and whether Entra sends the request again.
  8. Deactivate a person, then assign a new person with the same address. Read what the log shows for the `409`. Release the address in Members and check that the next cycle creates the new person.
- **Okta, Google Workspace and Authentik.** None was run, for SAML or SCIM. Okta's deactivation body in `deprovision.test.ts` is written from memory, not captured from Okta. To run one: the first five Entra steps, with that product's names.
- **A first SCIM sync of hundreds of people on PostgreSQL.** The tests send 150 creates in a row. To run it: a script that posts 500 users to `/api/auth/scim/v2/Users` on a compose stack, timed, with the server's log read for refusals.
- **PostgreSQL's lock between a sign-in and a provider's removal.** A sign-in through a provider and that provider's removal wait for each other on the provider's row. This was read in `@better-auth/sso` 1.7.29 (`dist/index.mjs`, `lockSSOProviderForAccountLink`) and measured on PGlite with a one-off script that is not in the repository. To run it: on PostgreSQL, hold a sign-in open inside its transaction, start the removal, and check that the removal waits and then signs that person out.
- **Passkeys in Safari and Firefox, with a platform authenticator such as Touch ID or Windows Hello, behind the proxy.** To run it: start the compose stack with `AUTH_PASSKEYS=true` under an `https` name, add a passkey on the Passkeys page in each browser, sign out, and sign in with it.
- **The desktop app's own window with passkeys on.** The rule that hides the passkey controls is unit-tested for the `app:` protocol, and the pages are tested in Chromium with `PublicKeyCredential` removed as a stand-in. To run it: connect the desktop app to a server with `AUTH_PASSKEYS=true` and check that the window shows no passkey button, link or page.
- **SAML or a passkey from the desktop app's connect mode, end to end.** The browser side is tested, up to the approval page. To run it: connect the desktop app to a server whose only sign-in is Keycloak's SAML, and again with a passkey, and check that the app ends signed in.
- **Signed requests, encrypted assertions, single logout and a sign-in started at the provider.** Not built. A provider that needs one of them cannot be used.
- **A signing certificate past its date.** Whether `samlify` refuses an answer signed with one is not known. To run it: a test in `saml.test.ts` that signs with a certificate whose end date has passed.
- **`/Schemas` and `/ResourceTypes`.** To run it: a test in `scim.test.ts` that sends `GET /api/auth/scim/v2/Schemas` and `/ResourceTypes` through the app with no token and with one, and checks the status and that the body lists the User schema.
- **A change of `PUBLIC_URL`'s host with passkeys registered.** To run it: on a compose stack with `AUTH_PASSKEYS=true`, add a passkey, change `PUBLIC_URL` to another name for the same server, restart, and try to sign in with it; the browser should offer none, and the person adds a new one.
- **`acquireActiveSCIMUserLink` under two requests at once,** a sign-in and a deactivation of the same person. To run it: on PostgreSQL, hold a deactivation open inside its transaction, start a sign-in through the paired provider, and check that the sign-in waits and is then refused.
- **An audit write that fails after a deactivation.** The deactivation stands, and no "Removed by the directory" row is written (read in `apps/server/src/auth/scim.ts`, `scimHandler`; not run). To run it: a test that makes the audit sink throw once after a deactivation commits.

### Known limits

- **A session cookie can outlive its session by up to 60 seconds at Better Auth's own endpoints.** The app's routes, an app's consent and the desktop approval read the session from the database when it may have been ended (checked by `deprovision.test.ts`, `providers.test.ts` and `apps/server/src/auth/membership.test.ts`: `an administrator reset ends a session the cookie cache still carries`). Better Auth's own endpoints that need only a session, such as its session list, still accept the cached cookie until the cache expires (read in `apps/server/src/auth/auth.ts`, `session.cookieCache`; not run). The same held before this work for a removed member.
- **A session made in the same millisecond as the end of the person's sessions is not tested.** The gate rereads a session that is no newer than the stamp (read in `apps/server/src/http/session.ts`, `memberGate`). No test tells "no newer" from "older".
- **The paired provider refuses a pushed person outside its `domains` over SAML.** See "Who the paired provider admits". List every domain the directory sends.
- **Three browser tests each failed once when run locally, and passed on the next run.** `notes.spec.ts`: `an editor creates, edits and finds an org note`, on PostgreSQL. `personal.spec.ts`: `a note opened from the list after a restart asks for the passphrase, then shows the note`, on PGlite. `connector.spec.ts`: `a note the connector writes shows the app in its revisions`, on PGlite. None is an identity test. The cause was not found, and none failed in the three CI runs.
- **The web bundle is 520 kB,** over the 500 kB at which Vite prints a warning (measured: `vite build` on 2026-12-02 printed 520.47 kB and the warning). Nothing fails.

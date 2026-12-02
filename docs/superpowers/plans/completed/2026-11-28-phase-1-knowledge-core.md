# Phase 1: Knowledge Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A self-hosted server with sign-in, three enforced knowledge scopes, an encrypted personal space and a web UI, that starts from one command.

**Architecture:** One TypeScript server (Hono) over PostgreSQL, or over embedded PGlite for the later standalone mode. Access is enforced twice: a policy function in code and forced row-level security in the database. Better Auth owns sign-in and membership in its own schema. Personal notes are encrypted with a per-user key the server holds only while that user's session is unlocked.

**Tech Stack:** Node 24, TypeScript, pnpm workspaces, turbo, Hono, Kysely, PostgreSQL 18, PGlite, Better Auth with `@better-auth/sso`, React with Vite, Vitest, Playwright, Podman.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read it before any task. This plan covers its Phase 1 row and its "Phase 1 tests" section only.

**Research:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md` records what was run. `docs/superpowers/research/better-auth-prototype/` is a working Better Auth 1.7.28 configuration on PGlite. Read `auth.mjs` there before Tasks 5 to 11.

**Revision 2.** Two reviewers checked revision 1. One ran its riskiest claims on PGlite, and the database rules were then run on PostgreSQL 18.7. Their findings are folded in. Items marked **Spike first** were reasoned, not run, and need a ten-minute check before the task builds on them.

**Revision 3 (2026-11-29).** An outside review of the database schema, run from the demo database's catalog, was checked finding by finding against the migrations, the transaction and audit code, Better Auth 1.7.28 and a query plan. The valid findings are folded in: Task 12b is new, and Tasks 11, 12, 13, 16 and 18 each gained a rule. The findings that were wrong or already handled, and the ones left out on purpose, are listed under "Schema review, revision 3" at the end.

## Global Constraints

- **Pinned, tested versions:** `better-auth` 1.7.28, `@better-auth/sso` 1.7.28, `kysely` 0.29.9, `@electric-sql/pglite` 0.6.0. Use Kysely's built-in `PGliteDialect`. Every other dependency is the latest stable at implementation time, exact-pinned in the lockfile.
- **Follow the installed Better Auth, not its skills, where they differ.** In 1.7.28 there is no `getInvitationURL` and no `setUserEmail`. The organization plugin's lifecycle hooks key is `organizationHooks`. Custom rate-limit storage uses `consume`.
- **Better Auth guidance.** Before Tasks 5 and 8 to 11, invoke the skills `better-auth-best-practices`, `better-auth-security-best-practices`, `organization-best-practices` and `email-and-password-best-practices`, and read the matching pages through the Better Auth docs tools.
- **Better Auth column names are camelCase and must be quoted in SQL:** `"userId"`, `"organizationId"`, `"teamId"`, `"impersonatedBy"`, `"activeOrganizationId"`, `"expiresAt"`, `"mustChangePassword"`. Tables: `auth.user`, `auth.session`, `auth.member`, `auth.team`, `auth."teamMember"`, `auth.invitation`, `auth."rateLimit"`.
- **`auth.member.role` can hold several roles separated by commas.** Test membership of a role with `string_to_array(role, ',') && array[...]`.
- **Never call Better Auth inside an open application transaction.** On PGlite an open transaction locks the whole instance and the call hangs. On PostgreSQL the two use different connections and cannot be atomic. Sequence them: claim, act, complete.
- **One organization per deployment.** Organization creation closes when bootstrap completes.
- **Every database test runs on both engines.** PGlite always. PostgreSQL whenever `TEST_PG_URL` is set, which CI always sets. A test that passes on one engine only is a failing test.
- **Application code cannot reach the database except through `withUser` and `withSystem`.** The `Db` type exposes no query handle. A lint rule forbids importing `kysely` outside `packages/core/src/db` and `packages/core/src/testing`.
- **Not found, not forbidden.** Reading or addressing a note the actor may not see returns 404, never 403, so ids do not reveal existence. Error bodies never contain database text.
- **No personal plaintext, passphrase or key bytes in logs.** Routes under `/api/personal`, and any note, search, import or export request that touches personal scope, are excluded from body logging and error reporting. Their responses carry `Cache-Control: no-store`.
- **Workspace packages are listed by name** in `pnpm-workspace.yaml`. No `apps/*` pattern, because the kit's `/3d-brain` skill scaffolds into `apps/3d-brain/`.
- **Existing kit files stay where they are.** Do not move or edit `.claude/`, `.agents/`, `AGENTS.md`, `CLAUDE.md`, `README.md` or `scripts/`, except where a task names the file.
- **Generic.** No personal names, employers or hostnames in code, fixtures, commits or docs. Use `example.com`.
- **Limits:** a note body is at most 1 MiB. An import is at most 50 MiB inflated, 5,000 files and 16 directory levels.
- **Privacy sentence.** Exported once as `PRIVACY_SENTENCE` from `apps/web/src/copy.ts` and shown verbatim wherever the UI introduces or unlocks the personal space: "Your personal notes are encrypted. Administrators cannot read them through this app, and neither can anyone holding the database or a backup. Someone who controls the server itself could."

## Conventions for every task

- **Branch:** `phase-1-knowledge-core`, created in Task 1. One commit per task. Stage only the files the task names.
- **Cycle:** write the task's tests, run them and see them fail for the stated reason, implement, run them and see them pass on both engines, then run the whole suite, then commit. The four checkboxes under each task are that cycle. A task adds its own steps only where something differs.
- **Run commands:** `pnpm --filter @aios/core test <pattern>`, `pnpm --filter @aios/server test <pattern>`, `pnpm --filter @aios/web test`, `pnpm --filter @aios/web e2e`, `pnpm test` for everything except the browser tests.
- **Test lists.** Each test is given as a name and the exact result it asserts. Write one test per line. Where a line gives code, use it as written.
- **A task's implementer sees only that task.** Its Interfaces block names everything it may use from earlier tasks.

## Review Focus

Failure modes the spec implies and a person would hit. Each has a test in the task named.

1. **Passphrase forgotten and every recovery code used.** A clear message that the notes cannot be recovered, and no silent deletion. Tasks 17 and 23.
2. **Two tabs save the same note.** The second save is refused with the current revision, and the unsaved text stays on screen. Tasks 13 and 21.
3. **Server restarts while a user is unlocked.** The next personal request answers "locked", and the UI asks for the passphrase again and keeps unsaved text. Tasks 16 and 23.
4. **Invitation link opened after it expired, or a second time.** A clear message, and no account created. Tasks 9 and 20.
5. **SMTP configured but unreachable.** The invitation is created anyway, the link is shown to the administrator, and a warning says the mail was not sent. Tasks 9 and 24.

## Landing Order

Tasks land in number order. Each task needs only tasks with a lower number. Tasks that may run in parallel once their inputs exist:

```
1 → 2 → 3 → 4 → 5 → 6 → 7
7 → 8, 9          (independent of each other)
9 → 10 → 11
12 → 12b → 13 → 14
7 → 15
8, 10, 11 → 12
12, 13, 14, 15 → 16 → 17 → 18
16 → 19
12 → 20 → 21, 22
22 → 23;  20 → 24
all → 25 → 26
```

Tasks 20 to 25 change what a person sees. Each ends with a check in a real browser before its commit.

## File Structure

```
pnpm-workspace.yaml  package.json  turbo.json  tsconfig.base.json  biome.json  mise.toml
packages/core/src/
  config/{env,config,providers}.ts
  db/{connect,migrate,tx,schema}.ts   db/migrations/NNNN_*.ts
  policy/{actor,policy}.ts
  notes/{repo,search}.ts
  crypto/{aead,pepper}.ts
  keys/{unlock-store,user-keys}.ts
  audit/audit.ts
  transfer/{import,export}.ts
  testing/{engines,suites}.ts          exported as @aios/core/testing
apps/server/src/
  main.ts  migrate-all.ts
  auth/{auth,access,mail,bootstrap,invites,membership,sso-rules}.ts
  http/{app,session,errors}.ts   http/routes/*.ts
  testing/{kit,mock-idp}.ts
apps/web/src/
  copy.ts  api/client.ts  crypto/{kdf,keys}.ts  markdown/render.ts  pages/*.tsx
apps/web/e2e/        fixtures.ts, seed.ts, *.spec.ts, fixtures/{xss,import}/
deploy/              Containerfile, compose.yaml, Caddyfile, up.sh, smoke.sh, initdb/roles.sh, README.md
```

---

### Task 1: Workspace and toolchain

**Files:**
- Create: `pnpm-workspace.yaml`, `package.json`, `turbo.json`, `tsconfig.base.json`, `biome.json`, `mise.toml`, `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/index.ts`, `packages/core/src/index.test.ts`, `.github/workflows/ci.yml`
- Modify: `.gitignore` (add `dist/`, `.turbo/`, `*.tsbuildinfo`, `.pglite/`, `deploy/secrets/`, `playwright-report/`, `test-results/`)

**Interfaces:**
- Produces: root scripts `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`. Package `@aios/core` with an extra export `@aios/core/testing`.

Decisions:
- `pnpm-workspace.yaml` lists exactly `packages/core`, `apps/server`, `apps/web`.
- `mise.toml` pins `node = "24"` and `pnpm`.
- `tsconfig.base.json` sets `strict`, `noUncheckedIndexedAccess`, `module: "NodeNext"`.
- `biome.json` includes only `packages/**`, `apps/server/**`, `apps/web/**` and `deploy/**`. The kit's own JavaScript, including a prebuilt bundle, is out of scope. It carries a `noRestrictedImports` rule forbidding `kysely` outside `packages/core/src/db/**` and `packages/core/src/testing/**`.
- `ci.yml` has one job: install, lint, typecheck, test on Node 24, with a `postgres:18` service, `TEST_PG_URL` set to its superuser URL, and `postgresql-client-18` installed so `pg_dump` matches the server. A browser-test job is added in Task 20.

Tests:
- `core exports a version`: `expect(VERSION).toBe("0.1.0")`.

- [ ] **Step 1:** Create the branch: `git switch -c phase-1-knowledge-core`.
- [ ] **Step 2:** Write the test. Run `pnpm test`. Expected: fails, no workspace.
- [ ] **Step 3:** Create the files above.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm lint`. Expected: pass, and `pnpm lint` reports no file under `.claude/` or `.agents/`.
- [ ] **Step 5:** Commit: "Add the workspace and toolchain".

### Task 2: Configuration and secrets

**Files:**
- Create: `packages/core/src/config/env.ts`, `config/providers.ts`, `config/config.ts`, and a `.test.ts` beside each

**Interfaces:**
- Produces:
  - `readEnv(name: string, env?: NodeJS.ProcessEnv): string | undefined`
  - `class ConfigError extends Error`
  - `type OidcProvider = { id: string; issuer: string; clientId: string; clientSecret: string; domains: string[]; join: "auto" | "invite"; defaultRole: "member" | "editor"; trusted: boolean; label: string }`
  - `parseProviders(json: string | undefined): OidcProvider[]`
  - `type Config = { publicUrl: string; engine: "postgres" | "pglite"; databaseUrl?: string; authDatabaseUrl?: string; migrateDatabaseUrl?: string; pgliteDir?: string; authSecrets: string; passwordLogin: boolean; oidcProviders: OidcProvider[]; smtp?: { url: string; from: string }; bootstrap?: { email: string; password: string }; personalKeyPepper: Buffer; personalIdleSeconds: number; clientIpHeader: string }`
  - `loadConfig(env?: NodeJS.ProcessEnv): Config`
  - `isLocalhost(url: string): boolean`

Variables: `PUBLIC_URL`, `DATABASE_URL` (connects as `aios_app`), `AUTH_DATABASE_URL` (as `aios_auth`), `MIGRATE_DATABASE_URL` (as `aios_owner`), `PGLITE_DIR`, `BETTER_AUTH_SECRETS`, `AUTH_PASSWORD_LOGIN` (default `true`), `AUTH_OIDC_PROVIDERS` (a JSON array), `SMTP_URL`, `SMTP_FROM`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `PERSONAL_KEY_PEPPER` (base64, exactly 32 bytes), `PERSONAL_IDLE_SECONDS` (default 900, allowed 60 to 3600), `CLIENT_IP_HEADER` (default `x-real-ip`). Each may instead be given as `NAME_FILE` holding a path. `engine` is `pglite` when `PGLITE_DIR` is set and `DATABASE_URL` is not. `defaultRole` defaults to `member` and `trusted` to `false`.

Tests:
- `reads NAME_FILE`: a file holding `"s3cret\n"` gives `"s3cret"`.
- `both NAME and NAME_FILE is an error`: throws `ConfigError`.
- `parses two providers`: the JSON example in `docs/superpowers/research/2026-11-28-multi-user-aios-research.md` section "Better Auth", reduced to ids `entra` (join `auto`) and `kc` (join `invite`), gives `[["entra","auto","member",false],["kc","invite","member",false]]` for `[id, join, defaultRole, trusted]`.
- `rejects a duplicate provider id`, `rejects an empty domains list`, `rejects a non-https issuer unless its host is localhost`: each throws `ConfigError`.
- `rejects a pepper that is not 32 bytes`: `PERSONAL_KEY_PEPPER: "AAAA"` throws.
- `rejects idle seconds outside 60..3600`: `"30"` throws, `"60"` and `"3600"` do not.
- `rejects a non-https PUBLIC_URL unless it is localhost`: `http://notes.example.com` throws, `http://localhost:8787` does not.
- `no sign-in method is an error`: password login off and no providers throws with a message matching `/no sign-in method/`.
- `an error message names the variable and never its value`: a bad pepper's message contains `PERSONAL_KEY_PEPPER` and not `AAAA`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail, modules missing.
- [ ] **Step 2:** Implement with Zod.
- [ ] **Step 3:** Run. Expected: pass.
- [ ] **Step 4:** Commit: "Add configuration loading from variables and secret files".

### Task 3: Database connection, roles and the two-engine harness

**Files:**
- Create: `packages/core/src/db/connect.ts`, `db/migrate.ts`, `db/tx.ts`, `db/schema.ts`, `db/migrations/0001_schemas.ts`, `testing/engines.ts`, `db/tx.test.ts`

**Interfaces:**
- Consumes: `Config`.
- Produces:
  - `type Db = { engine: "postgres" | "pglite"; authDialect: Dialect; close(): Promise<void> }`. It carries no query handle. The handle is private to `packages/core/src/db`.
  - `type Tx = Transaction<AppSchema>`
  - `openDatabase(config: Config): Promise<Db>`
  - `migrate(config: Config, opts?: { authMigrations?: (db: Db) => Promise<void> }): Promise<void>`. Order: migration `0001`, then `opts.authMigrations`, then every later migration. Safe to run twice.
  - `withUser<T>(db: Db, userId: string, fn: (trx: Tx) => Promise<T>): Promise<T>`
  - `withSystem<T>(db: Db, fn: (trx: Tx) => Promise<T>): Promise<T>`
  - From `@aios/core/testing`: `forEachEngine(name, body: (ctx: EngineCtx) => void, opts?: { authMigrations?: (db: Db) => Promise<void> })`, `type EngineCtx = { db: Db; config: Config; ownerUrl?: string }`, `asOwner<T>(db: Db, query: RawBuilder<T>): Promise<QueryResult<T>>`, `asRawApp<T>(db: Db, query: RawBuilder<T>): Promise<QueryResult<T>>` (runs as `aios_app` with no setting and no `withUser`), `stubAuthTables(db: Db): Promise<void>`
  - SQL function `app.current_user_id() returns text`, `security invoker`, body `nullif(current_setting('app.user_id', true), '')`

Roles:

| Role | Rights |
|---|---|
| `aios_owner` | Owns schema `app` and its tables. Runs migrations. Has `BYPASSRLS`, because forced row-level security binds a table's owner too. Gets `USAGE` on schema `auth` and `SELECT` on the membership tables, because PostgreSQL validates a SQL function's body as its creator, and the policy functions read those tables |
| `aios_auth` | Owns schema `auth`. Runs Better Auth's migrations, so it owns those tables |
| `aios_app` | Owns nothing. No `BYPASSRLS`. Gets `USAGE` on both schemas and table rights granted per migration |

Who creates the roles:
- **PostgreSQL:** a superuser, outside migrations. In tests the harness does it. In deployment `deploy/initdb/roles.sh` does (Task 25). Migration `0001` then creates only the schemas and `app.current_user_id()`.
- **PGlite:** migration `0001` creates the three roles itself, since the single connection is a superuser.

Connections:
- **PostgreSQL:** `withUser` and `withSystem` use a pool connected as `aios_app`. `authDialect` connects as `aios_auth`. `asOwner` and `migrate` connect as `aios_owner`.
- **PGlite:** one superuser connection. `withUser` and `withSystem` begin every transaction with `SET LOCAL ROLE aios_app`. `authMigrations` runs under `SET ROLE aios_auth` so that role owns Better Auth's tables.
- Both: `withUser` then runs `select set_config('app.user_id', $1, true)`. `withSystem` sets it to the empty string. `withUser` throws on an empty `userId`.

Harness: `TEST_PG_URL` is a superuser URL. On first use the harness creates the three roles under an advisory lock with fixed test passwords. Each suite gets a fresh database and derives the three role URLs. `ctx.ownerUrl` is the owner URL for that database. When `TEST_PG_URL` is unset it registers a skipped suite named `postgres (TEST_PG_URL not set)`, so the gap shows in the output. PGlite suites use a fresh in-memory instance.

`stubAuthTables` creates, as `aios_auth`, the minimum of Better Auth's tables that later SQL reads, with the exact names from Global Constraints: `auth.user(id, email)`, `auth.member(id, "organizationId", "userId", role)`, `auth.team(id, "organizationId", name)`, `auth."teamMember"(id, "teamId", "userId")`. Core suites pass it as `authMigrations`. Server suites pass the real one (Task 5).

Tests, in `db/tx.test.ts`:
- `withUser sets the user id inside`: `select app.current_user_id()` inside `withUser(db, "u1", …)` is `"u1"`.
- `the setting is cleared after commit`: inside `withSystem` it is `null`.
- `the transaction runs as aios_app`: `select current_user` is `"aios_app"`.
- `withUser rejects an empty user id`: rejects.
- `migrate is idempotent`: two calls in a row both resolve.
- `aios_app owns nothing`: as owner, `select count(*) from pg_class c join pg_roles r on r.oid = c.relowner where r.rolname = 'aios_app'` is `0`.
- `aios_auth owns the auth tables`: every table in schema `auth` has owner `aios_auth`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail, modules missing.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run with and without `TEST_PG_URL`. Expected: pass on both engines, and the skipped suite is named when the variable is unset.
- [ ] **Step 4:** Commit: "Add database roles, migrations and the two-engine test harness".

### Task 4: Note tables and row-level security

**Files:**
- Create: `packages/core/src/db/migrations/0002_notes.ts`, `policy/actor.ts`, `testing/suites.ts`, `db/rls.test.ts`, `db/catalog.test.ts`
- Modify: `packages/core/src/db/schema.ts`

**Interfaces:**
- Consumes: `withUser`, `withSystem`, `forEachEngine`, `asOwner`, `asRawApp`, `stubAuthTables`.
- Produces:
  - `type Actor = { userId: string; sessionId: string; orgRole: "owner" | "admin" | "editor" | "member"; teamIds: string[] }` in `policy/actor.ts`
  - Table `app.notes(id uuid pk, scope text check in ('org','team','personal'), team_id text null, owner_id text null, tier text null check in ('standard','automation','vault'), path text null, title text null, head_revision int not null, search tsvector null, created_at, updated_at, deleted_at null)`. `path` and `title` are null for personal notes. Unique index on `(scope, team_id, path) nulls not distinct` where `scope <> 'personal' and deleted_at is null`.
  - Table `app.note_revisions(note_id uuid, revision int, author_id text, created_at, body text null, ciphertext bytea null, nonce bytea null, size int not null, primary key (note_id, revision))`. Exactly one of `body` and `ciphertext` is set.
  - SQL functions, all `security invoker`: `app.is_member() returns boolean`, `app.org_roles() returns text[]`, `app.in_team(team_id text) returns boolean` (true only when the user is in that team and is a member of the organization)
  - From `@aios/core/testing`: `rlsSuite(ctx: EngineCtx, seed: RlsSeed): void` and `catalogSuite(ctx: EngineCtx, allow: { definerFunctions: string[]; views: string[] }): void`, so the server can run the same tests against Better Auth's real tables in Task 5. `type RlsSeed = () => Promise<{ alice: string; bob: string; mallory: string; t1: string; t2: string }>`

Grants to `aios_app`: `SELECT, INSERT, UPDATE, DELETE` on both tables. `SELECT` on `auth.member`, `auth.team` and `auth."teamMember"` only. No right on `auth.session` or `auth.user`. No `INSERT`, `UPDATE` or `DELETE` on any `auth` table.

Policies, with `ENABLE` and `FORCE ROW LEVEL SECURITY` on both tables:

| Scope | Select | Insert, update, delete |
|---|---|---|
| `org` | `app.is_member()` | `app.org_roles() && array['owner','admin','editor']` |
| `team` | `app.in_team(team_id)` | `app.in_team(team_id)` |
| `personal` | `owner_id = app.current_user_id()` | `owner_id = app.current_user_id()` |

`note_revisions` policies defer to the parent note. Every function returns false when `app.current_user_id()` is null.

Seed for the core tests: `alice` in team `t1` with org role `editor`. `bob` in team `t2` with role `member`. `mallory` with no member row. One note in each of: org, team `t1`, team `t2`, alice's personal, bob's personal. Rows are inserted with `asOwner`.

Tests in `rlsSuite`:
- `alice sees 3 notes`: org, t1, her own.
- `bob sees no t1 note and none of alice's`.
- `a non-member sees 0 notes`.
- `an empty user id sees 0 rows in every app table`: through `withSystem`, for each table in schema `app`.
- `a raw aios_app query with no setting sees 0 rows in every app table`: through `asRawApp`. On PGlite `asRawApp` sets the role and no setting.
- `bob cannot insert an org note`: rejects with a message matching `/row-level security/`.
- `bob cannot read alice's revisions by note id`: returns `[]`.
- `alice cannot insert a personal note owned by bob`: rejects.
- `withUser cannot write auth.member`: `insert into auth.member …` rejects with `/permission denied/`.
- `a member with role "editor,admin" may write an org note`: the comma-separated form is honoured.

Tests in `catalogSuite`:
- `every app table has forced row-level security and a policy`: the query below returns no rows.

```sql
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'app' and c.relkind = 'r'
  and (not c.relrowsecurity or not c.relforcerowsecurity
       or not exists (select 1 from pg_policy p where p.polrelid = c.oid))
```

- `aios_app has no BYPASSRLS and is not superuser`: from `pg_roles`.
- `security definer functions in app match the allowlist`: `select proname from pg_proc … where prosecdef` equals `allow.definerFunctions`, which is `[]` here.
- `views in app match the allowlist and run as the caller`: equals `allow.views`, which is `[]` here.

- [ ] **Step 1:** Write the suites and call them from the two test files with `stubAuthTables`. Run. Expected: fail, tables missing.
- [ ] **Step 2:** Implement migration `0002_notes.ts` and the schema types.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add note tables with forced row-level security".

### Task 5: Better Auth with one organization, teams and restricted administrators

**Files:**
- Create: `apps/server/package.json`, `apps/server/tsconfig.json`, `apps/server/src/auth/auth.ts`, `auth/access.ts`, `auth/mail.ts` (types only), `apps/server/src/migrate-all.ts`, `auth/auth.test.ts`, `packages/core/src/db/migrations/0003_bootstrap_state.ts`

**Interfaces:**
- Consumes: `Config`, `Db`, `migrate`, `forEachEngine`, `rlsSuite`, `catalogSuite`.
- Produces:
  - `type Mailer = { send(msg: { to: string; subject: string; text: string }): Promise<void> }`
  - `type KeyBus = { dropSession(sessionId: string): void; dropUser(userId: string): void }`
  - `type AuditSink = (event: { type: string; actorId?: string; subjectId?: string; data?: Record<string, unknown> }) => Promise<void>`
  - `createAuth(deps: { config: Config; db: Db; keyBus: KeyBus; audit: AuditSink; mail?: Mailer }): Auth`
  - `migrateAll(config: Config): Promise<void>` calls `migrate(config, { authMigrations })`, where `authMigrations` runs `getMigrations(auth.options).runMigrations()`
  - `authMigrationsFor(config: Config): (db: Db) => Promise<void>` for the harness
  - `orgRoles`: `owner`, `admin`, `editor`, `member`. Statement `notes: ["read", "write-org"]`. `owner`, `admin` and `editor` hold `write-org`.
  - Table `app.bootstrap_state(id int primary key check (id = 1), claimed_at timestamptz null, completed_at timestamptz null, token_hash text null, token_expires_at timestamptz null)`, one row, forced policy `using (true) with check (true)` for `aios_app`, with `SELECT` and `UPDATE` granted. It holds no user data.
  - `bootstrapDone(db: Db): Promise<boolean>`

Settings that must be exactly these. Each was run in the prototype or by the plan's technical review:

- `database: { dialect: db.authDialect, type: "postgres", schemaName: "auth", transaction: true }`. Without `transaction: true` every single sign-on login fails.
- `emailAndPassword: { enabled: config.passwordLogin, disableSignUp: true, minPasswordLength: 12, revokeSessionsOnPasswordReset: true }`.
- `user.additionalFields.mustChangePassword: { type: "boolean", defaultValue: false, input: false }`.
- `session: { expiresIn: 604800, updateAge: 86400, cookieCache: { enabled: true, maxAge: 60 } }`.
- `rateLimit: { enabled: true, storage: "database" }`. The migration creates `auth."rateLimit"`.
- `advanced.ipAddress.ipAddressHeaders: [config.clientIpHeader]`, `advanced.useSecureCookies: !isLocalhost(config.publicUrl)`.
- `disabledPaths: ["/admin/impersonate-user", "/admin/stop-impersonating"]`. Task 12 adds more.
- `organization({ ac, roles, teams: { enabled: true }, organizationLimit: 1, disableOrganizationDeletion: true, invitationExpiresIn: 604800, requireEmailVerificationOnInvitation: false, allowUserToCreateOrganization: async () => !(await bootstrapDone(db)) })`. Leave id generation at its default, because a custom `generateId` turns the email-verification check on.
- `admin({ ac: adminAc, roles: { admin, user }, adminRoles: ["admin"] })`. The `admin` role holds every user permission except `impersonate` and `impersonate-admins`. No `adminUserIds`.
- `databaseHooks.session.create.before` sets `activeOrganizationId` to the single organization, so `hasPermission` works without an `organizationId` argument.
- `databaseHooks.session.delete.after` calls `keyBus.dropSession(session.id)`.
- One after-hook, `createAuthMiddleware`, calls `keyBus.dropUser` for the affected user when a request to any of these paths succeeded: `/change-password`, `/reset-password`, `/change-email`, `/admin/set-user-password`, `/admin/update-user`, `/admin/remove-user`, `/admin/ban-user`. An after-hook also runs when the endpoint threw, so check the response before dropping. `/change-email` is off by default and stays off. It is listed so that turning it on later cannot skip the drop.
- `secrets` parsed from `config.authSecrets`, `baseURL: config.publicUrl`, `trustedOrigins` holding `publicUrl` and each provider's issuer origin.

Tests, in `auth/auth.test.ts`, using `forEachEngine(…, { authMigrations: authMigrationsFor(config) })`. Users are created with `auth.api.createUser`, which needs no session, and signed in with `auth.api.signInEmail({ asResponse: true })`, taking the cookie from the response.
- `Better Auth tables are in schema auth and none are in public`.
- `open sign-up is refused`: `signUpEmail` rejects with `{ body: { code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" } }`.
- `an administrator cannot impersonate`: `impersonateUser` rejects with `{ status: "FORBIDDEN" }`, and a POST to `/api/auth/admin/impersonate-user` through `auth.handler` is `404`.
- `an editor may write org notes and a member may not`: `hasPermission({ headers, body: { permissions: { notes: ["write-org"] } } })` gives `success: true` for the editor and `false` for the member.
- `a second organization is refused once bootstrap is done`: with `completed_at` set, `createOrganization` by the administrator rejects with `FORBIDDEN`.
- `a user can be in two teams`: `listUserTeams` returns both.
- `revokeUserSessions, banUser and sign-out each call keyBus.dropSession with that session's id`: three tests.
- `an administrator setting a user's password calls keyBus.dropUser`: through `auth.handler` on `/api/auth/admin/set-user-password`.
- `an administrator changing a user's email calls keyBus.dropUser`: through `/api/auth/admin/update-user` with `email` in the body.
- `a failed change-password does not call keyBus.dropUser`: wrong current password.
- `rlsSuite` and `catalogSuite` pass against Better Auth's real tables, seeded through Better Auth.

- [ ] **Step 1:** Write the tests. Run `pnpm --filter @aios/server test auth`. Expected: fail.
- [ ] **Step 2:** Implement `access.ts`, `auth.ts`, `migrate-all.ts` and migration `0003`.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add Better Auth with one organization, teams and restricted administrators".

### Task 6: Audit log

**Files:**
- Create: `packages/core/src/audit/audit.ts`, `audit/audit.test.ts`, `db/migrations/0004_audit_log.ts`

**Interfaces:**
- Consumes: `withUser`, `withSystem`, `asOwner`, `Actor`.
- Produces:
  - Table `app.audit_log(seq bigserial pk, at timestamptz, type text, actor_id text null, subject_id text null, data jsonb, prev_hash bytea, hash bytea)`
  - `type AuditType = "sign-in" | "bootstrap.completed" | "invite.created" | "invite.accepted" | "member.removed" | "member.role-changed" | "team.member-added" | "team.member-removed" | "personal.setup" | "personal.unlocked" | "personal.passphrase-changed" | "personal.rotated" | "personal.recovery-used" | "personal.recovery-replaced" | "personal.purged" | "import" | "export" | "admin.password-reset"`
  - `appendAudit(trx: Tx, event: { type: AuditType; actorId?: string; subjectId?: string; data?: Record<string, unknown> }, log?: (line: string) => void): Promise<void>`
  - `createAuditSink(db: Db, log: (line: string) => void): AuditSink` opens its own `withSystem` transaction
  - `listAudit(trx: Tx, opts: { after?: number; limit?: number }): Promise<AuditRow[]>`
  - `verifyAuditChain(db: Db): Promise<{ ok: true; count: number } | { ok: false; brokenAt: number }>` reads as the owner, so it sees every row

Rules:
- Grants to `aios_app`: `INSERT` and `SELECT` only. Insert policy `with check (true)`. Select policy: `app.org_roles() && array['owner','admin']`, or `data->>'teamId'` is a team the user is in.
- `hash` is SHA-256 over `prev_hash` and the canonical JSON of `{ seq, at, type, actorId, subjectId, data }`. `at` is generated in the application and truncated to milliseconds, because PostgreSQL keeps microseconds and JavaScript does not.
- An append takes `pg_advisory_xact_lock` on a fixed key, so the chain has one writer at a time.
- `data` never holds note content, a key, a passphrase, a token or an invited person's email in a row that carries `teamId`.
- Each append also writes the row as one JSON line through `log`. That line is the phase 1 route to an external sink.

Tests:
- `the chain verifies after three appends`: `{ ok: true, count: 3 }`.
- `an edited row breaks the chain at that row`: after `asOwner` updates `data` of `seq = 2`, the result is `{ ok: false, brokenAt: 2 }`.
- `the application role cannot update or delete`: both reject with `/permission denied/`.
- `a member sees their own team's events and no others`: carol in `t1` gets the `team.member-added` row for `t1` and none for `t2`.
- `an organization admin sees every row`.
- `twenty concurrent appends keep one unbroken chain`.
- `each append writes one JSON line`: the `log` spy is called once with a string that parses to an object whose `type` matches.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run, then run `catalogSuite` again. Expected: pass on both engines with the new table.
- [ ] **Step 4:** Commit: "Add a hash-chained, insert-only audit log".

### Task 7: Server test kit

**Files:**
- Create: `apps/server/src/testing/kit.ts`, `testing/kit.test.ts`

**Interfaces:**
- Consumes: `createAuth`, `authMigrationsFor`, `createAuditSink`, `forEachEngine`, `Actor`, `Mailer`, `KeyBus`.
- Produces:
  - `type TestUser = { id: string; email: string; password: string; headers: Headers; actor: Actor; memberId: string }`
  - `type Kit = { deps: ServerDeps; auth: Auth; users: { admin: TestUser; alice: TestUser; bob: TestUser; carol: TestUser; mallory: TestUser }; teams: { t1: string; t2: string }; organizationId: string; clock: FakeClock; log: { lines: string[]; text(): string }; keyBus: KeyBus & { droppedSessions: string[]; droppedUsers: string[] }; mail: Mailer & { sent: { to: string; subject: string; text: string }[]; failNext(): void } }`
  - `type ServerDeps = { config: Config; db: Db; auth: Auth; keyBus: KeyBus; audit: AuditSink; mail?: Mailer; now: () => number; log: (line: string) => void }`
  - `makeKit(ctx: EngineCtx, overrides?: { config?: Partial<Config>; withMail?: boolean }): Promise<Kit>`
  - `signIn(kit: Kit, email: string, password: string): Promise<Headers>` returns a second, independent session
  - `forEachServerEngine(name: string, body: (get: () => Kit) => void, overrides?): void` builds a fresh kit per suite
  - `orgRoleOf(kit, email): Promise<string | null>`, `countUsers(kit): Promise<number>`, `countUsersWithEmail(kit, email): Promise<number>`, `findUser(kit, email)`, `expireInvitation(kit, id): Promise<void>` (sets `auth.invitation."expiresAt"` in the past, because Better Auth reads the real clock)

`makeKit` marks bootstrap complete, creates the organization and users with `auth.api.createUser`, and assigns: `admin` org role `admin`, `alice` role `editor` in team `t1`, `bob` role `member` in team `t2`, `carol` role `member` in team `t1`, `mallory` a user with no member row. Every user has a 14-character password. `actor` is built from the database rows. Rows the kit must write directly go through `asOwner`.

Tests:
- `the kit seeds five users with the stated roles and teams`: `orgRoleOf` gives `admin`, `editor`, `member`, `member`, `null`, and `actor.teamIds` gives `[]`, `[t1]`, `[t2]`, `[t1]`, `[]`.
- `each user's headers return that user's session`: `getSession({ headers })` has the matching user id.
- `signIn returns a session with a different id`.
- `expireInvitation makes an invitation unusable`: after it, `acceptInvitation` rejects.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add the server test kit".

### Task 8: First administrator

**Files:**
- Create: `apps/server/src/auth/bootstrap.ts`, `auth/bootstrap.test.ts`

**Interfaces:**
- Consumes: `ServerDeps`, `bootstrapDone`, `withSystem`, `forEachEngine`, `authMigrationsFor`.
- Produces:
  - `prepareBootstrap(deps: ServerDeps): Promise<{ token?: string }>` runs at start-up
  - `completeWithToken(deps: ServerDeps, input: { token: string; email: string; password: string; name: string; organizationName: string }): Promise<void>`
  - `class BootstrapError extends Error` with `code: "DONE" | "BAD_TOKEN" | "EXPIRED"`

Sequence, because Better Auth cannot be called inside an application transaction:

1. **Claim.** One statement in `withSystem`: `update app.bootstrap_state set claimed_at = now(), token_hash = null where id = 1 and completed_at is null and claimed_at is null and token_hash = $1 and token_expires_at > now() returning 1`. No row means refuse. Read the row afterwards to choose `DONE`, `EXPIRED` or `BAD_TOKEN`.
2. **Act.** Outside any transaction: `auth.api.createUser` with role `admin`, sign in with `signInEmail`, `createOrganization`, and make the user its `owner`.
3. **Complete.** `update … set completed_at = now()`, then audit `bootstrap.completed`.

Rules:
- The token is 32 random bytes, base64url, stored as a SHA-256 hash, valid 60 minutes by `deps.now`.
- `prepareBootstrap` with `config.bootstrap` set runs the same three steps with a generated claim and sets `mustChangePassword: true`.
- A start-up that finds `claimed_at` set, `completed_at` null and zero users clears the claim, logs a warning, and issues a new token. A crash between the steps is recovered this way.
- `completed_at` is never cleared by any code path.
- The token is written to standard output once as `Bootstrap token (valid 60 minutes): <token>`, never through `deps.log`.
- When bootstrap is complete and `BOOTSTRAP_ADMIN_PASSWORD` is still set, `prepareBootstrap` logs one warning naming the variable.

Tests. These build their own `ServerDeps` on an empty database, since the kit marks bootstrap complete.
- `a token creates the administrator and the organization and closes bootstrap`: `bootstrapDone` is `true`, there is one user, and that user is `owner`.
- `two completions at once create exactly one administrator`: of two `Promise.allSettled` results one is fulfilled, and `countUsers` is `1`.
- `an expired token is refused`: with `now` advanced 61 minutes, rejects with `code: "EXPIRED"`.
- `a wrong token is refused`: `code: "BAD_TOKEN"`, and zero users exist.
- `bootstrap stays closed after every user is deleted`: after completion, `asOwner` deletes all `auth.user` rows. `prepareBootstrap` returns no token, and `completeWithToken` rejects with `code: "DONE"`.
- `deploy-time variables create an administrator who must change the password`: `mustChangePassword` is `true`.
- `a claimed but uncompleted bootstrap with no users issues a new token at start-up`.
- `start-up warns once while the bootstrap password variable is still set after completion`: `log.lines` has one line matching `/BOOTSTRAP_ADMIN_PASSWORD/`.
- `the token is never written through the log`: `log.text()` does not contain the token.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add first-administrator bootstrap by token or deploy-time secret".

### Task 9: Invitations and mail

**Files:**
- Create: `apps/server/src/auth/invites.ts`, `auth/invites.test.ts`
- Modify: `apps/server/src/auth/mail.ts` (add `createMailer`), `auth/auth.ts` (wire `sendInvitationEmail`, `sendResetPassword` and `emailVerification.sendVerificationEmail` only when `config.smtp` is set)

**Interfaces:**
- Consumes: `ServerDeps`, `Actor`, `Mailer`, the kit.
- Produces:
  - `createMailer(smtp: { url: string; from: string }): Mailer` using nodemailer
  - `createInvite(deps, actor: Actor, input: { email: string; role: "member" | "editor" | "admin"; teamId?: string }): Promise<{ id: string; link: string; mailed: boolean; mailError?: string }>`
  - `readInvite(deps, id: string): Promise<{ email: string; organizationName: string } | null>` queries `auth.invitation` through the adapter, since `getInvitation` needs a session. Null unless pending and unexpired.
  - `acceptInviteWithPassword(deps, input: { id: string; name: string; password: string }): Promise<Headers>`
  - `class InviteError extends Error` with `code: "INVALID" | "FORBIDDEN"`

Rules:
- Only an actor with org role `owner` or `admin` may invite. Otherwise `InviteError` `FORBIDDEN`.
- The link is `${publicUrl}/invite/${id}`.
- `createInvite` calls Better Auth's `createInvitation` with the actor's headers. When a mailer exists it sends the link itself and catches a failure, returning `mailed: false` and `mailError: "The invitation email could not be sent"`. Better Auth's own `sendInvitationEmail` is left unset so that a mail failure cannot fail the invitation.
- `acceptInviteWithPassword`: read the invitation, `createUser` with its email and the chosen password, `signInEmail`, then `acceptInvitation` with that session. It sets `emailVerified: true` only when the invitation was mailed. A failure after `createUser` deletes the user it created.
- Without SMTP, `requestPasswordReset` answers `RESET_PASSWORD_DISABLED`. Task 10 adds the administrator reset.
- Audit `invite.created` and `invite.accepted`, with no email in `data` when a `teamId` is present.

Tests:
- `without SMTP an invitation returns a link and is not mailed`: `link` equals `${publicUrl}/invite/${id}` and `mailed` is `false`.
- `accepting creates the user with the invited role`: `orgRoleOf` is `"editor"`.
- `an accepted link cannot be used again`: the second call rejects with `code: "INVALID"`, and `countUsersWithEmail` stays `1`.
- `an expired link reads as null and creates no account`: after `expireInvitation`, `readInvite` is `null`, accept rejects, and the user count is unchanged.
- `with SMTP the invitation is mailed`: `mail.sent` has one message whose `text` contains the link, and `mailed` is `true`.
- `when SMTP fails the invitation still exists and the failure is reported`: after `mail.failNext()`, `mailed` is `false`, `mailError` matches `/could not be sent/`, and `readInvite` is not null.
- `a member cannot invite`: `code: "FORBIDDEN"`.
- `an invitation into team t1 adds the user to t1`.
- `with SMTP a password reset mail is sent and the new password signs in`: `requestPasswordReset`, take the token from `mail.sent`, `resetPassword`, then `signInEmail` succeeds.
- `without SMTP a password reset request is refused`: `RESET_PASSWORD_DISABLED`.
- `invite.created and invite.accepted are audited`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add invitation links and optional SMTP".

### Task 10: Member removal, administrator reset and team records

**Files:**
- Create: `apps/server/src/auth/membership.ts`, `auth/membership.test.ts`
- Modify: `apps/server/src/auth/auth.ts` (wire `organizationHooks`)

**Interfaces:**
- Consumes: `ServerDeps`, `Actor`, the kit.
- Produces:
  - `removeMember(deps, actor: Actor, userId: string): Promise<void>`
  - `adminResetPassword(deps, actor: Actor, userId: string): Promise<{ temporaryPassword: string }>`
  - `class MembershipError extends Error` with `code: "FORBIDDEN" | "NOT_FOUND" | "LAST_OWNER"`

Rules:
- `removeMember`: look up the member id, because Better Auth's `removeMember` takes `memberIdOrEmail` and a user id gives `MEMBER_NOT_FOUND`. Then `removeMember`, then `banUser`, then `keyBus.dropUser`, then audit `member.removed`. `banUser` revokes the sessions and disables the account, which stops a removed member rejoining through an auto-join identity provider. The last `owner` cannot be removed.
- `adminResetPassword`: a random 20-character password through `setUserPassword`, `mustChangePassword: true`, `revokeUserSessions`, `keyBus.dropUser`, audit `admin.password-reset`. It exists for deployments without SMTP.
- `organizationHooks.afterAddTeamMember`, `afterRemoveTeamMember` and `afterUpdateMemberRole` call the audit sink with `team.member-added`, `team.member-removed` and `member.role-changed`. Team events carry `teamId` in `data`.
- Only org roles `owner` and `admin` may do any of this.

Tests:
- `a removed member's session stops working at once`: `getSession({ headers, query: { disableCookieCache: true } })` is `null`.
- `removal drops the member's key`: `keyBus.droppedUsers` contains the id.
- `a removed member is banned and cannot sign in`: `signInEmail` rejects.
- `removal deletes the member's team memberships`.
- `a member cannot remove another member`: `code: "FORBIDDEN"`.
- `the last owner cannot be removed`: `code: "LAST_OWNER"`.
- `an administrator reset signs the user out, forces a password change, and drops the key`: the old headers give no session, `mustChangePassword` is `true`, `droppedUsers` contains the id, and the temporary password signs in.
- `adding a team member is audited with the team id`: a row with `type: "team.member-added"` and `data.teamId === t1`.
- `changing a role is audited with the old and new role`.
- `a member cannot add themselves to a team`: Better Auth's `addTeamMember` with bob's headers rejects.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add member removal, administrator password reset and team audit records".

### Task 11: Single sign-on with any OpenID Connect provider

**Files:**
- Create: `apps/server/src/auth/sso-rules.ts`, `auth/sso.test.ts`, `apps/server/src/testing/mock-idp.ts`
- Modify: `apps/server/src/auth/auth.ts` (add the `sso` plugin)

**Interfaces:**
- Consumes: `OidcProvider`, `ServerDeps`, `createInvite`, `removeMember`, the kit.
- Produces:
  - `buildSso(deps: ServerDeps): BetterAuthPlugin`
  - `publicProviders(config: Config): { id: string; label: string }[]`
  - `startMockIdp(opts: { port: number }): Promise<{ issuer: string; close(): Promise<void> }>` built with `jose`: discovery, JWKS, authorize, token, with nonce and PKCE
  - `runSsoLogin(kit: Kit, providerId: string, user: { sub: string; email: string; name: string; emailVerified?: boolean }): Promise<Response>` follows the redirects between `auth.handler` and the mock provider. `emailVerified` defaults to `true`.

Plugin settings: `defaultSSO` built from `config.oidcProviders`, with `domain: p.domains.join(",")` and `oidcConfig: { issuer, discoveryEndpoint: issuer + "/.well-known/openid-configuration", clientId, clientSecret, pkce: true, scopes: ["openid","email","profile"] }`. `organizationProvisioning: { disabled: true }`. `providersLimit: 0`, so providers come from the deployment only. `provisionUserOnEveryLogin: true`. Leave `trustEmailVerified` off.

Provider tokens (revision 3). The plugin writes the provider's access, refresh and id tokens to `auth.account`. Read what 1.7.28 stores after a login and whether `account.encryptOAuthTokens` covers rows the sso plugin writes. If it does and no server code reads the tokens back, turn it on, with the test `a stored provider token is not the token the provider issued`. If it does not, say so in the task report.

The join rule, in `resolveUser` and `provisionUser`:

- `resolveUser`, in this order:
  1. The person is already a member of the organization: continue.
  2. A user with that email exists and is banned: reject with `ACCOUNT_DISABLED`.
  3. A password account with that email exists: return `{ action: "link", userId, profile: "preserve" }` only when the provider is `trusted`, the email's domain is in its `domains`, and the provider's `email_verified` claim is true. Otherwise reject with `ACCOUNT_EXISTS`.
  4. The provider has `join: "invite"` and no pending, unexpired invitation exists for that email: reject with `INVITATION_REQUIRED`. No user row is created.
- `provisionUser`: when the user is not yet a member, add them with `defaultRole` for `join: "auto"`, or with the invitation's role for `join: "invite"`, marking the invitation accepted. Audit `sign-in` is written by the session hook in Task 12, not here.

Tests:
- `an auto-join provider signs a new user in as a member`: status `302`, and `orgRoleOf` is `"member"`.
- `an invite-only provider refuses an uninvited user and creates no account`: the redirect location matches `/error=INVITATION_REQUIRED/`, and `countUsersWithEmail` is `0`.
- `an invite-only provider admits an invited user with the invited role`: `"editor"`.
- `an invited user can sign in a second time`: the second `runSsoLogin` is also `302` to the app.
- `a password account is linked for a trusted provider that owns the domain and verified the email`: one user, and two rows in `auth.account`.
- `it is not linked when the provider is not trusted`: `error=ACCOUNT_EXISTS`.
- `it is not linked when the email is not verified by the provider`: `emailVerified: false` gives `error=ACCOUNT_EXISTS`.
- `it is not linked for a domain the provider does not own`.
- `a removed member signing in through an auto-join provider is refused and is not a member`: `error=ACCOUNT_DISABLED`, and `orgRoleOf` is `null`.
- `two providers are offered`: `publicProviders` equals `[{ id: "entra", label: "Microsoft" }, { id: "kc", label: "Keycloak" }]`.
- `with password login off, signing in by password is refused`: `signInEmail` rejects.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add single sign-on for any OpenID Connect provider with a per-provider join rule".

### Task 12: HTTP application, session checks and administration routes

**Files:**
- Create: `apps/server/src/http/app.ts`, `http/session.ts`, `http/errors.ts`, `http/routes/health.ts`, `routes/me.ts`, `routes/setup.ts`, `routes/invite.ts`, `routes/admin.ts`, `http/app.test.ts`, `apps/server/src/main.ts`
- Modify: `apps/server/src/auth/auth.ts` (extend `disabledPaths`, add the sign-in audit hook), `apps/server/src/testing/kit.ts` (add `app` to `Kit`, and `request(user, method, path, body?)`)

**Interfaces:**
- Consumes: everything from Tasks 5 to 11.
- Produces:
  - `type AppDeps = ServerDeps & { unlock?: UnlockStoreLike }`, where `UnlockStoreLike` is the `KeyBus` type until Task 15 widens it
  - `createApp(deps: AppDeps): Hono`
  - Middleware `requireMember`: reads the session, then reads the member row and team ids **from the database on every request**, and sets `c.var.actor`
  - Middleware `requireFreshSession`: the same, but reads the session with `disableCookieCache: true` and rejects a session whose `impersonatedBy` is set
  - Error body `{ error: { code: string; message: string } }`. An unexpected error is `500 INTERNAL` with a fixed message.
  - `Kit.request(user: TestUser | null, method: string, path: string, body?: unknown): Promise<Response>` sends the user's headers and a same-origin `Origin`

Routes:

| Route | Who | Does |
|---|---|---|
| `GET /healthz`, `/startupz` | anyone | `200 {"ok":true}` |
| `GET /readyz` | anyone | `200` when the database answers and migrations are current, else `503` |
| `ALL /api/auth/*` | per Better Auth | `auth.handler` |
| `GET /api/sign-in-options` | anyone | `{ password: boolean, providers: [{ id, label }] }` |
| `POST /api/setup` | anyone holding the token | `completeWithToken` |
| `GET /api/invite/:id` | anyone | `readInvite`, or `404` |
| `POST /api/invite/:id` | anyone | `acceptInviteWithPassword`, sets the session cookie |
| `GET /api/me` | member | `{ user, orgRole, teams, mustChangePassword }` |
| `POST /api/admin/invites` | owner, admin | `createInvite` |
| `GET /api/admin/invites` | owner, admin | pending invitations with their links |
| `DELETE /api/admin/members/:userId` | owner, admin | `removeMember` |
| `POST /api/admin/users/:userId/reset-password` | owner, admin | `adminResetPassword` |
| `GET /api/audit?after=&limit=` | member | `listAudit`, filtered by the audit select policy |
| `GET /api/audit/verify` | owner, admin | `verifyAuditChain` |

Rules:
- Creating teams and changing team membership use Better Auth's own organization endpoints from the browser. Better Auth enforces the role.
- Add to `disabledPaths` the raw endpoints the wrappers replace, so their side effects cannot be skipped: `/organization/invite-member`, `/organization/remove-member`, `/admin/set-user-password`, `/admin/remove-user`.
- Team deletion is off (owner decision, 2026-11-29). Add `/organization/remove-team` to `disabledPaths`. Deleting a team would leave its notes readable by nobody, and team deletion has no design yet.
- A signed-in user with `mustChangePassword` set gets `403 PASSWORD_CHANGE_REQUIRED` on every route except `/api/auth/change-password`, `/api/auth/sign-out` and `/api/me`. A successful password change clears the field.
- State-changing routes that are not Better Auth's own require an `Origin` header equal to `publicUrl`. Otherwise `403 BAD_ORIGIN`.
- A route for an administrator answers `404` to anyone else.
- `databaseHooks.session.create.after` audits `sign-in` with the method in `data` and no token.
- The request logger records method, path, status and duration. Never a body, a query string or a header.
- `main.ts`: `loadConfig`, `migrateAll`, `prepareBootstrap`, print a token if one is returned, serve with `@hono/node-server`. It passes a no-op key bus until Task 16.

Tests:
- `health endpoints answer 200`.
- `readyz is 503 when the database is closed`.
- `an anonymous request to /api/me is 401`.
- `a signed-in non-member is 403 NOT_A_MEMBER`: mallory.
- `requireFreshSession rejects a revoked session that the cookie cache still accepts`: a test-only route mounted in the test file, not in `createApp`. After `revokeUserSessions`, bob's request is `401`.
- `a member removed from t1 loses t1 on the next request with the same cookie`: `/api/me` no longer lists `t1`.
- `a user who must change their password is held at 403 PASSWORD_CHANGE_REQUIRED`: `/api/me` is `200`, `/api/admin/invites` is `403` with that code, and after `change-password` it is no longer held.
- `a POST from another origin is refused`: `Origin: https://evil.example` gives `403 BAD_ORIGIN`.
- `the sign-in options list password and each provider`: equals `{ password: true, providers: [{ id: "entra", label: "Microsoft" }, { id: "kc", label: "Keycloak" }] }`.
- `an administrator creates an invitation over HTTP and a member gets 404`.
- `the raw Better Auth invite and remove endpoints are 404`.
- `the raw Better Auth team deletion endpoint is 404 and the team still exists`: `POST /api/auth/organization/remove-team` as the owner.
- `an administrator removes a member over HTTP and that member's next request is 401`.
- `a sign-in is audited with its method and no token`.
- `an unexpected error returns 500 INTERNAL and no database text`: force a database error and assert the body equals `{ error: { code: "INTERNAL", message: "Something went wrong" } }`.
- `the log records no body`: after a POST with a marker string in the body, `log.text()` does not contain the marker.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Live check. Run `PGLITE_DIR=.pglite PUBLIC_URL=http://localhost:8787 BETTER_AUTH_SECRETS=1:$(openssl rand -base64 32) PERSONAL_KEY_PEPPER=$(openssl rand -base64 32) pnpm --filter @aios/server start`, then `curl -s localhost:8787/readyz`. Expected: `{"ok":true}`, and a bootstrap token on standard output.
- [ ] **Step 5:** Commit: "Add the HTTP application, session checks and administration routes".

### Task 12b: Database hardening from the schema review

Added in revision 3. Each rule below closes a finding that was checked against the live catalog. The database then refuses, on its own, states the application already avoids.

**Files:**
- Modify: `packages/core/src/db/migrations/0002_notes.ts`, `db/migrations/0004_audit_log.ts`, `packages/core/src/testing/suites.ts` (new cases in `rlsSuite` and `catalogSuite`), `packages/core/src/db/catalog.test.ts` and the server's `catalogSuite` call (the `appGrants` lists), the server file that exports `authMigrationsFor`, `apps/server/src/auth/auth.test.ts`
- Create: `docs/superpowers/research/policy-initplan.md` (the measurement in step 4)

Migrations 0002 and 0004 are edited in place, as in earlier fix rounds, because nothing is deployed. From the first deployment on, migrations are append-only.

**Interfaces:**
- Consumes: `withUser`, `withSystem`, `asOwner`, `asRawApp`, `forEachEngine`, `rlsSuite`, `catalogSuite`, `appendAudit`, `verifyAuditChain`, the kit.
- Produces: no new export. `catalogSuite`'s `appGrants` for `notes` and `note_revisions` become `["SELECT", "INSERT", "UPDATE"]`.

Rules:
- **No restore.** The `notes_keep_scope` trigger also raises when `old.deleted_at is not null and new.deleted_at is null`.
- **Revision identity is fixed.** A before-update trigger on `app.note_revisions` raises when `note_id`, `revision`, `author_id` or `created_at` changes. Rotation in Task 17 changes `ciphertext` and `nonce` only.
- **Checks on `app.note_revisions`:** `revision >= 1` and `size >= 0`.
- **No hard delete as the application.** Remove `DELETE` on `app.notes` and `app.note_revisions` from `aios_app`'s grants. A hard delete then raises a permission error where it used to affect 0 rows in silence. The foreign-key cascade and Task 18's purge function run as `aios_owner` and are unaffected.
- **The audit chain cannot fork or take a row that does not chain.** `unique (prev_hash)` on `app.audit_log`. `app.audit_head()` returns the head's `(seq, hash)`. A before-insert trigger raises unless `new.seq` equals `coalesce(head.seq, 0) + 1` and `new.prev_hash` equals the head's hash, or 32 zero bytes on an empty log, the same as `GENESIS` in `audit.ts`. `appendAudit` takes its `seq` from the head, so the table has no sequence and a rolled-back append leaves no gap. The trigger function is not `security definer`: it calls `app.audit_head()`, which already is. As built, the revision trigger also pins `body` and `size`. Do not add a default to `at`, because the hash covers `at` and the application must choose it.
- **One organization, enforced by the database.** `authMigrationsFor` appends two idempotent statements after Better Auth's own: `create unique index if not exists organization_single on auth.organization ((true))` and `create unique index if not exists member_org_user on auth.member ("organizationId", "userId")`. They run as `aios_auth`, which owns both tables. Check that Better Auth's next migration run reports nothing pending with the two indexes in place.
- **Policy functions run once per query, if the measurement supports it.** In the policies of 0002 and 0004, write `app.current_user_id()`, `app.is_member()` and `app.org_roles()` as scalar subqueries: `(select app.current_user_id())`. `app.in_team(team_id)` takes a column and stays as it is. Keep this change only if step 4 shows the gain.

Tests added to `rlsSuite` (both engines, stub and real auth tables):
- `a deleted note cannot be restored`: a user who may write an org note sets its `deleted_at`, then `update app.notes set deleted_at = null` on that note rejects.
- `a revision's note, number, author and time cannot change`: four updates on alice's own personal revision, each rejects. An update of `ciphertext` and `nonce` succeeds.
- `revision 0 and a negative size are refused`.
- `the application cannot hard-delete a note or a revision`: each rejects with a message matching `/permission denied/`. This replaces the tests that expected 0 rows.

Tests added to `catalogSuite`:
- `aios_app holds exactly the listed grants` passes with the shorter lists.

Tests in `packages/core/src/audit/audit.test.ts`:
- `a row that does not chain onto the head is refused`: an insert as `aios_app` through `asRawApp` with random `prev_hash` rejects, and `verifyAuditChain` still reports the chain whole.
- `two rows cannot share a previous hash`: an insert as `aios_owner` through `asOwner` that repeats an existing `prev_hash` rejects with the unique violation.
- `the first append on an empty log is accepted`.

Tests in `apps/server/src/auth/auth.test.ts`:
- `a second organization row is refused by the database`: an insert through the auth adapter rejects.
- `a second member row for the same user and organization is refused by the database`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail, each for the missing rule.
- [ ] **Step 2:** Implement every rule except the policy rewrite.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Measure the policy rewrite on PostgreSQL only, in a throwaway database. Seed 50,000 org notes and 50,000 audit rows as `aios_owner`. As `aios_app` with a member's `app.user_id`, run `explain (analyze, buffers) select count(*) from app.notes` and the same for `app.audit_log`, five times each, before and after the rewrite. Record the median execution time of each and whether the plan shows the function in the row filter or as an `InitPlan`. Keep the rewrite when the plan shows an `InitPlan` and the median drops. Otherwise revert it and record why. Write commands, plans and numbers to `docs/superpowers/research/policy-initplan.md`.
- [ ] **Step 5:** Run the whole suite on both engines. Expected: pass.
- [ ] **Step 6:** Commit: "Harden the note and audit tables against restore, forked history and a second organization".

### Task 13: Policy, note repository and note routes for shared scopes

**Files:**
- Create: `packages/core/src/policy/policy.ts`, `notes/repo.ts`, `policy/policy.test.ts`, `notes/repo.test.ts`, `apps/server/src/http/routes/notes.ts`, `http/routes/notes.test.ts`

**Interfaces:**
- Consumes: `withUser`, `Actor`, `Tx`, `asOwner`, the kit.
- Produces:
  - `type Target = { scope: "org" } | { scope: "team"; teamId: string } | { scope: "personal"; ownerId: string }`
  - `decide(actor: Actor, action: "read" | "write", target: Target): boolean`
  - `type NoteView = { id: string; scope: "org" | "team" | "personal"; teamId?: string; path: string; title: string; tags: string[]; body: string; revision: number; updatedAt: string }`
  - `listNotes(trx, actor, target): Promise<Omit<NoteView, "body">[]>`
  - `getNote(trx, actor, id): Promise<NoteView>`
  - `createNote(trx, actor, target, input: { path: string; title: string; body: string; tags?: string[] }): Promise<NoteView>`
  - `updateNote(trx, actor, id, input: { baseRevision: number; path?: string; title?: string; body: string; tags?: string[] }): Promise<NoteView>`
  - `listRevisions(trx, actor, id)`, `getRevision(trx, actor, id, revision)`, `deleteNote(trx, actor, id)`
  - Errors: `NotFoundError`, `ForbiddenError`, `StaleRevisionError` (carries `current: NoteView`), `TooLargeError`, `PathTakenError`, `InvalidPathError`
  - Routes: `GET /api/notes?scope=&teamId=`, `POST /api/notes`, `GET /api/notes/:id`, `PUT /api/notes/:id`, `DELETE /api/notes/:id`, `GET /api/notes/:id/revisions`, `GET /api/notes/:id/revisions/:n`
  - Status codes: `404 NOT_FOUND`, `403 FORBIDDEN` for a write to a note the actor can read, `409 STALE_REVISION` with `current`, `413 NOTE_TOO_LARGE`, `409 PATH_TAKEN`, `400 INVALID_PATH`

Rules:
- Every repository function loads the note's scope, team and owner, calls `decide`, and throws `NotFoundError` when a read is denied. This check must hold alone, with the database rules bypassed.
- This task handles `org` and `team`. A `personal` target throws `NotFoundError` until Task 16. `tags` is always `[]` for shared notes.
- Paths are normalized to NFC, use `/`, must end in `.md`, and may not contain `..`, a leading `/`, a backslash, or an empty segment.
- `deleteNote` sets `deleted_at`. A deleted note is absent from list, read, revisions and search. Its revisions are kept. There is no restore. Task 12b makes the database refuse both a restore and a hard delete, so `deleteNote` never issues `DELETE`.
- Every revision is inserted with `author_id` equal to the actor's user id. The insert policy refuses any other value.

Tests in `policy.test.ts`:
- `decide`, as a table: org read for `member` is `true`. Org write for `member` is `false`, and for `editor`, `admin`, `owner` is `true`. Team read and write for a member of that team are `true`, and for a member of another team `false`. Personal read and write for the owner are `true`, and for anyone else `false`.

Tests in `repo.test.ts`, core, with `stubAuthTables`:
- `create, read, update, list revisions`: the revision goes `1` to `2`, and `listRevisions` has two entries.
- `a stale save is refused and returns the current note`: `StaleRevisionError` with `current.revision === 2`.
- `a body over 1 MiB is refused`: `1_048_577` bytes gives `TooLargeError`, and `1_048_576` is accepted.
- `a member cannot write an org note but can read it`: `ForbiddenError` on update, and `getNote` resolves.
- `path is refused`, for each of `"../x.md"`, `"/abs.md"`, `"a//b.md"`, `"note.txt"`, `"a\\b.md"`: `InvalidPathError`.
- `two org notes cannot share a path`: `PathTakenError`.
- `a deleted note is gone from list, read and revisions`: each gives nothing or `NotFoundError`.
- **`policy alone`:** a suite that runs each repository read on the owner connection, where row-level security is bypassed. It needs a test-only export `withOwnerTx` from `@aios/core/testing`. `getNote`, `listRevisions`, `getRevision`, `updateNote` and `deleteNote` for another team's note id, and for another user's personal note id, each throw `NotFoundError`. This suite fails if `decide` is removed from any of them.

Tests in `routes/notes.test.ts`, server. `t1NoteId` belongs to team `t1`. bob is in `t2` only.
- `cross-team id is 404`, for each of: `GET /api/notes/ID`, `PUT /api/notes/ID`, `DELETE /api/notes/ID`, `GET /api/notes/ID/revisions`, `GET /api/notes/ID/revisions/1`.
- `listing another team's notes is 404, not an empty list`.
- `creating a note in another team is 404`.
- `a 404 for a hidden note and a 404 for a random uuid have identical bodies`.
- `a stale PUT is 409 with the current revision in the body`.
- `a member's PUT to an org note is 403`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add the access policy, note repository and note routes for shared scopes".

### Task 14: Search across shared scopes

**Files:**
- Create: `packages/core/src/notes/search.ts`, `notes/search.test.ts`, `apps/server/src/http/routes/search.ts`, `http/routes/search.test.ts`
- Modify: `packages/core/src/notes/repo.ts` (maintain `notes.search`)

**Interfaces:**
- Produces:
  - `type SearchHit = { id: string; scope: "org" | "team" | "personal"; teamId?: string; path: string; title: string; snippet: string }`
  - `searchShared(trx, actor, query: string, limit?: number): Promise<SearchHit[]>`
  - Route `GET /api/search?q=` returns `{ shared: SearchHit[] }`. Task 16 adds an optional `personal` array.

Rules:
- `notes.search` is `to_tsvector('simple', title || ' ' || body)` of the head revision, with a GIN index. Queries use `websearch_to_tsquery('simple', q)`.
- `snippet` is plain text. Use `ts_headline` with `StartSel` and `StopSel` set to the control characters U+0002 and U+0003, strip any angle brackets from the result, and let the client turn the two markers into emphasis. The server never returns HTML.
- A query shorter than 2 characters after trimming returns nothing.

Tests:
- `finds a word in an org note body`.
- `does not return or quote another team's note`: bob searching a word that exists only in a `t1` note gets `[]`.
- `the same word in an org note and a t1 note returns only the org note to bob`.
- `an updated note is found by its new text and not its old`.
- `a deleted note is not found`.
- `a blank or one-character query returns nothing`.
- `a snippet contains no angle bracket`: a note whose body holds `<script>` near the match.
- `over HTTP the response has shape { shared: [...] } and no hit from another team`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add full-text search across organization and team notes".

### Task 15: Encryption primitives, wrapped keys and unlock state

**Files:**
- Create: `packages/core/src/crypto/aead.ts`, `crypto/pepper.ts`, `keys/unlock-store.ts`, `keys/user-keys.ts`, `keys/kdf-params.ts`, `db/migrations/0005_user_keys.ts`, and a `.test.ts` beside each

**Interfaces:**
- Produces:
  - `type NoteAad = { ownerId: string; noteId: string; revision: number }`
  - `type PersonalPayload = { path: string; title: string; tags: string[]; body: string }`
  - `sealNote(dek: Buffer, aad: NoteAad, payload: PersonalPayload): Promise<{ ciphertext: Buffer; nonce: Buffer }>`
  - `openNote(dek: Buffer, aad: NoteAad, sealed: { ciphertext: Buffer; nonce: Buffer }): Promise<PersonalPayload>` throws `DecryptError`
  - `pepperWrap(pepper: Buffer, context: string, blob: Buffer): Promise<Buffer>`, `pepperUnwrap(pepper: Buffer, context: string, wrapped: Buffer): Promise<Buffer>`. `context` names the row and purpose and is the cipher's associated data, so a wrap copied to another row fails to open
  - `type Caller = { kind: "session"; sessionId: string; userId: string }`
  - `type UnlockStore = KeyBus & { set(caller: Caller, dek: Buffer): void; get(caller: Caller): Buffer | undefined; drop(caller: Caller): void }`
  - `createUnlockStore(opts: { idleSeconds: number; now?: () => number }): UnlockStore`
  - `type KdfParams = { memoryKiB: number; iterations: number; parallelism: number }` in `keys/kdf-params.ts`, a file with no Node imports, exported as `@aios/core/kdf-params` so the browser can use it
  - `saveUserKey(trx, pepper, userId, input: { clientWrappedDek: Buffer; kdfSalt: Buffer; kdfParams: KdfParams; verifier: Buffer; verifierNonce: Buffer; recovery: { wrappedDek: Buffer; proofHash: Buffer }[] }): Promise<void>`
  - `replaceUserKeyWrap(trx, pepper, userId, input: { clientWrappedDek; kdfSalt; kdfParams }): Promise<void>`
  - `loadKeyMaterial(trx, pepper, userId): Promise<{ clientWrappedDek: Buffer; kdfSalt: Buffer; kdfParams: KdfParams } | null>`
  - `checkDek(trx, userId, dek: Buffer): Promise<boolean>`
  - `takeRecoveryWrap(trx, pepper, userId, index: number, proof: Buffer): Promise<Buffer>` throws `RecoveryUsedError` or `RecoveryProofError`
  - `remainingRecoveryCodes(trx, userId): Promise<number>`
  - Tables `app.user_keys(user_id text pk, wrapped_dek bytea, kdf_salt bytea, kdf_params jsonb, verifier bytea, verifier_nonce bytea, created_at, rotated_at)` and `app.recovery_codes(user_id text, idx int, wrapped_dek bytea, proof_hash bytea, used_at timestamptz null, primary key (user_id, idx))`, both with forced policies of `user_id = app.current_user_id()`

Rules:
- AES-256-GCM through Node's WebCrypto. The nonce is 12 random bytes per call. The associated data is the UTF-8 of `${ownerId}\n${noteId}\n${revision}`. The payload is JSON.
- The verifier is the fixed plaintext `aios-key-check-v1` sealed under the data key. `checkDek` compares in constant time.
- `takeRecoveryWrap` marks a code used only when `sha256(proof)` equals the stored `proof_hash`, compared in constant time. A wrong proof changes nothing. This stops someone holding only a valid session from burning a user's codes.
- `UnlockStore` holds keys in `Buffer`s, copies the buffer it is given, zero-fills its copy when it drops it, and refreshes the idle timer on `get`.
- The `Caller` union has one member today. A linked connection is added to it later, which is why callers pass a `Caller` and never a bare session id.

Tests:
- `a sealed note opens with the same key and associated data`.
- `a ciphertext moved to another note fails to open`: `DecryptError`.
- `a ciphertext replayed at another revision fails to open`.
- `another owner's id in the associated data fails to open`.
- `another key fails to open it`.
- `two seals of the same payload have different nonces`.
- `pepper wrap round-trips and a wrong pepper fails`.
- Unlock store: `a second session of the same user is locked`. `the key is gone after 901 seconds idle`. `reading at 600 seconds keeps it alive at 1200`. `dropUser drops every session of that user`. `dropSession drops only that session`. `the store's copy is zero-filled on drop`: a test hook exposes the internal buffer.
- User keys, on both engines: `stored key material round-trips through the pepper`. `the stored wrapped key differs from the client's wrapped key`. `a recovery wrap is released for the right proof, once`: the second call throws `RecoveryUsedError`, and `remainingRecoveryCodes` is `7`. `a wrong proof releases nothing and uses nothing`: `RecoveryProofError`, and the count stays `8`. `bob cannot read alice's key row`: `loadKeyMaterial` as bob for alice is `null`. `checkDek is true for the key and false for another`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run, then `catalogSuite`. Expected: pass on both engines with the two new tables.
- [ ] **Step 4:** Commit: "Add note encryption, wrapped user keys and in-memory unlock state".

### Task 16: Personal space: setup, unlock and notes

**Files:**
- Create: `apps/server/src/http/routes/personal.ts`, `http/routes/personal.test.ts`
- Modify: `packages/core/src/notes/repo.ts`, `notes/search.ts`, `apps/server/src/http/routes/notes.ts`, `routes/search.ts`, `apps/server/src/main.ts`, `apps/server/src/testing/kit.ts`

**Interfaces:**
- Consumes: Task 15, `requireFreshSession`, the repository and search from Tasks 13 and 14.
- Produces routes, all behind `requireFreshSession`, all with `Cache-Control: no-store`:
  - `GET /api/personal/status` → `{ configured: boolean; unlocked: boolean; recoveryCodesLeft: number; idleSeconds: number }`
  - `POST /api/personal/setup` body `{ clientWrappedDek, kdfSalt, kdfParams, verifier, verifierNonce, recovery: [{ wrappedDek, proofHash }] }`, base64 strings. `409 ALREADY_CONFIGURED` when configured. Requires exactly 8 recovery entries. Audits `personal.setup`.
  - `GET /api/personal/key-material` → `{ clientWrappedDek, kdfSalt, kdfParams }`. At most 10 per user per 10 minutes, then `429`.
  - `POST /api/personal/unlock` body `{ dek }`. `checkDek`, then `store.set`. `401 WRONG_KEY` otherwise. Audits `personal.unlocked`.
  - `POST /api/personal/lock`
- Repository: every function accepts a personal target and a `dek?: Buffer`. With no key it throws `LockedError`. `tags` round-trips for personal notes.
- `searchPersonal(trx, actor, dek: Buffer, query: string): Promise<SearchHit[]>` decrypts each head revision in memory and matches case-insensitively on title, path and body.
- `GET /api/search` returns `{ shared, personal? }`. `personal` is present only while unlocked.
- Status codes: `423 PERSONAL_LOCKED`, `409 PERSONAL_NOT_CONFIGURED`, `400 INSECURE_ORIGIN`, `500 DECRYPT_FAILED`.
- Kit additions: `kit.unlock: UnlockStore`, `setupPersonal(kit, user): Promise<{ dek: Buffer }>`, `unlockAs(kit, user, dek)`, `callerOf(user): Caller`.

Rules:
- One `UnlockStore` per process, built in `main.ts` and passed to `createAuth` as its `KeyBus` and to `createApp`.
- Every `/api/personal/*` route, and any note, search or export request that needs the key, answers `400 INSECURE_ORIGIN` unless the request arrived over HTTPS, read from `X-Forwarded-Proto`, or `publicUrl` is on localhost.
- Personal notes are always tier `standard`. Path uniqueness is checked against the decrypted list.
- Listing a user's personal notes filters on `owner_id`. Add `create index notes_owner on app.notes (owner_id) where scope = 'personal'` to `0002_notes.ts`, in place. Team and org listings are already served by the `notes_path` index, which leads with `scope, team_id`.
- The key, the passphrase and any plaintext never reach `deps.log`, including on validation failures, `423` and `409`.

Tests:
- `setup, unlock, write, read back`: status shows `configured` and `unlocked`, and a note with tags `["a","b"]` round-trips.
- `a second session of the same user is locked`: `signIn` again, then `GET /api/notes?scope=personal` is `423`.
- `the wrong key is refused`: `401 WRONG_KEY`.
- `an impersonated session cannot unlock`: `asOwner` sets `auth.session."impersonatedBy"`. Unlock is `401`.
- `the key is dropped after`, for each of: sign-out, `revokeUserSessions`, `banUser`, `removeMember`, a successful `change-password`, an administrator `set-user-password` through `adminResetPassword`, an administrator `update-user` with a new email. Each test drives the action through `kit.request` or `auth.handler`, then asserts `expect(kit.unlock.get(callerOf(alice))).toBeUndefined()`. A status code alone is not an assertion here.
- `the space locks after the idle time`: with the clock advanced 901 seconds, the list is `423`.
- `a new store, as after a restart, reads as locked`: an app built with a fresh `createUnlockStore` answers `423` to alice's existing cookie.
- `bob gets 404 for alice's personal note id while unlocked himself`.
- `alice's personal note id is 404 to her own second, locked session`: not `423`, so the id leaks nothing. Listing is `423`.
- `unlock over plain HTTP on a non-local address is refused`: `publicUrl` `https://notes.example.com` with `x-forwarded-proto: http` gives `400 INSECURE_ORIGIN`, for unlock, setup, key-material and a personal list.
- `the eleventh key-material request in ten minutes is 429`.
- `personal search finds a body word only while unlocked`: unlocked, `personal` has one hit. Locked, the `personal` key is absent and `shared` still returns.
- `swapping two notes' ciphertext in the database makes the read fail`: after `asOwner` swaps `ciphertext` and `nonce` between two of alice's revisions, `GET` is `500` with code `DECRYPT_FAILED`, and the body does not contain the other note's title.
- `personal responses carry Cache-Control: no-store`.
- `setup and unlock are audited with no key material`: the rows exist, and their JSON contains no base64 of the key.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add the encrypted personal space with per-session unlock".

### Task 17: Personal space: passphrase change, rotation and recovery

**Files:**
- Modify: `apps/server/src/http/routes/personal.ts`, `packages/core/src/keys/user-keys.ts`
- Create: `apps/server/src/http/routes/personal-recovery.test.ts`

**Interfaces:**
- Produces routes, behind `requireFreshSession` and the insecure-origin rule:
  - `POST /api/personal/passphrase` body `{ dek, clientWrappedDek, kdfSalt, kdfParams }`. `checkDek` first, then `replaceUserKeyWrap`. Audits `personal.passphrase-changed`.
  - `POST /api/personal/rotate` body `{ dek, newDek, clientWrappedDek, kdfSalt, kdfParams, verifier, verifierNonce, recovery }`. Re-encrypts every revision of every personal note in one transaction, replaces the key row and all 8 recovery entries, and drops every unlock for that user. Audits `personal.rotated`.
  - `POST /api/personal/recovery/:index` body `{ proof }` → `{ wrappedDek }`. Audits `personal.recovery-used`.
  - `POST /api/personal/recovery` body `{ dek, recovery }` replaces all 8 entries, for a user who has used some. Audits `personal.recovery-replaced`.

Rules:
- A recovery code is used client-side to unwrap the key. The client then must set a new passphrase before anything else. The server enforces nothing about that order.
- Rotation of a large space is one transaction. If it fails, nothing changes.
- When `recoveryCodesLeft` is `0`, nothing is deleted and no route offers deletion.

Tests:
- `changing the passphrase keeps notes readable with the same key`: after the route, lock, unlock with the same key, read.
- `changing the passphrase needs the current key`: a wrong `dek` is `401`, and the stored wrap is unchanged.
- `rotate re-encrypts every revision`: the raw `ciphertext` of each revision differs, `openNote` with the old key throws, and with the new key it returns the same payloads.
- `rotate locks every session of that user`.
- `a failed rotate changes nothing`: force a failure mid-way with an oversized fixture, then every revision still opens with the old key.
- `a recovery code releases the wrapped key once`: the second call is `409 RECOVERY_USED`, and `recoveryCodesLeft` is `7`.
- `a wrong proof is 401 and uses nothing`: `recoveryCodesLeft` stays `8`.
- `an administrator who reset the user's password cannot use up the recovery codes`: after `adminResetPassword`, sign in with the temporary password and change it. Eight calls with wrong proofs leave `recoveryCodesLeft` at `8`.
- `with no codes left the status says so and no note is deleted`: use all 8. `recoveryCodesLeft` is `0`, and the count of alice's personal notes is unchanged.
- `replacing recovery codes restores the count to 8`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add passphrase change, key rotation and recovery codes".

### Task 18: Purging a departed member, and the leak canary

**Files:**
- Create: `packages/core/src/db/migrations/0006_purge_personal.ts`, `apps/server/src/http/routes/purge.test.ts`, `apps/server/src/http/canary.test.ts`
- Modify: `apps/server/src/http/routes/admin.ts`, `packages/core/src/db/catalog.test.ts` and the server's `catalogSuite` call (allowlist `["purge_personal"]`)

**Interfaces:**
- Produces:
  - SQL function `app.purge_personal(target_user_id text) returns int`, `security definer`, owned by `aios_owner`, with `set search_path = pg_catalog, app`, executable by `aios_app`
  - Route `DELETE /api/admin/users/:userId/personal` → `204`, or `409 STILL_A_MEMBER`, or `404` for a non-administrator

**Verified on PostgreSQL 18.7.** A `security definer` function owned by a role with `BYPASSRLS` deletes rows its caller cannot see, reads the caller's `app.user_id` setting, refuses a non-administrator and refuses a current member. The script is `docs/superpowers/research/postgres-18-checks.sql`. An owner without `BYPASSRLS` deletes nothing. PGlite was not checked for this function, so this task's tests are its first run there.

Rules for the function. It checks, in SQL, that the caller's `app.org_roles()` overlaps `owner` or `admin` and that the target has no row in `auth.member`. It raises otherwise. It deletes the target's revisions, notes, key row and recovery codes, and returns the number of notes deleted. Schema `app` then holds two `security definer` functions, this one and `app.audit_head()` from Task 6, so the allowlist in both `catalogSuite` callers is `["audit_head", "purge_personal"]`. After Task 12b the application role has no `DELETE` on the note tables, so this function is the only way a note row is removed. The route audits `personal.purged` with the count.

Tests in `purge.test.ts`:
- `a current member cannot be purged`: `409 STILL_A_MEMBER`, and nothing is deleted.
- `a removed member's personal notes, key and recovery codes are purged`: after `removeMember`, the route is `204`, and `asOwner` counts `0` rows in all four tables for that user.
- `a member cannot purge anyone`: `404`.
- `calling the function directly as a member raises`: `withUser(bob, select app.purge_personal(alice))` rejects.
- `the purge is audited with a count and no content`.

Tests in `canary.test.ts`. One test, PostgreSQL only, skipped with a visible name when `TEST_PG_URL` is unset.

```ts
const C = { path: "CANARYPATH7f3a.md", title: "CANARYTITLE7f3a", tag: "CANARYTAG7f3a", body: "CANARYBODY7f3a links to [[CANARYLINK7f3a]]" };
const SHARED = "CONTROLSHARED9b2c";
// alice: setup, unlock, create the personal note with tags [C.tag], update it twice, search for C.title.
// alice: create an org note whose body is SHARED.
// Then provoke each error path while unlocked, sending C.body in the request:
//   a 409 stale save, a 413 oversized save, a 400 invalid path, a 423 from a locked second session,
//   a 401 wrong key, and a failed passphrase change.
const dump = execFileSync("pg_dump", ["--data-only", "--inserts", ctx.ownerUrl!]).toString("latin1");
expect(dump).toContain(SHARED);                       // positive control: the dump is real and readable
for (const s of Object.values(C).flatMap(v => v.match(/CANARY\w+/g)!)) {
  expect(dump).not.toContain(s);
  expect(kit.log.text()).not.toContain(s);
}
for (const enc of ["hex", "base64", "base64url"] as const) {
  expect(dump).not.toContain(dek.toString(enc));
  expect(kit.log.text()).not.toContain(dek.toString(enc));
}
expect(kit.log.text()).not.toContain(PASSPHRASE);
```

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run with `TEST_PG_URL` set. Expected: pass on both engines, and the canary passes on PostgreSQL. Break it on purpose once: store a title in the plaintext column, see the canary fail, and revert.
- [ ] **Step 4:** Commit: "Add the personal-data purge and the leak canary test".

### Task 19: Markdown import and export

**Files:**
- Create: `packages/core/src/transfer/import.ts`, `transfer/export.ts`, a `.test.ts` beside each, `apps/server/src/http/routes/transfer.ts`, `routes/transfer.test.ts`

**Interfaces:**
- Produces:
  - `type ImportEntry = { path: string; bytes: Uint8Array; isSymlink?: boolean }`
  - `type ImportPlan = { accepted: { path: string; title: string; body: string }[]; rejected: { path: string; reason: "traversal" | "absolute" | "symlink" | "too-deep" | "too-large" | "not-markdown" | "not-utf8" | "duplicate" }[] }`
  - `planImport(entries: ImportEntry[]): ImportPlan`, pure
  - `readZip(stream: ReadableStream<Uint8Array>): Promise<ImportEntry[]>` throws `ImportTooLargeError` as soon as the inflated bytes pass 50 MiB or the entry count passes 5,000, without inflating the rest
  - `runImport(trx, actor, target: Target, plan: ImportPlan, dek?: Buffer): Promise<{ created: number; revised: number }>`
  - `exportScope(trx, actor, target: Target, dek?: Buffer): Promise<Uint8Array>`, a zip built in memory
  - Routes `POST /api/import` (multipart: a zip, `scope`, `teamId`) and `POST /api/export` (body `{ scope, teamId?, dek? }`)

Rules:
- Accept `.md` only. Anything else is `not-markdown`.
- Paths are normalized to NFC before the duplicate check. Two entries that normalize to the same path are both `duplicate`.
- The title is the front matter `title`, else the first `#` heading, else the file name without `.md`. Front matter is read by a small parser for `key: scalar` lines only. A line with an anchor, a tag, a nested map or a list is ignored. No YAML library.
- Links are never fetched.
- An existing path gets a new revision. A deleted note at that path is not revived, and a new note is created.
- The upload body is capped at 50 MiB before parsing, with `413 IMPORT_TOO_LARGE`.
- Import and export to a scope the actor cannot write or read is `404`. A member importing into the org scope is `403`.
- Exporting personal scope requires `dek` in the body, checked with `checkDek`, even when the session is unlocked. The export never touches the disk, and its response has `Cache-Control: no-store`.
- Both routes audit.

Tests in `import.test.ts`:
- `rejects`, each as `[{ path, reason }]`: `"../escape.md"` traversal, `"a/../../b.md"` traversal, `"/etc/passwd.md"` absolute, `"C:\\x.md"` absolute, `"image.png"` not-markdown, `"notes.txt"` not-markdown, an 18-level path too-deep.
- `rejects a symbolic link`, `a file over 1 MiB`, `bytes that are not UTF-8`.
- `two paths that normalize to the same NFC string are both duplicates`: `"caf\u00e9.md"` and `"cafe\u0301.md"`.
- `more than 5,000 files is refused whole`: `readZip` throws.
- `a zip that inflates past 50 MiB is refused before it is fully inflated`: a small zip of zeros. `readZip` throws, and peak memory growth stays under 100 MiB.
- `front matter title is used`: `"---\ntitle: Hello\n---\n# Other"` gives title `"Hello"`.
- `front matter with an anchor is ignored and the heading is used`: `"---\ntitle: &a Hello\n---\n# Other"` gives `"Other"`.
- `front matter with a nested map is ignored`: `"---\ntitle:\n  x: 1\n---\n# Other"` gives `"Other"`.

Tests in `export.test.ts` and `transfer.test.ts`:
- `an import into team t1 creates notes there and nowhere else`.
- `importing an existing path adds a revision`: `{ created: 0, revised: 1 }`.
- `a member importing into the org scope is 403`.
- `bob importing into team t1 is 404`, and `bob exporting team t1 is 404`.
- `an export round-trips through an import`: the paths and bodies match.
- `a personal export without the key in the body is 401, even when unlocked`.
- `a personal export with the key returns the decrypted Markdown, is audited, and carries no-store`.
- `an upload over 50 MiB is 413`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement with `fflate`'s streaming unzip.
- [ ] **Step 3:** Run. Expected: pass on both engines.
- [ ] **Step 4:** Commit: "Add Markdown import and export with hostile-input checks".

### Task 20: Web UI shell, sign-in pages and the browser-test harness

**Files:**
- Create: `apps/web/package.json`, `vite.config.ts`, `index.html`, `src/main.tsx`, `src/copy.ts`, `src/styles.css`, `src/api/client.ts`, `src/pages/SignIn.tsx`, `pages/Setup.tsx`, `pages/Invite.tsx`, `pages/ChangePassword.tsx`, `pages/Shell.tsx`, `pages/NotFound.tsx`, `playwright.config.ts`, `e2e/seed.ts`, `e2e/fixtures.ts`, `e2e/sign-in.spec.ts`
- Modify: `apps/server/src/http/app.ts` (serve `apps/web/dist`, security headers, `index.html` for non-API paths), `.github/workflows/ci.yml` (add a browser-test job)

**Interfaces:**
- Produces:
  - `api<T>(path: string, init?: RequestInit): Promise<T>` throws `ApiError` with `status` and `code`
  - `PRIVACY_SENTENCE` in `copy.ts`
  - Client routes `/sign-in`, `/setup`, `/invite/:id`, `/change-password`, and the shell at `/`
  - Headers on every HTML response: `Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`
  - `e2e/seed.ts`: `seed(dir: string): Promise<SeedInfo>` builds a file-backed PGlite database using the server test kit, and writes `SeedInfo` (emails, passwords, team ids, one valid invitation link, one expired invitation link) to `dir/seed.json`
  - `e2e/fixtures.ts`: a Playwright `test` extended with `seedInfo`, `signInAs(page, who)`, `restartServer()`, and `requests`, a recorder of every request body the page sends

The browser-test harness:
- `playwright.config.ts` `globalSetup` runs `seed` into a temp directory, then starts two servers on PGlite: the main one on port 8787, and a second on 8788 configured with `SMTP_URL=smtp://127.0.0.1:1` so mail always fails.
- `restartServer()` stops and starts the main server on the same data directory.
- A separate project, `bootstrap`, starts a server on an empty database with `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` set, on port 8789, and runs only the first-sign-in test.
- The CI job builds, runs `playwright install --with-deps chromium`, and runs `pnpm --filter @aios/web e2e`.

UI rules: React with React Router. One stylesheet and no inline styles, since `style-src 'self'` forbids them. Every form control has a visible label. The sign-in page reads `/api/sign-in-options`. An `ApiError` with code `PASSWORD_CHANGE_REQUIRED` sends the user to `/change-password` from any page.

Tests in `e2e/sign-in.spec.ts`:
- `[bootstrap project] an administrator from deploy-time variables must change the password, then lands in the shell`: signing in goes to `/change-password`. After the change, the navigation shows "Organization".
- `the sign-in page shows the password form and one button per provider`.
- `a wrong password shows "Email or password is incorrect" and stays on the page`.
- `an invitation link sets a password and joins`: open `seedInfo.inviteLink`, fill name and password, and land in the shell.
- `an expired invitation shows "This invitation is no longer valid" and no form`.
- `a used invitation link shows the same message`.
- `every HTML response sends the content security policy`: the header contains `img-src 'self'` and `frame-ancestors 'none'`.
- `the sign-in page has no accessibility violations`: `@axe-core/playwright`.
- `an unknown path shows "Not found"`.

- [ ] **Step 1:** Write the harness and the tests. Run `pnpm --filter @aios/web e2e`. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass.
- [ ] **Step 4:** Open `http://localhost:8787/sign-in` in a browser at 1366 and 390 pixels wide. Confirm nothing overflows.
- [ ] **Step 5:** Commit: "Add the web UI shell, sign-in pages and the browser-test harness".

### Task 21: Web UI for shared notes

**Files:**
- Create: `apps/web/src/markdown/render.ts`, `markdown/render.test.ts`, `src/pages/NoteList.tsx`, `pages/NoteView.tsx`, `pages/NoteEdit.tsx`, `pages/Search.tsx`, `pages/Transfer.tsx`, `e2e/notes.spec.ts`, `e2e/xss.spec.ts`, `e2e/fixtures/xss/*.md`, `e2e/fixtures/import/hostile.zip`

**Interfaces:**
- Produces: `renderMarkdown(source: string): string`, sanitized HTML. `renderSnippet(text: string): ReactNode` turns the U+0002 and U+0003 markers into `<mark>` and renders everything else as text.

Rules:
- `renderMarkdown` uses `marked` then `DOMPurify` with `FORBID_TAGS: ["style", "iframe", "form", "object", "embed", "meta", "base", "link"]`, `FORBID_ATTR: ["style"]`, and an allowed-URI pattern admitting only `https:`, `mailto:` and relative links. An image with a remote or `data:` source is replaced by its alt text. Links get `rel="noopener noreferrer"`.
- The editor is a plain text area with a preview. On `409 STALE_REVISION` it keeps the user's text, shows "This note changed while you were editing", and offers "View current" and "Overwrite". Overwrite re-sends with the returned revision.
- A member sees no edit control on an org note.
- The Transfer page uploads a zip and shows the accepted and rejected counts with reasons.

Tests in `render.test.ts`. Each asserts the output, lower-cased, does not contain the named string:
- `<script>window.__x=1</script>` → `script`
- `<img src=x onerror="window.__x=1">` → `onerror`
- `[a](javascript:window.__x=1)` → `javascript:`
- `<svg onload="window.__x=1">` → `onload`
- `<iframe src="https://evil.example">` → `iframe`
- `![t](https://evil.example/p.png?d=secret)` → `evil.example`
- `![t](data:image/svg+xml,<svg onload=alert(1)>)` → `data:`
- `<p style="background:url(https://evil.example/x)">` → `evil.example`
- `<meta http-equiv="refresh" content="0;url=https://evil.example">` → `meta`
- `<form action="https://evil.example"><input name=q></form>` → `form`
- `a normal link keeps its href and gains rel`: the output contains `rel="noopener noreferrer"`.

Tests in `xss.spec.ts`. One fixture file per case above, plus one whose **title** holds `<img src=x onerror="window.__x=1">`, and one whose body makes a search snippet contain `<script>`. For each, alice saves it as a `t1` note and carol opens it, then searches for a word in it:

```ts
const offOrigin: string[] = [];
page.on("request", r => { if (!r.url().startsWith(baseURL!)) offOrigin.push(r.url()); });
await openNoteAsCarol(page, fixture); await searchAsCarol(page, fixture.word);
expect(await page.evaluate(() => (window as any).__x)).toBeUndefined();
expect(offOrigin).toEqual([]);
```

Tests in `notes.spec.ts`:
- `an editor creates, edits and finds an org note`.
- `a member sees no Edit button on an org note`: count `0`.
- `a second tab's save is refused and keeps the typed text`: two pages on one note. Save in A, then in B. B shows "This note changed while you were editing", and its Body field still holds "text typed in B".
- `another team's note id shows "Not found"`: bob opens `/notes/${seedInfo.t1NoteId}`.
- `uploading the hostile zip reports each rejection and creates no note outside the chosen scope`: `hostile.zip` holds `../escape.md`, an absolute path, a symlink entry and one good file. The page shows 1 accepted and 3 rejected with their reasons, and the note list gains exactly one note.
- `an exported zip downloads and holds the scope's notes`.

- [ ] **Step 1:** Write the tests and fixtures. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run `pnpm --filter @aios/web test && pnpm --filter @aios/web e2e`. Expected: pass.
- [ ] **Step 4:** In a browser, create a note, edit it in two tabs, and confirm the stale-save message.
- [ ] **Step 5:** Commit: "Add the web UI for organization and team notes".

### Task 22: Client-side key handling

**Files:**
- Create: `apps/web/src/crypto/kdf.ts`, `crypto/keys.ts`, `crypto/kdf.test.ts`, `crypto/keys.test.ts`

**Interfaces:**
- Consumes: `KdfParams` from `@aios/core/kdf-params`.
- Produces:
  - `KDF_FLOOR = { memoryKiB: 19456, iterations: 2, parallelism: 1 }`, `KDF_DEFAULT = { memoryKiB: 65536, iterations: 3, parallelism: 1 }`
  - `assertKdfParams(p: KdfParams): void` throws `WeakKdfError` below the floor on any field
  - `deriveKek(passphrase: string, salt: Uint8Array, params: KdfParams): Promise<CryptoKey>` using `hash-wasm` Argon2id, after `assertKdfParams`
  - `checkPassphrase(passphrase: string, email: string): string | null`
  - `newDek(): Uint8Array`, `wrapDek(kek: CryptoKey, dek: Uint8Array): Promise<Uint8Array>`, `unwrapDek(kek: CryptoKey, wrapped: Uint8Array): Promise<Uint8Array>`, `makeVerifier(dek): Promise<{ verifier: Uint8Array; nonce: Uint8Array }>`
  - `newRecoveryCodes(dek: Uint8Array, userId: string): Promise<{ codes: string[]; entries: { wrappedDek: Uint8Array; proofHash: Uint8Array }[] }>`
  - `openRecoveryCode(code: string, userId: string): Promise<{ proof: Uint8Array; unwrap(wrapped: Uint8Array): Promise<Uint8Array> }>`

Rules:
- `checkPassphrase` returns a message unless the passphrase has at least 14 characters, at least 6 distinct characters, and does not contain the part of the email before `@`, compared case-insensitively.
- A recovery code is 26 base32 characters, 130 bits. From each code derive two values with HKDF-SHA-256, salt `userId`: a wrapping key with info `aios-recovery-wrap-v1`, and a proof with info `aios-recovery-proof-v1`. The server stores the SHA-256 of the proof.
- The measured cost of `KDF_DEFAULT` is about 0.1 seconds in Chromium on a recent laptop, by the plan's technical review.

Tests:
- `parameters below the floor are refused`, one test per field.
- `a 13-character passphrase is refused and a 14-character one with 6 distinct characters is accepted`.
- `fourteen identical characters are refused`.
- `a passphrase containing the email name is refused, in any letter case`.
- `a key wraps and unwraps under a derived key`.
- `a wrong passphrase fails to unwrap`.
- `8 distinct recovery codes are made and each unwraps the key`.
- `a recovery code's proof hashes to the stored proofHash`.
- `the verifier made here is accepted by the server's checkDek`: an integration test in `apps/server` that imports `makeVerifier`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass.
- [ ] **Step 4:** Commit: "Add client-side key derivation, wrapping and recovery codes".

### Task 23: Web UI for the personal space

**Files:**
- Create: `apps/web/src/pages/PersonalSetup.tsx`, `pages/PersonalUnlock.tsx`, `pages/PersonalNotes.tsx`, `pages/PersonalSettings.tsx`, `e2e/personal.spec.ts`

**Interfaces:**
- Consumes: Task 22, the personal routes, `PRIVACY_SENTENCE`, the `requests` recorder and `restartServer` from the e2e fixtures.

Rules:
- **The browser does not keep the key.** After unlock sends it, the page discards it. Exporting, changing the passphrase and rotating each ask for the passphrase again and derive the key afresh.
- The passphrase, the key and recovery codes never enter `localStorage`, `sessionStorage`, a cookie or a URL.
- If `key-material` returns parameters below the floor, the page shows "This server sent unsafe settings" and sends no unlock request.
- Setup shows the 8 recovery codes once and requires the user to type one back before continuing.
- `PRIVACY_SENTENCE` appears in full on the setup page and the unlock page.
- The personal area is marked by a labelled lock icon and a heading, never by colour alone.
- On `423` during a save, the editor keeps the text, asks for the passphrase, and retries the save.
- When `recoveryCodesLeft` is `0` and the passphrase is wrong, the unlock page says: "Without your passphrase or a recovery code, these notes cannot be recovered. Nothing has been deleted."
- Using a recovery code unlocks, then requires a new passphrase before the notes are shown.

Tests in `e2e/personal.spec.ts`:
- `set up, see the codes once, confirm one, write a note, lock, unlock, read it`.
- `the full privacy sentence is on the setup page and the unlock page`: `expect(page.getByText(PRIVACY_SENTENCE)).toBeVisible()` on each.
- `the passphrase and recovery codes never leave the browser`: across the whole setup and unlock flow, no entry in `requests` contains the passphrase or any of the 8 codes.
- `after unlock, no web storage and no cookie holds the key`: take the key from the recorded unlock request body. It appears in none of `localStorage`, `sessionStorage` or the cookies.
- `a server that returns weak KDF parameters is refused by the client`: intercept `key-material` and return `memoryKiB: 1024`. The page shows the message, and no request to `/api/personal/unlock` is sent.
- `a restart while editing asks for the passphrase and then saves the typed text`: type, `restartServer()`, save, see the passphrase prompt, enter it, and the note holds the typed text.
- `a recovery code unlocks, then forces a new passphrase`.
- `with no codes left and a wrong passphrase the page says nothing was deleted`.
- `exporting personal notes asks for the passphrase again and downloads a zip`.
- `over plain HTTP on a non-local address the page explains that a secure connection is needed`: intercept unlock to return `400 INSECURE_ORIGIN`.
- `the personal pages have no accessibility violations`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass.
- [ ] **Step 4:** In a browser, run the whole flow once by hand and read each screen for clarity.
- [ ] **Step 5:** Commit: "Add the web UI for the personal space".

### Task 24: Web UI for administration

**Files:**
- Create: `apps/web/src/pages/Members.tsx`, `pages/Teams.tsx`, `pages/Audit.tsx`, `e2e/admin.spec.ts`

**Interfaces:**
- Consumes: the administration routes from Task 12, Better Auth's organization client for teams, the purge route from Task 18.

Rules:
- Members: list, invite (showing the link with a Copy button), remove, reset password (showing the temporary password once), and purge a removed member's personal notes after a typed confirmation.
- Teams: create, add and remove members. Each team page shows its membership activity to its members.
- Audit: the event list for administrators, and "Log verified" or "Log broken at entry N".
- A non-administrator opening `/members` or `/audit` sees "Not found". A member may open their own team's page.

Tests in `e2e/admin.spec.ts`:
- `an administrator invites by link and the link is copyable`: the link matches `/\/invite\/[\w-]+$/`.
- `[port 8788] when mail fails the page shows the link and "The invitation email could not be sent"`.
- `an administrator removes a member, and that member's open tab is signed out on its next action`.
- `an administrator resets a password, and the temporary password forces a change at sign-in`.
- `adding a member to a team shows in that team's activity to another member of it`: carol sees it.
- `a member of another team does not see that activity`: bob opening `/teams/${t1}` sees "Not found".
- `a member sees no administration pages`: `/members` and `/audit` show "Not found".
- `the audit page reports the chain as intact`: "Log verified".
- `purging needs the typed confirmation and is refused for a current member`.

- [ ] **Step 1:** Write the tests. Run. Expected: fail.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run. Expected: pass.
- [ ] **Step 4:** Commit: "Add the web UI for administration".

### Task 25: Container image and one-command start

**Files:**
- Create: `deploy/Containerfile`, `deploy/compose.yaml`, `deploy/Caddyfile`, `deploy/up.sh`, `deploy/initdb/roles.sh`, `deploy/smoke.sh`, `deploy/README.md`

**Interfaces:**
- Produces: `./deploy/up.sh` brings the stack up on `https://localhost:8443`. `./deploy/smoke.sh` checks it.

**Spike first, before writing the files.** Confirm each on this machine and record the result in the commit message: (1) that a non-root container user can read the compose secret files under rootless Podman with the modes below, (2) the compose provider and its minimum version (`podman compose` with `podman-compose` or `docker-compose` as provider), (3) that Chromium treats `https://localhost:8443` with Caddy's internal certificate as a secure context for WebCrypto.

Already checked: the `postgres:18` image declares its volume at `/var/lib/postgresql`, not `/var/lib/postgresql/data`. Mount the named volume there.

Decisions:
- **`Containerfile`.** Multi-stage on a Node 24 slim base. The final image runs as a non-root user with a read-only root file system and holds only `apps/server/dist`, `apps/web/dist` and production dependencies. No `HEALTHCHECK` line, because a Podman build in OCI format drops it. The check lives in `compose.yaml`.
- **`compose.yaml`.** Services:
  - `db`: `postgres:18`, a named volume, `initdb/roles.sh` mounted into the init directory, the superuser password from a secret.
  - `migrate`: the app image running `node dist/migrate-all.js` once and exiting. It alone gets the owner URL.
  - `app`: starts after `migrate` completes. It gets only the `aios_app` and `aios_auth` URLs. `ulimits: { core: 0 }`. A `healthcheck` on `/healthz`.
  - `proxy`: Caddy with `tls internal`, forwarding to `app` and setting `X-Real-IP` and `X-Forwarded-Proto`.
  - Only `proxy` publishes ports. Every secret is a compose secret read through a `NAME_FILE` variable.
- **`up.sh`.** On first run it creates `deploy/secrets/` with mode `700` and writes, each with mode `0444`: `postgres_password`, three hex role passwords, the three full database URLs built from those passwords, `auth_secrets` and `personal_key_pepper`. It never overwrites an existing file. It requires `podman` and exits with a clear message when it is absent. There is no Docker fallback. It runs `podman compose -f deploy/compose.yaml up -d --build`, waits for `/readyz`, and prints the address and the bootstrap token from the `app` log.
- **`initdb/roles.sh`.** A shell script, since a `.sql` init file cannot read a secret file. It runs `psql` as the superuser and creates `aios_owner` with `BYPASSRLS`, `aios_auth` and `aios_app`, each with its password read from its secret file, plus the database.
- **`deploy/README.md`** covers:
  - The one command, and that it targets localhost.
  - Using a real hostname: set `PUBLIC_URL`, replace `tls internal` with the hostname so Caddy obtains a certificate, and publish ports 80 and 443.
  - The variables from Task 2, with the provider JSON example for one and for two providers, and SMTP.
  - Both bootstrap routes.
  - Backups: the database and `deploy/secrets/` must be backed up together, and losing `personal_key_pepper` makes every personal space unreadable.
  - The limits stated to operators: the application runs as a single replica. An administrator who resets a user's password can then request that user's wrapped key and try to guess the passphrase offline, so the passphrase rules matter. Someone who controls the server can read personal notes.

`deploy/smoke.sh`:

```bash
set -euo pipefail
base="${1:-https://localhost:8443}"
curl -fsSk "$base/readyz" | grep -q '"ok":true'
test "$(curl -fsSk -o /dev/null -w '%{http_code}' "$base/sign-in")" = 200
curl -fsSkI "$base/" | grep -qi '^content-security-policy:'
if curl -fsS -m 3 "http://localhost:8787/healthz" >/dev/null 2>&1; then echo "app port is published"; exit 1; fi
uid="$(podman compose -f deploy/compose.yaml exec -T app id -u)"; test "$uid" != 0
if podman compose -f deploy/compose.yaml exec -T app printenv MIGRATE_DATABASE_URL_FILE >/dev/null 2>&1; then echo "app holds the owner URL"; exit 1; fi
echo "smoke ok"
```

- [ ] **Step 1:** Run the three spikes.
- [ ] **Step 2:** Write `smoke.sh`. Run it. Expected: fails, nothing is listening.
- [ ] **Step 3:** Implement the files above.
- [ ] **Step 4:** From a clean checkout with no `deploy/secrets/`, run `./deploy/up.sh && ./deploy/smoke.sh`. Expected: `smoke ok`, and a bootstrap token printed.
- [ ] **Step 5:** In a browser at `https://localhost:8443`, complete setup with the token, set up the personal space, and create one note in each scope with distinct titles.
- [ ] **Step 6:** Dump check. Run `podman compose -f deploy/compose.yaml exec -T db pg_dump -U aios_owner --data-only aios > /tmp/aios-dump.sql`, and confirm the command exited 0. Then `grep -c "<the org note's title>" /tmp/aios-dump.sql` is at least `1`, and `grep -c "<the personal note's title>" /tmp/aios-dump.sql` is `0`. The first count proves the dump is real. Delete the dump file afterwards.
- [ ] **Step 7:** Run `./deploy/up.sh` again. Expected: no secret file changes, and no new bootstrap token.
- [ ] **Step 8:** Commit: "Add the container image and a one-command start".

### Task 26: Acceptance run and project records

**Files:**
- Modify: `README.md` (one short section, "Multi-user server (in development)", linking the spec, this plan and `deploy/README.md`), `decisions/log.md` (append one entry), `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md` (mark phase 1 complete, and record anything learned under "Open and unverified")

- [ ] **Step 1:** Run everything on both engines: `TEST_PG_URL=… pnpm test && pnpm --filter @aios/web e2e`. Expected: every test passes, and no suite is reported as skipped.
- [ ] **Step 2:** For each of the eight bullets under "Phase 1 tests" in the spec, name the test file and test that covers it in the pull request description. Expected: eight entries, none empty.
- [ ] **Step 3:** Measure, and record in the pull request: cold start to `/readyz` for the compose stack, and time to unlock with `KDF_DEFAULT` in Chromium. If unlock takes more than 3 seconds, stop and raise it. Do not lower `KDF_DEFAULT` without the owner's decision.
- [ ] **Step 4:** Sign in once through a real identity provider, and send one invitation through a real SMTP server, if either is available. Record which were done and which were not.
- [ ] **Step 5:** Append to `decisions/log.md` an entry dated with the completion date, titled "Multi-user server, phase 1". Decision: what shipped. Why: one sentence from the spec's intent. Consequence: the application runs as a single replica, and the pepper must be backed up with the database.
- [ ] **Step 6:** Check the kit is intact: `node .claude/skills/3d-brain/scripts/test-package.mjs` passes, and after `bash scripts/sync-codex-skills.sh`, `git status --short .agents` shows no change.
- [ ] **Step 7:** Commit: "Record phase 1 of the multi-user server".

---

## What this plan leaves unproven

- **PostgreSQL beyond the database rules.** The roles, forced row-level security, the policy functions, the unique index, search, the purge function, the insert-only audit grants and an owner `pg_dump` were run on PostgreSQL 18.7 with `docs/superpowers/research/postgres-18-checks.sql`. Better Auth itself was run on PGlite only. Its first run on PostgreSQL is Task 5 in CI.
- **The spikes named in Task 25.** They were reasoned, not run.
- **Real identity providers and a real mail server.** Single sign-on is tested against a mock provider and SMTP against a stand-in. Task 26 asks for one manual run of each.
- **Timing.** No test measures whether a response for a hidden note takes a different time from one for a missing note.
- **Power loss on PGlite.** Not tested. It matters in phase 3.
- **Load.** No test measures many users or large note sets. Personal search runs in memory and will slow with thousands of notes per person.
- **Several replicas.** The application must run as one replica.

## Schema review, revision 3

Every finding from the outside schema review, with where it went. "Checked" names what was run or read on 2026-11-29.

| Finding | Outcome | Checked |
|---|---|---|
| No `organization_id`; `is_member()` and `org_roles()` span organizations | Task 12b: one organization row, enforced by a unique index | Function bodies in the catalog |
| The database does not enforce the audit chain | Task 12b: `unique (prev_hash)` and a head-check trigger. The database still does not recompute `hash`; `verifyAuditChain` does | `audit.ts` takes an advisory lock, so the application could not fork it |
| Add `default now()` to `audit_log.at` | Rejected. The hash covers `at`, so the application must choose it | `audit.ts` |
| `aios_owner` has `BYPASSRLS` | No change. The application pool connects as `aios_app`, and `app.audit_head()` and the purge need the bypass | `connect.ts`, `tx.ts`, role memberships |
| `app.user_id` could leak between pooled requests | Already handled: `set_config('app.user_id', …, true)` in every transaction, with a test | `tx.ts`, `tx.test.ts` |
| Search has no index or upkeep | Task 14, as planned | Task 14's rules |
| A deleted note can be restored by any writer | Task 12b | Policies in the catalog |
| An unused `DELETE` grant | Task 12b | Grants in the catalog |
| Revisions can be updated | Task 12b pins the identity columns. The update itself stays for rotation in Task 17 | `revisions_update` policy |
| No `revision >= 1` or `size >= 0` check | Task 12b | Constraints in the catalog |
| No fixed nonce length | Left to Task 15, which chooses the cipher | |
| `head_revision` unchecked, no `updated_at` trigger, no fixed list of audit types | Not done. The application owns all three, and a fixed type list would need a migration for every new audit type | |
| No foreign keys from `app` to `auth` | Team deletion is disabled in Task 12. A departed user's notes are removed by Task 18's purge. Cross-schema keys wait for the team-deletion design | Neither the plan nor the spec covered team deletion |
| Duplicate memberships | Task 12b for `auth.member`. `auth."teamMember"` already has a unique `membershipKey` | Indexes in the catalog |
| Emails unique case-sensitively | Wrong. Better Auth lowercases on create, update and lookup | `internal-adapter.mjs` lines 174, 193, 684 |
| Policy functions run per row | Task 12b, kept only if its measurement shows the gain | `explain` as `aios_app` shows them in the row filter |
| Missing indexes on `notes` | Task 16 adds `notes_owner`. Team and org listings use `notes_path` | Indexes in the catalog |
| Missing indexes on `audit_log`, `session`, `verification` | Not done. No query exists yet that would use them | |
| Expired auth rows pile up | Open. Not checked whether Better Auth deletes expired `session` and `verification` rows itself. Reading its session lookup and verification paths settles it. Task 25's README states the answer | |
| Provider tokens stored in plain text | Task 11 | `encryptOAuthTokens` exists in `oauth2/utils.mjs` |
| `audit_head()` is callable by anyone | Wrong. Migration 0004 revokes it from `public` | `has_function_privilege('public', …)` is false |
| Migrations are not checksummed | Not done in phase 1. Migrations are edited in place until the first deployment and append-only after it. A checksum column belongs with the first release | `migrate.ts` |

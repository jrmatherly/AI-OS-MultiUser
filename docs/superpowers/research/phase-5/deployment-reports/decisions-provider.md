# Track: decision 6 (the server registers its provider) and the faults in our code

Written 2026-12-25 at our `e6d9e7b`. OpenShell and its TypeScript SDK were read at tag `v0.1.14`.
Labels: [S] read in source, [D] read in docs, [R] run, [I] inferred, [N] not found.
Short paths: `provider.rs`, `sandbox.rs`, `validation.rs` are in `crates/openshell-server/src/grpc/`. `compute/mod.rs`, `supervisor_owner.rs` and `supervisor_session.rs` are in `crates/openshell-server/src/`. `client.ts`, `errors.ts` and `routing.ts` are in the SDK repo's `src/`. Our files are in `apps/server/src/assistant/` unless a path is given.
"Run" means small Node scripts against a silent listener and a fake gRPC gateway on 127.0.0.1. No real gateway was run.

## 1. Decision 6

### The calls

`client.raw` is the generated client (`client.ts:1219-1223`). It throws Connect's `ConnectError`, whose `code` is a number. The curated methods throw `SdkError`, whose `code` is a word and whose `connectCode` is the number (`errors.ts:45-105`) [S, R]. Every raw call takes `{ timeoutMs }` as its second argument. It ends on time against a silent listener, with and without TLS [R].
All requests carry `workspaceScope: { selection: { case: "workspace", value: "default" } }`.

| Call | Rest of the request | When the thing exists, or is stale | Role, scope |
|---|---|---|---|
| `lintProviderProfiles` | `profiles: [{ source, profile }]` | Returns `valid: false` and "already exists" (`provider.rs:3444-3448`, `4236-4248`) | user, `provider:read` |
| `importProviderProfiles` | the same | **Does not throw.** Returns `imported: false` with diagnostics (`:3236-3241`) | admin, `provider:write` |
| `getProviderProfile` | `id` | Throws `NotFound` (5) when absent (`:3184-3186`). Gives `resourceVersion` | user, `provider:read` |
| `updateProviderProfiles` | `id`, `profile: { source, profile }`, `expectedResourceVersion` (bigint) | Zero is refused in a diagnostic (`:3335-3343`). A stale one throws `Aborted` (10) (`:3381-3385`). An invalid one returns `updated: false` | admin, `provider:write` |
| `createProvider` | `provider: { metadata: { name }, type, profileWorkspace: "default", credentials }` | Throws `AlreadyExists` (6) (`:303-308`) | admin, `provider:write` |
| `updateProvider` | the same `provider` | Version 0 means "the current one" (`:526-530`). A wrong `type` or `profileWorkspace` throws `InvalidArgument` (3) (`:496-508`). Credentials merge by key | admin, `provider:write` |

Roles are in `proto/openshell.proto:322-416` [S]. An ordinary client certificate is a platform administrator while OpenID Connect is off (`auth/workspace_authz.rs:269-271`) [S].

**Do not lint at start.** Lint reports an error for a profile that is already there, so it would fail every second start [S]. Import and update run the same validator (`:3222`, `:3326`).

### The smallest sequence that is safe to repeat

1. Import. If `imported` is true, go to 3.
2. Get the profile, then update it with the version just read. Throw unless `updated`. If the get says `NotFound`, the import failed because the profile is invalid.
3. Create the provider. On `AlreadyExists`, update it.

A prototype of this ran against the fake gateway, about 30 lines [R]: first start `import, create`. Every later start `import, get, update, create, updateProvider`. It also type-checks against SDK 0.1.14 [R].

It always writes and never compares. `getProvider` answers `REDACTED` for the key (`provider.rs:58-70`) [S], so a changed key cannot be seen anyway.

| Case | What happens |
|---|---|
| Second start, nothing changed | Same values are written and two version numbers go up. Attached sandboxes are told, and nothing changes for them [S, I] |
| Changed meter address | The profile's one endpoint moves. Running sandboxes get a new binding, and old placeholders are revoked (docs `how-it-works/providers/profiles.mdx:227-231`) [D] |
| Changed meter key | The new value is stored under a new handle first, then the old one is deleted (`provider.rs:929-1014`) [S]. It reads no old value, so it should also repair a provider whose encryption key was lost [I] |
| A sandbox runs while the key changes | A process already running keeps the old value. New processes get the new one (`crates/openshell-cli/src/commands/provider.rs:2984-2988`) [S]. **It does not matter to us.** We read the key only at server start, and a new server process knows no old sandbox |
| Two servers start at once | One wins. The other gets `Aborted` on the profile, or `imported: false` [R]. The next try succeeds. The chart runs one pod with `Recreate` (`deploy/chart/templates/deployment.yaml:9-12`) [S] |
| Gateway not reachable | See below |

### When the gateway cannot be reached

**Start anyway. Register at start, and again before the first sandbox if that failed.**
- Refusing to start takes the notes down with an optional feature, and makes our start depend on another chart's.
- A retry timer adds a loop that nothing reads.
- Keep one promise in `openShellRuntime`: `registered ??= register()`. `main.ts` calls it once and logs a fixed word on failure. `start(userId)` awaits it as a new step, `register`. Clear it when it rejects, **and when any later step of a start fails**. A gateway that lost its database then heals at the next question.
- Each call gets 10 s, so the step is bounded.

### Names, and where the profile lives

- **Name the profile and the provider after the deployment**, with 14 hex characters of a SHA-256 of `PUBLIC_URL` alone. With fixed names, two deployments on one gateway would overwrite each other's meter address and key without an error [I from `:526-530`]. `openshell.ts:61` says a gateway can serve several.
- **Keep the profile only in TypeScript**, as a function of the meter's URL, beside `openshell.ts`. Delete `deploy/assistant/profile.yaml`. The raw call takes a message, not YAML, and the server image does not hold `deploy/`. Today there are three copies: the YAML, `provider.mjs`, and `openshell.sandbox.ts:159-208`. The last should call the same function, with `curl` added.
- **Port:** `Number(new URL(url).port)` is 0 for `https://host`. The trial's `provider.mjs` does that. Use 443 or 80 instead [R]. `isMeterUrl` accepts such a URL (`packages/core/src/config/assistant.ts:57-67`).
- `openShellRuntime` does not get the meter's key today. `main.ts:89` must pass `keys.meter`.

**For an operator by hand: nothing stays.** Remove `ASSISTANT_PROVIDER` (`assistant.ts:77`, `values.schema.json:51`, `deploy/README.md:481`) and steps 2 to 4 of `deploy/README.md:546-555`. Their certificate is already an administrator, so doing it by hand protects nothing.

## 2. The faults

### 2.1 A gateway restart loses the conversation. Confirmed

- With skills: `openshell.ts:188-197` turns any exec failure into `SandboxError`. `pool.ts:301-307` ends the turn as `SANDBOX`, and `pool.ts:340-343` drops the sandbox and its chats.
- Without skills: `openshell.ts:173` turns the refused exec into exit code 1. `claude` never sends `init`, so `turn.ts:515` ends with `SANDBOX`. The same drop follows.

**The error** is `SdkError`, `code: "rpc"`, `connectCode: 9`, message `[rpc] sandbox is not ready` [R]. The source is `sandbox.rs:353-357`.
**It is not the only one.** The record names `failed_precondition` alone. A fix for that alone would still lose conversations:

| When | What the SDK throws |
|---|---|
| The gateway's pod is down. The chart's default is one StatefulSet pod [D] | `rpc`, `connectCode: 14`, at once [R] |
| The gateway crashed and its store still says Ready. An owner record counts as live for 45 s (`supervisor_owner.rs:24`, `compute/mod.rs:6631-6656`) | The exec waits 15 s for the supervisor, then `connectCode: 14`, "supervisor relay failed" (`sandbox.rs:4224-4232`) [S] |
| The supervisor does not open the stream within 10 s | `connectCode: 4`, `code: "canceled"` (`sandbox.rs:4309-4314`) [S] |

**Fix: one new method, `Sandbox.ready(signal)`,** called in `pool.ts` `events` before `run.reading = true` (`:267`), so it covers both paths.
- It loops for up to 90 s: a fresh client, then `waitReady(name, left, { signal })`, then `exec(name, ["true"])`. It goes round again on codes 9, 14 and 4. The trial saw about 50 s from the start of a restart.
- `waitReady` alone is not enough, because of the 45 s row.
- **Do not retry in `turn.ts` or `spawn`.** Code 14 can also arrive after `claude` has started, and its input is already spent.
- **A sandbox that is really gone** ends at once: `not_found`, or `waitReady` throwing `code: "connect"` for the phases error, stopped and suspended (`client.ts:1383-1388`) [S, R]. One that never returns ends at 90 s as `SANDBOX`, as today.
- If the person stops the turn meanwhile, go on to `runTurn`, which ends it `STOPPED`. Do not report `SANDBOX`.
- A prototype of the loop passed seven cases on the fake: gateway down, not ready, Ready with no session, gone, error, never back, stopped by the person [R].
- Other places: `sandbox.ts:11-35`, and `testing/assistant.ts:58` and `:113`.

**Tests.** `pool.test.ts`: "a gateway that comes back keeps the conversation", with skills and without. `openshell.test.ts`: the seven cases. The kind job: ask right after a restart, not once the supervisor is Ready.
**Could break:** each turn gains one exec, not measured. A dead sandbox can take 90 s to report. The turn's own clock has not started, because `createBudget` is inside `runTurn` (`turn.ts:195`).

### 2.2 Calls with no deadline. Confirmed

`client.ts:1233`, `:1351` and `:2002` take no options. `timeoutMs` on the raw calls works [R].
- `delete` (three places: `openshell.ts:97`, `:110`, `:227`): `raw.deleteSandbox({ ...ws, name, allowMissing: true }, { timeoutMs: 30_000 })`.
- `create`: `raw.createSandbox({ ...ws, name, labels, spec: { template: { image, resources }, providers: [provider] } }, { timeoutMs: 60_000 })`. Naming the provider here removes the attach step. `sandbox.rs:1623` gives such a sandbox its attachment identity [S]. It must pass the real suite first. If it does not, keep `raw.attachSandboxProvider({ ...ws, sandbox: name, provider }, { timeoutMs: 30_000 })`.
- `place`: add `signal: AbortSignal.timeout(35_000)` at `openshell.ts:182`. It ends as `code: "canceled"` [R].

**Test:** "a gateway that accepts and never answers ends start, stop and place", against `net.createServer`, with short deadlines passed in. The fake in `openshell.test.ts:101-183` changes with the calls.
**Could break:** a create cut off by its deadline may still finish on the gateway. The next start deletes that name, and 2.4 sweeps it.

### 2.3 Certificate reload. Confirmed, and wider than recorded

`openshell.ts:78-86` reads the files once and keeps one client.
**A second fault sits on the same lines, and nobody had written it down.** When the connection goes silent (a lost node, a dropped network-table entry), every later call on that client times out, and a new client works at once [R]. Connect's keep-alive ping is off by default, and the SDK does not expose it (`transport.ts:131-144`) [S]. With 2.2 alone, one dead connection would fail every person's start.
**Fix:** read the files and connect at each `start`, and in each round of `ready`. Read them once when the server starts too, so a wrong path still stops it. Mount the Secret as a folder, not with `subPath`, or it never updates.
**Test:** two starts with the certificate file replaced between them present two certificates to a local TLS listener.
**Could break:** an old client's connection lives up to 15 idle minutes. That is Connect's default.

### 2.4 Leftovers after a crash. Confirmed

- **Label at create:** `labels: { "aios-deployment": <the 14 characters> }`. A value may have 63 characters of letters, digits, `-`, `_` and `.` (`validation.rs:903-940`) [S], so the URL itself will not do.
- **Sweep:** `raw.listSandboxes({ ...ws, labelSelector: "aios-deployment=<hash>", pageSize: 1000 }, { timeoutMs: 30_000 })`, then delete each. Zero means 100 and 1000 is the most. `nextPageToken` is empty on the last page (`proto/openshell.proto:1644-1660`, `:1776-1779`) [S].
- **When:** once in the life of the process, before its first sandbox. If the gateway is down at start, do it before the first `start` goes on. **Never repeat it after a sandbox has started.** Keep it apart from the registration promise, which does repeat.
- **What protects another deployment:** the selector matches one exact value, a hash of `PUBLIC_URL`. Two installs with the same `PUBLIC_URL` on one gateway would delete each other's sandboxes. They already do at each start, because `sandboxName` hashes the same text. One gateway for each deployment removes the case.
- **Tests:** "leftovers with this deployment's label go, and another's stay", "a second registration does not sweep". The kind job kills the server and counts pods.

### 2.5 The log's two forms. One is real, and there are more

- **The plain HTTP form is real.** `proxy.rs:2339`, `:2485`, `:2517` and `:2631` in `crates/openshell-supervisor-network/src` set a process on an HTTP line [S].
- **The `NET:REFUSE ... node(1234) -> ip:port/tcp` form is written by nothing at v0.1.11 or v0.1.14.** It is only in the formatter's own test (`crates/openshell-ocsf/src/format/shorthand.rs:772`). The network crate writes `Refuse` twice, both for DNS with a plain name (`policy_dns/mod.rs:575`, `:627`) [S]. Fix it because the change is free, not because it happens.
- **Not recorded before:** `NET:OPEN [MED] DENIED host:443` with no process (`proxy.rs:1847`, `l7/relay.rs:1465`), `NET:FAIL [MED] DENIED host:80` (`proxy.rs:2362`), and an IPv6 destination. All count as `unparsed` today [R].

**Fix** in `network.ts:30-58`. One pattern replaces `OPEN` and `REFUSE`: a line with a port becomes kind `open`, and one without stays `refuse`.
```
/^NET:(?:OPEN|REFUSE|FAIL) \[\w+\] (ALLOWED|DENIED) (?:\S+\(\d+\) -> )?(\S+?)(?::(\d+))?(?:\/\w+)?(?:\s|$)/
/^HTTP:\w+ \[\w+\] (ALLOWED|DENIED) (?:\S+\(\d+\) -> )?\w+ (\S+)(?:\s|$)/
```
Tried on nine lines: the forms above, and the kinds we already read [R]. A line with no URL, such as a refused credential, still counts as `unparsed`, which is right. **Test:** add the lines to "reads each line form" (`network.test.ts:9`).

### 2.6 The first pull and the ready wait. Confirmed as a risk

`openshell.ts:104` waits 120 s. The gateway's own limit is 1800 s (docs `how-it-works/sandboxes/overview.mdx:1251`) [D]. Our failure path deletes the sandbox, so the next question may start over.
**Fix:** wait 600 s, and tell operators to pull the image onto each node first.
**Could break:** a sandbox that no node has room for fails after 10 minutes, not 2. A person who stops the turn stays busy until the start settles (`pool.ts:488-497`), and holds one of `maxSandboxes`. A start can also outlast the 125 s a server has to stop (`main.ts:33`). The sweep covers that.
**Test:** the call order test at `openshell.test.ts:188`. The time a real pull takes is not measured.

### 2.7 Resource requests

`rawSpec` replaces `template` whole, so it must repeat the image (`client.ts:1239-1249`). The wire shape was checked by encoding it [R]:
`spec: { template: { image, resources: { requests: { cpu: "100m", memory: "192Mi" }, limits: { memory: "1Gi" } } } }`
- Quantities must be strings. A limit with no request becomes the request (`crates/openshell-driver-kubernetes/src/driver.rs:9651-9665`) [S].
- Do not use `driverConfig`. The chart refuses it by default (`allowDriverConfig: false`, `values.yaml:617`) [S].
- **It reaches the workload container only.** No setting for the per-sandbox supervisor pod was found [N]. The chart's `supervisor.resources` is for the shared supervisor (`values.yaml:118-122`). A namespace `LimitRange` is the likely way, and is not tested.
- The numbers wait for a measured long conversation.

## 3. SDK 0.1.11 to 0.1.14

The two npm packages were compared [R]. Nine JavaScript files are the same: `client`, `transport`, `errors`, `routing`, `providers`, `oidc`, `index`, `raw` and `ssh-validate`. The dependencies are the same. The generated messages gained fields and one call (`setSecretRefreshUse`). Our `openshell.ts` type-checks unchanged against 0.1.14 [R]. Nothing we use changes. The real suite's type-check and the lockfile change were not run.

## 4. What the record gets wrong, and what is new

1. `deployment.md` says the server "lints, imports and creates". Lint fails from the second start on.
2. It names one error for a restart. There are three.
3. It gives the bypass line as a live fault. No code writes it. Three other forms were missed.
4. It wants a memory request for the supervisor. No per-sandbox setting was found.
5. `deployment-gateway.md`, Q1, calls the SDK's `client` byte-identical. The code is. Its type file gained one call.
6. New: a silent connection breaks every later call (2.3).
7. New: **the network record stops for good after a gateway restart.** `pool.ts:432-433` ends the reader, so later requests of that sandbox are not written at all, only `lost: true`. The smallest fix is to open the watch again inside `log()` after `lost`, with a pause between tries. What a restarted gateway then replays is not known.
8. New: a failed `stop` is kept (`openshell.ts:227`), so a second call returns the same failure and the pods stay until that person or the server starts again. Clear the promise when it fails.
9. New: fixed provider names on a shared gateway, and the port of a URL with no port (section 1).

## 5. Build order

1. SDK 0.1.14. 2. Deadlines and a fresh client for each start (2.2, 2.3), since the rest stands on them. 3. The profile function, registration, and deleting the YAML and `ASSISTANT_PROVIDER`. 4. Labels and the sweep. 5. `Sandbox.ready` (2.1). 6. The log patterns, and opening the watch again. 7. The ready wait and the resource shape. 8. The kind job runs the whole: a restart, a killed server, a second start.

## 6. Recommendation for decision 6

**The server registers its own profile and provider, named after the deployment, without lint, when it starts and again before a sandbox when that failed. It never refuses to start over it. Delete `profile.yaml` and `ASSISTANT_PROVIDER`.**

What would change it:
- One gateway shared by several teams through OpenID Connect. The server would then need the workspace role `admin`, and an operator may want to keep that. `ASSISTANT_PROVIDER` could return, meaning "use this one and register nothing".
- A gateway whose profiles are managed by a source. It refuses imports of those ids (`provider.rs:4224-4234`).

Not checked: any of this on a real gateway, `providers` at create, whether the gateway drops a create whose deadline passed, the exec's cost for each turn, and pull times.

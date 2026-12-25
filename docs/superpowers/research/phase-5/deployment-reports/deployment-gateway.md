# Track: OpenShell version, gateway sign-in, provider commands, fallback

Written 2026-12-25. Source paths are in `ai-openshell/openshell` at `v0.1.14` unless a line says otherwise.
Labels: [S] read in source, [D] read in docs, release notes or a registry, [I] inferred, [N] not found. Nothing was run against a gateway.

## 1. Answers

### Q1. v0.1.11 to v0.1.14

**The drivers left the release.** From v0.1.13, core publishes no Docker, Podman or VM driver, and no deb, rpm or snap [D release notes v0.1.13, "Upgrade notes"]. They moved to `ai-openshell/desktop`, which has **zero GitHub releases** and one tag, `v0.1.14-pre.2` [D `gh api`, 2026-12-25]. That repo builds `openshelld` (a gateway with the drivers linked in), and its README says the macOS build in CI has no VM driver [D desktop README]. `ai-openshell/packages` has one prerelease, Linux deb/rpm only [D]. **v0.1.12 is the last release with driver binaries**, `openshell-driver-vm-aarch64-apple-darwin.tar.gz` among them [D asset list].
The Kubernetes driver stays in core, inside the gateway image [S `crates/openshell-driver-kubernetes`; sdk-typescript `hack/e2e/start-gateway.sh`: "Core's release images carry only the Kubernetes compute driver"].

| Area | Change, .11 to .14 | Breaks us? |
|---|---|---|
| TypeScript SDK | `client`, `transport`, `oidc`, `routing`, `providers`, `index`, `raw` are byte-identical. Only `src/gen/*_pb.ts` changed [S sdk-typescript, `cmp` at both tags] | No |
| Protobuf (`proto/openshell.proto`) | Additions only in the parts we use: `parent`, `timed_out`, `SetSecretRefreshUse`. Service-discovery lease messages deprecated [S diff] | No |
| Gateway config | Still `[openshell] version = 2`. A `gateway.d/*.toml` beside the config file is now merged on its own; `--config-dir ""` turns that off. `enable_sandbox_updates` is ignored [D notes .12, .13] | No. CI writes its config in a folder with no `gateway.d` |
| Driver packaging | See above | **Yes. CI's `openshell-driver-docker` download has no v0.1.13+ equivalent** |
| Provider profiles | The validator changed only for `token_grant` and `refresh` [S diff of `crates/openshell-providers/src/profiles.rs`] | No |
| Log line format | `crates/openshell-ocsf/src/format/shorthand.rs` is byte-identical [S]. The policy named on an HTTP line now names the policy that decided that request. New process start/exit events are logged | No [I]. `parseNetLine` reads neither the policy tag nor non-`NET:`/`HTTP:` lines (`network.ts:33-68`) |
| Sandbox name | Still 19 characters: `MAX_ROUTABLE_NAME_LEN` [S `crates/openshell-server/src/grpc/mod.rs:168`] | No |
| Local certificates | The default server cert now covers `host.openshell.internal`. `generate-certs` on an older bundle **rewrites the CA, server and client certs**, keeping the JWT files [D notes .14] | Mac app must re-read its client files after an OpenShell upgrade |
| Kubernetes | Chart: no default gateway resources (.12), one surge pod and drain settings (.13), `/sandbox` mode 0700 (.13), warm-pool keys renamed (.14) | We have no OpenShell chart yet. See the Kubernetes track |
| Security | GHSA-g344-x5pr-jph6 and GHSA-3wpq-8cfx-pc7f, both critical (9.6), fixed in v0.1.13: MCP and GraphQL policy bypass [D] | Our one endpoint is `protocol: rest`, so neither path is used [I] |

**Recommendation.** v0.1.14 for Kubernetes, the SDK and CI. Upstream fixes only the newest patch of a line [D `SECURITY.md`], so staying on .11 means no fixes. There is no v0.1.14 for a Mac VM today (section 5, decision 1).

Steps of the bump:
1. `apps/server/package.json`: `@ai-openshell/sdk` to `0.1.14`, then the lockfile.
2. Replace the Docker-driver job with the kind job plan 6 needs anyway. OpenShell's own SDK repo made the same move for the same reason, and its `hack/e2e/start-gateway.sh` at v0.1.14 is a working recipe: kind, Agent Sandbox `v1.0.3`, chart `oci://quay.io/ai-openshell/charts/openshell --version 0.1.14`, NodePort on 127.0.0.1:8080, local image through `kind load` [S].
3. Pin images by digest. Tag 0.1.14 today [D quay.io manifest headers]: gateway `sha256:cfb6297d0d09857f8a1677a9c5bc264f49e0a8ed1c4bf01b0eb671aa74fd00d3`, supervisor `sha256:bb353738f0204e8ca591e5835f572d639ac842e12b3ef89fe192e882c824490c`, sandbox `sha256:a8eca740f677d1ca166bb9862a86f903e3f17eb02f83f11c427c78d9e4f9200d`. Images and charts are cosign-signed from v0.1.13.
4. Run the eighteen real-sandbox tests on it. They have only met the VM and Docker drivers.

If a Docker-driver job must live on for a while, v0.1.12 is a pin-only change: gateway `7bc66d05fce1f374f5d1b3a03b85ffb3feeb89a90c3caec60fed597b7577b6b5`, docker driver `ac78851c1913aebde0fa952266f8cdd77515b67941ed3abaa165e81fd4733efc` (both x86_64 Linux), supervisor `sha256:3750e2cb0dfda4b7985cec1e3975520174483b42561517a6971d838c1f47916f`, sandbox `sha256:df6123b3de3b546e669165facec25e66fd949da08ba458effb90e48746f20362`.
A v0.1.12 driver under a v0.1.14 gateway: both speak launch protocol 1 and that crate is identical [S `crates/openshell-driver-launch/src/lib.rs:37`]. Whether the pair works is not known.

### Q2. Signing in to the gateway

There is no static "gateway token" for a client. The authenticators are mTLS, OIDC, and tokens the gateway mints for its own sandboxes, supervisors and replicas [S `auth/authenticator.rs:19-26,107-120`]. The SDK's `edgeToken` is for a Cloudflare Access proxy [S `transport.js`].

| | Mutual TLS, ordinary client cert | Mutual TLS, `OU=operator` | OpenID Connect |
|---|---|---|---|
| Needs | Gateway TLS and a client CA. On by default when a client CA is set and no OIDC issuer is [D `configuration.mdx:555`] | The above plus `mtls_auth.operator_enabled` | An HTTPS issuer and a service account in it. The issuer must be reachable from the gateway |
| Identity | Subject = the cert's CN, roles = its OUs [S `multiplex.rs`, `extract_peer_identity`] | Operator | `sub` and the roles claim |
| Permission | **Platform admin over every workspace when no OIDC is configured**: the admin role is then empty, and empty means everyone [S `lib.rs:706-709`, `auth/workspace_authz.rs:269-271`] | Platform admin, and may export stored credentials | Role plus a stored workspace membership (`user` or `admin`), and optional scopes |
| Limited to its own sandboxes? | No, except by giving the deployment its own gateway | No | Yes, by workspace. Within a workspace, all its sandboxes |
| Rotation | Gateway watches cert, key and CA files and reloads after 1 s [S `tls.rs:136-151`]. No per-certificate revocation. Checked at new handshakes only [D] | Same | Token renews itself. Client secret is read through a callback |
| SDK | `caCert`, `clientCert`, `clientKey` as buffers. We pass these | Same | `oidcToken`, or `oidcTokenProvider: clientCredentials({...})` [S README, `transport.js`] |

Facts that matter:
- An ordinary cert cannot call `GetProviderCredentials` [D `authentication.mdx`, "mTLS Operators"], and `GetProvider` returns `REDACTED` [S `grpc/provider.rs:58-70`]. So do not give our server an operator cert.
- Mixed mode exists in the code: with OIDC configured **and** `mtls_auth.enabled = true`, a cert with `OU=openshell-user` gets the user role and is then held to workspace membership by its CN [I from `multiplex.rs` and `authz.rs`]. Not documented.
- Our server is fixed to the workspace `default`: the SDK's default, and `openshell.ts:43`.
- Built-in Helm certs do not expire in practice (validity 1975 to 4096) [S `crates/openshell-bootstrap/src/pki.rs:55-57`]. With `certManager.enabled` they last 8760h and renew 720h before the end [S chart `values.yaml`]. The chart writes the client pair to Secret `openshell-client-tls`, CN `openshell-client` [S].
- **Our server would miss a rotation.** `openShellRuntime` reads the three files once and caches one client for the life of the process (`openshell.ts:87-95`). After renewal, new connections with the old cert fail once it expires.

**Kubernetes: mTLS with an ordinary client certificate, one gateway per deployment, cert-manager for renewal.** It is the chart's default, needs no identity provider, and our config already has the three paths. The gateway is the boundary, so a compromised server reaches only its own deployment's sandboxes. Close the port to everything but our server with a network policy. Offer OIDC client credentials later, for an organization that wants one shared gateway: OpenShell's docs prefer OIDC for shared gateways, and it needs new settings and a workspace setting in our code.

**Local gateway: the same mTLS, bound to 127.0.0.1, `allow_unauthenticated_users` absent.** `openshell-gateway generate-certs --output-dir <dir>` writes the CA, server, client and JWT files, keys at 0600 [S `certgen.rs:819-855`]. A program without the client key is refused. A program running as the same person can still read those files, `ca.key` among them. After generation the app may move the client key to secure storage and delete `ca.key`, since the SDK takes buffers. Whether `generate-certs` then accepts a bundle with no `ca.key` was not checked.
The gateway listens on TCP only: `bind_address` is a `SocketAddr` [S `crates/openshell-core/src/config.rs:351`]. There is no Unix socket for clients.

### Q3. Lint, import, create

Flags checked in `crates/openshell-cli/src/main.rs:999-1050` and `:1259-1370`:

```shell
# once per machine; the mTLS bundle goes in ~/.config/openshell/gateways/<name>/mtls/{ca.crt,tls.crt,tls.key}
openshell profile lint   -f deploy/assistant/profile.yaml
openshell profile import -f deploy/assistant/profile.yaml
export ANTHROPIC_API_KEY="$(cat <the ASSISTANT_METER_KEY file>)"
openshell provider create --name model --type aios-meter --credential ANTHROPIC_API_KEY
```

- `openshell provider profile lint|import` runs the same handlers, so the comments in `profile.yaml` name valid commands.
- `--credential KEY` with no value reads the environment. `KEY=<value>`, as our comment has it, puts the key in the shell history and the process list.
- Leave out `--global`: without it, profile and provider both land in workspace `default`, where our server looks. After a global import, `provider create` needs `--global-profile`.
- `lint` also calls the gateway. It is not an offline check.
- Changing the file later is `openshell profile update aios-meter -f ...`, a separate command.

**The profile should validate at v0.1.14** [I, from the parser and validator]. Every field exists (`profiles.rs:89-112, 338-428, 688-720`), the id is lowercase kebab-case (`:2142`), `auth_style: header` has its `header_name` (`:2423-2432`), and host and port pass (`:3304`). It has the same fields as upstream's own `providers/anthropic.yaml`. Our real-sandbox suite imports the same shape through the SDK at 0.1.11 (`openshell.sandbox.ts`, `beforeAll`), and the validator for these fields has not changed since. The YAML file itself has never been linted.

**The server can do it itself, and it should.** `client.raw` has `lintProviderProfiles`, `importProviderProfiles`, `updateProviderProfiles`, `createProvider` and `updateProvider`, and our tests already use import and create.
- Permission: import, update and create need workspace role `admin` and scope `provider:write`. Creating sandboxes, attaching, exec and logs need only `user` [S annotations in `proto/openshell.proto`]. With mTLS on a dedicated gateway the server already has admin, so it asks for nothing more. On a shared OIDC gateway it raises the server from Workspace User to Workspace Admin.
- Gain: host and port come from `ASSISTANT_METER_URL` and the key from `ASSISTANT_METER_KEY`. Today an operator must write both a second time, by hand, and a mismatch fails at run time.
- It must be safe to repeat: import if absent, else update with the resource version; the same for the provider.

### Q4. Credentials at rest

By default they are in the gateway's database as JSON envelopes under AES-256-GCM. Each credential has its own random key, wrapped by one 32-byte key-encryption key, with the provider name and credential key bound in as associated data [S `crates/openshell-driver-db-credstore/src/lib.rs:36,651-680`; D `configuration.mdx:1461`].
- Local: `$XDG_STATE_HOME/openshell/gateway/credentials/key-encryption-key.bin`, mode 0600 [S `:558-612`]. The key sits beside the database, so this guards a copied database, not a copied home folder.
- Kubernetes: the chart makes a Secret with the key. **Under GitOps or `helm template` the key is random on every render, and stored credentials become unreadable.** Set `server.credentialStorage.existingSecret` [D `configuration.mdx:1463`].
- Other stores: `kubernetes-secrets` (the gateway gets all Secrets in its credential namespace) and `vault`.
- For us only the meter's access key is there. It is ours and replaceable, so the default store is enough. If the server registers the provider itself, a lost key is repaired at the next start.

### Q5. Deadlines

`create`, `delete` and `attachProvider` pass no call options and take no signal or timeout, at 0.1.11 and 0.1.14 alike [S `client.js:672-703, 780-791, 1409-1421`; same file at both tags]. `waitReady` and `waitDeleted` are bounded. `buildTransport` does not expose Connect's `defaultTimeoutMs` [S `transport.js`]. Setting it on a transport of our own would also cut the long exec and log streams.

What a silent gateway does today: `start` never settles, so that person stays busy. `stop` never settles, so `pool.ts`'s `stopping` entry blocks that person's next start, and `stopAll` hangs the server's shutdown.

**Smallest fix:** make those three calls through `client.raw` with `{ timeoutMs }`, as `waitProviderReady` already does with a signal. One request shape each:
- `raw.deleteSandbox({ workspaceScope, name, allowMissing: true }, { timeoutMs: 30_000 })`
- `raw.createSandbox({ workspaceScope, name, spec: { template: { image } } }, { timeoutMs: 60_000 })`
- `raw.attachSandboxProvider({ workspaceScope, sandbox: name, provider }, { timeoutMs: 30_000 })`

A `Promise.race` is shorter but leaves the call running, and a late `create` would then make a sandbox after our clean-up. Even with a real deadline, whether the gateway abandons a create is not known; the next start deletes that name first.
Simpler still: `create` takes `providers`, so `sandbox.create({ name, image, providers: [cfg.provider] })` could drop the attach step [S `client.js:680`]. Not tried by us.
`place`'s exec has only the gateway's `timeoutSecs: 30`. `exec` takes a `signal`, so `AbortSignal.timeout(35_000)` closes that one too.

### Q6. The sandbox image

- **Contents.** Any Linux OCI image will do [D `support-matrix.mdx`]. OpenShell delivers its own static binary, so it asks for no tools. We need `claude`, `node` for `place`, and CA certificates. The kernel, not the image, must have Landlock ABI 3 and seccomp user notification.
- **User** [D `runtimes.mdx`, "Sandbox User Identity"]. It differs by driver: Docker and Podman use the image's `USER`, else 1000; **Kubernetes always uses 1000** unless `sandbox_uid` is set; the VM uses the account named `sandbox`. In our image `node` owns 1000 and `sandbox` gets another uid (our Dockerfile's comment). So the same image runs as `node` on Docker and Kubernetes and as `sandbox` on a Mac. It works because `/sandbox` is given to whichever uid runs. Making `sandbox` uid 1000 (`userdel -r node` first) removes the difference.
- **`/sandbox`** is HOME and the workspace. For the VM it must not be group- or world-writable [D]. Ours is 0755.
- **Persistence.** Kubernetes gives each sandbox a volume claim by default. `workspace_volume = "empty_dir"` (new in v0.1.13) suits us, since we delete every sandbox.
- **Architectures.** Publish `linux/amd64` and `linux/arm64`, as the server image does. Claude Code has npm packages for both. A Mac needs arm64.
- **Pinning.** Base by digest (done), Claude Code by version (done). The four apt packages are not pinned. No product code I found calls `git`, `curl` or `ps`, but the real-sandbox tests run `curl` and `ps` in this image, so only `git` can go without changing tests.
- **Digest references.** `create({ image })` takes any reference. The docs suggest an immutable digest to select new content (`overview.mdx:1136`, about image updates), and I found no driver said to refuse one [D]. The VM driver checks a registry download against the resolved digest [D `runtimes.mdx:255`]. `isPinnedImage` accepts a digest. No digest reference has been run by us on any driver.
- **Claude Code's version.** The Agent SDK names its match in `claudeCodeVersion`: 0.3.334 has 2.1.334, and today's 0.3.358 has 2.1.358 [D npm]. The docs do not require equality, but say the SDK version tracks the bundled Claude Code and that an older executable silently ignores newer options [D code.claude.com, Agent SDK TypeScript reference]. We always override the executable, so keep them equal. Nothing in the repo checks it: a test that reads the Dockerfile's version and compares it with `claudeCodeVersion` is enough.

### Q7. The fallback

Anthropic's current guide rates the choices: sandbox runtime "Good (secure defaults)", containers "Setup dependent", gVisor and virtual machines "Excellent (with correct setup)". It recommends a proxy outside the boundary that holds the credential [D code.claude.com/docs/en/agent-sdk/secure-deployment]. Our meter is already that proxy for the model key, which makes leaving OpenShell far cheaper than it was before plan 5.

| | A. Our own pods with gVisor or Kata | B. Agent Sandbox without OpenShell | C. Anthropic's sandbox runtime |
|---|---|---|---|
| What it is | Pod per person with a `runtimeClassName` | A Kubernetes resource and controller for such pods, v1.0.15 (2026-12-17). It says isolation is the RuntimeClass's job [D] | Library and CLI, v0.0.84 (2026-12-18), "Beta research preview" [D]. `bubblewrap` on Linux, `sandbox-exec` on macOS |
| `start` / `stop` | Create and delete a pod, wait for ready | Create and delete a `Sandbox` | Make and remove a folder |
| `spawn`, `place` | Kubernetes exec stream with stdin. Needs a Kubernetes client library and `pods/exec` rights | Same. Its SDKs are Go and Python, so TypeScript uses the raw API | A local child process, much like the test kit's local sandbox |
| `log` | May yield nothing, by the interface. The network record goes empty | Same | It has a violation store. Not mapped |
| Lost | Per-program network rules, the request record, DNS control, the key placeholder. The network limit becomes a NetworkPolicy to the meter alone | Same as A | All of A, plus the separate kernel. Reads are allowed by default and must be denied |
| Covers the Mac | No | No | **Yes, with no VM, image, e2fsprogs or container runtime** |

In all three the sandbox would hold what it sends the meter. The meter should then accept a turn's token alone, so no lasting key enters the sandbox: a small change in `meter.ts`.
Recommendation: **A for Kubernetes, C for the Mac.** B adds a controller and gives warm pools and pause, which we do not use. Build neither now; `SandboxRuntime` is the seam and it holds.
C is weaker than the VM the spec chose. It is tolerable only while the assistant has no shell (the owner's decision of 2026-12-05). It may not be the fallback once skills run commands.

Switch when one of these happens:
1. Plan 6's kind run cannot pass without privileged pods or weakening the cluster.
2. No signed or checksummed macOS arm64 VM driver on a maintained line exists when the Mac half is built (Mac only).
3. A sandbox escape or credential leak on our path has no fix within a time the owner sets.
4. Two weekly bumps in a row break our eighteen real-sandbox tests.

### Q8. Maturity

- **Cadence:** weekly, aimed at Tuesdays. Fifteen stable releases from v0.1.0 (2026-09-25) to v0.1.14 (2026-12-22) [D releases]. The repo dates from 2026-02-24.
- **Compatibility:** the policy says Stable interfaces do not break in patch releases, and Experimental ones may [D `support-matrix.mdx`]. In practice every release from v0.1.5 to v0.1.14 has upgrade notes with some action in them, and v0.1.7 marks one "Breaking" [D]. Hits on our path in ten weeks: header credentials need a declared placement (.8), images moved registry (.10), drivers split out (.11) and then dropped (.13). Expect real work in a bump every few weeks.
- **Security:** five published advisories: two critical and three medium, all from .6 to .12 for the last affected version, each fixed in the next one or two releases [D]. One, GHSA-ph5m-9489-x9qm, let a sandbox recover a provider's key. That is the property we use OpenShell for.
- **Support:** newest patch of the current and previous minor line only [D `SECURITY.md`].
- **Licence:** Apache-2.0. **Governance:** a CNCF project with written rules [D `GOVERNANCE.md`]. Fourteen maintainers, eleven from NVIDIA and three from Red Hat [S `MAINTAINERS.md`].
- **Direction:** a draft RFC keeps Kubernetes in core and moves desktop, packages and SDKs out [S `rfc/0019-repository-migration/README.md`]. Kubernetes is the well-kept path. The Mac path is mid-move.

## 2. What must change in our repo

- `apps/server/package.json`, `pnpm-lock.yaml`: SDK 0.1.14.
- `.github/workflows/ci.yml`, job `assistant-sandbox`: the Docker driver has no future release. Move to kind.
- `apps/server/src/assistant/openshell.ts`: deadlines on `delete`, `create`, `attachProvider` and `place`; build the client from the files at each `start` instead of once; register the profile and provider if decision 2 says so. `openshell.test.ts` fakes these calls and changes with them.
- `deploy/assistant/profile.yaml`: correct the two "Not run" comments and drop the key from the command line.
- `deploy/assistant/Dockerfile`: give `sandbox` uid 1000, drop `git`, and add a version check against `claudeCodeVersion`.
- `deploy/chart`: mount the OpenShell client Secret, set the three `ASSISTANT_OPENSHELL_*` paths, and allow egress to the gateway.
- `deploy/ASSISTANT.md` (new): own gateway per deployment, `existingSecret` for the encryption key, no operator certificate.

## 3. Statements now wrong or incomplete

- Skeleton, "the desktop app downloads OpenShell's release files ... with the VM driver": true to v0.1.12, false from v0.1.13.
- Skeleton, "how the server authenticates: the gateway's own token, mutual TLS, or OpenID Connect": there is no client token.
- Skeleton, "The gateway refuses to start with no user authentication set": a configured `gateway_jwt` is also enough to start [D `configuration.mdx:661`]. It then has no way to admit a user.
- Skeleton, "How OpenShell's supervisor is told to trust a private certificate authority is not known": `[openshell.supervisor.network] additional_ca_bundle`, a PEM file read once at startup, symlinks refused. v0.1.14 makes it work with shared supervisors [D `configuration.mdx:183-200`, notes .14].
- Skeleton, profile "not linted", and `profile.yaml`'s "flags unverified": the flags are now checked in source. Still not run.
- `prototypes.md`, "How OpenShell stores a credential at rest" not checked: answered in Q4.
- The brief's open point on `openshell-driver-*`: answered in Q1.
- Spec, "OpenShell supports Kubernetes and Apple Silicon": the support matrix still says so. No current release file delivers the Mac VM.

## 4. What only a run can settle

1. The real-sandbox suite on the Kubernetes driver at v0.1.14, log lines included: adapt `start-gateway.sh` in the CI job, then `pnpm --filter @aios/server test:sandbox`. The meter listens on the runner, so the address a pod reaches it by comes first (Kubernetes track).
2. The profile file: against that gateway, the two `openshell profile` commands of Q3. Both must exit 0.
3. mTLS end to end: the same install with TLS on and no `allow_unauthenticated_users`, the suite with `OPENSHELL_CA`, `_CERT` and `_KEY` from `openshell-client-tls`. Then one call with no cert, which must fail.
4. Rotation: replace the client Secret with a short-lived pair, wait past the old one's end, start one sandbox.
5. `create` with `providers` instead of `attachProvider`: change that line, run the suite.
6. A digest image: push to a registry, set `ASSISTANT_IMAGE` to `name@sha256:...`, start one sandbox per driver.
7. A v0.1.12 VM driver under a v0.1.14 gateway, only if decision 1 needs it: start both, create one sandbox.
8. A dead gateway: point the server at a TCP listener that never answers. `start`, `stop` and shutdown must each end within their deadline.

## 5. Decisions for the owner

1. **The Mac's OpenShell version.**
   (a) Wait for `ai-openshell/desktop` to release. (b) Pin v0.1.12 for the Mac only. (c) Build the driver ourselves from the desktop repo. (d) Use the sandbox runtime on the Mac.
   Recommend: split plan 6, ship Kubernetes on v0.1.14 first, and take (a). (b) is an unmaintained patch with two known critical advisories, on a path we do not use, and suits only a test build. (c) makes us the vendor of a hypervisor build. (d) reopens the owner's choice of OpenShell for the Mac. The Mac track may know more.
2. **Who registers the provider.** (a) The server, at start. (b) An operator, with the four commands. Recommend (a): it removes a hand-copied key and address, and on a dedicated gateway it needs no new permission.
3. **One gateway per deployment, or a shared one.** Recommend one each, with mTLS. A shared gateway needs OIDC, a workspace setting and more code, and nobody has asked for it.
4. **How often OpenShell is bumped.** (a) Every release. (b) Monthly, and at once for an advisory on our path. Recommend (b), always to the newest patch.
5. **The fallback triggers in Q7**, and the number of days in trigger 3. Recommend 14.

## 6. Not checked

- Nothing was run. "Does not break" comes from reading source and notes. GitHub's compare lists only 300 files, so I diffed the files named here, not the whole tree.
- The Helm chart beyond its TLS, credential and image values.
- Whether the gateway stops work when a client's deadline passes.
- Whether exec ends the remote process on cancel (already open in `sandbox.ts`).
- cosign verification of the 0.1.14 images. Digests were read, no image was pulled.
- The sandbox runtime page was read in part, and Agent Sandbox from its README only.
- gVisor under OpenShell, and Claude Code under gVisor.
- Bedrock, Vertex and Foundry profiles.

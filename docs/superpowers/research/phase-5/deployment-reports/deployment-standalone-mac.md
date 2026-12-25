# Standalone assistant on Apple Silicon: OpenShell's VM driver, no container runtime

Read on 2026-12-25. Read only: nothing was run, built or downloaded except text (source files, one generated Homebrew formula, checksum lists).
Sources: `core@TAG` = ai-openshell/openshell at that tag. `desktop@ae71b2f` = ai-openshell/desktop `main`, 2026-12-24. `packages#N` = issue or pull request in ai-openshell/packages.
Labels: [S] read in source, [D] read in docs, [I] inferred, [N] not found or not checked.
`drv` = `crates/openshell-driver-vm/src`.

## 1. Answers

### 1.1 Where the VM driver is
**No current OpenShell release has a VM driver for macOS. v0.1.12 is the last one that does.**
- Core stopped publishing the Docker, Podman and VM driver binaries in v0.1.13. They "are moving" to ai-openshell/packages and ai-openshell/desktop [S, v0.1.13 release notes, #6423].
- v0.1.14's gateway does not contain the driver. It still looks for a separate `openshell-driver-vm` and starts it (core@v0.1.14 `crates/openshell-gateway/src/vm.rs`, `DRIVER_BIN_NAME`, `resolve_compute_driver_bin`) [S]. Its Homebrew formula dropped the driver and its entitlement step (diff of `openshell.rb` between v0.1.11 and v0.1.14) [S].
- ai-openshell/desktop has no release, only a tag. Its macOS CI builds `openshelld` (gateway, drivers and host supervisor in one binary) with `--features driver-docker,driver-podman`, so without the VM driver (`.github/workflows/build-binaries-macos.yml`; the README says so too) [S].
- packages#36 is open and unmerged (last updated 2026-12-17). It builds a macOS `openshelld` with the VM driver. Its author reports a sandbox ran from the tarball on a Mac. The CI job, `brew install` and the service were not run [S, as reported]. packages#35 says GitHub's macOS runners cannot start a VM.

Files a Mac needs with v0.1.12 (sizes and SHA-256 from the GitHub release API; the driver's hash also matches `openshell-checksums-sha256.txt`) [S]:

| File | Bytes | SHA-256 |
|---|---|---|
| `openshell-gateway-aarch64-apple-darwin.tar.gz` | 39,403,483 | `5b38d9f77a8ed0eee448dea8d2266dae0f4bbc880f6769e7604bf595c93ef6cc` |
| `openshell-driver-vm-aarch64-apple-darwin.tar.gz` | 37,941,118 | `f1c11371e44e00e1597b40b822dfb88ef1939ec04836a08e0e515d2700f22788` |

- v0.1.11, the pin we ran: gateway 37,744,901 bytes `2c3652b4…`, driver 37,770,186 bytes `9b0f3981…`. v0.1.14: gateway 39,944,155 bytes `1be952f4…`, no driver.
- Each checked tarball (driver 0.1.11 and 0.1.12, gateway 0.1.14) has one GitHub attestation. I counted it and did not verify it.
- The CLI is not needed. Our SDK's raw client has `createProvider`, `importProviderProfiles` and `lintProviderProfiles` (`@ai-openshell/sdk` 0.1.11 types) [S].
- v0.1.12's driver embeds libkrun, libkrunfw (with a Linux kernel), umoci, the guest sandbox and a macOS supervisor (`drv/embedded_runtime.rs`, README:15,270) [S].

A later version changes the list. At desktop@ae71b2f the driver embeds only umoci. `kernel_path` (a Linux `Image` from `quay.io/ai-openshell/sandbox-kernel`) and `sandbox_runtime_path` (`openshell-sandbox-aarch64-unknown-linux-musl`, 4.5 MB in v0.1.14) become required settings (driver README; `drivers/vm.rs` `check_availability`) [S]. Core publishes no macOS supervisor, so `openshelld`, which contains one, is the practical form.

### 1.2 e2fsprogs
**Still needed, on every sandbox start. A prepared rootfs or disk does not avoid it.** Same calls in v0.1.12 and desktop@ae71b2f. `drv/rootfs.rs` is identical in v0.1.11 and v0.1.12.

| Tool | Call | When |
|---|---|---|
| `mke2fs` (or `mkfs.ext4`) | `format_ext4_image_from_dir`, `-t ext4 -E root_owner=0:0 -d <dir>` | Each new root disk, each new prepared image, once for the overlay template |
| `debugfs` | `write_rootfs_image_file`, `set_rootfs_image_file_mode`, reading the image's `sandbox` user | **Every start**: `inject_guest_boundary_bundle` writes the sandbox's config, certificate and key into its new overlay |
| `e2fsck -p -f` | `recover_rootfs_image` | Restarting a sandbox with a preserved overlay. `config preflight` checks all three tools |

- Lookup: `PATH` first, then `/opt/homebrew/opt/e2fsprogs` and `/usr/local/opt/e2fsprogs` (core@v0.1.12 `crates/openshell-core/src/e2fsprogs.rs`) [S]. We give the gateway a `PATH` with our folder first, then `/usr/bin:/bin`. The driver also runs `cp -c`.
- v0.1.14's docs still say OpenShell "does not install or manage these host dependencies" (`docs/how-it-works/gateways/configuration.mdx:2721`) [S].

Routes:
- **Built in our CI, shipped in the app.** Build pinned 1.47.4 for arm64 from its source archive, signed and notarized with the app. Works offline. Recommended.
- **Built in our CI, fetched at first run.** Same duties, plus one more download that can fail.
- **Homebrew's bottle fetched by the app.** The formula depends on `gettext` [D, formulae.brew.sh API], so its libraries need relocating and re-signing [I]. More work than a build. We would not be the distributor if the person's Mac fetched it from Homebrew's host [I].
- **Avoided.** Not possible without changing the driver. Desktop issue #155 asks for a prebuilt bootstrap disk and has no such setting today. It would not remove the `debugfs` call.

GPL-2.0 (e2fsprogs `NOTICE`, read whole for section 3). The tools are GPL-2.0. `libext2fs` and `libe2p` are LGPL-2.0, `libuuid` BSD, `libet` and `libss` MIT.
- Section 3 lets us ship binaries if we also (a) ship the complete source, or (b) include a written offer valid at least three years to anyone. Route (c), passing on someone else's offer, is for noncommercial distribution only.
- Its last paragraph counts equal access to the source from the same place as distributing the source. **So the simplest compliance is the source archive, our build script and any patches as files on the same GitHub release as the app.** That covers a bundled binary because the app is downloaded there [I]. An in-app updater delivers the app too, so the notice must name the source's address [I].
- "Complete source" includes the scripts that control compilation, so the CI build script counts.
- Sections 1 and 2: keep copyright and warranty notices and give the licence text. The app needs a "Third-party licences" page with e2fsprogs' name, version, notices, the GPL and LGPL texts and the source address. Running it as a separate program is aggregation, so our code is not covered [I]. This is a reading of the text, not legal advice.
- **The same duty applies to the VM driver if we mirror or re-sign it.** libkrunfw carries a Linux kernel, GPL-2.0-only, and its README says binary distributions must come with that kernel's source and the library's own [D, libkrun/libkrunfw README]. If the app downloads the driver from OpenShell's own release, OpenShell is the distributor [I].

### 1.3 The sandbox image with no container runtime
**Use the registry route, pinned by digest, with the same reference as `bootstrap_image` and as the sandbox image.** No runtime is needed.
- The driver tries a local Docker or Podman first, then warns and falls back to the registry (`resolve_local_container_image`) [S]. On a Mac with Docker running it uses that engine's copy if the reference exists there.
- **Registry.** Anonymous pull works. A private one needs `OPENSHELL_REGISTRY_TOKEN` (`registry_auth`). The driver verifies the manifest against the digest (`pin_registry_reference`).
- **When the sandbox image equals the bootstrap image, it is the root disk and no second disk is prepared** (`prepare_runtime_images`, `image_ref.trim() == bootstrap_image_ref.trim()`) [S]. A digest-pinned bootstrap hit makes no registry call, so later starts need no network for the image (`ensure_cached_registry_rootfs_image`) [S]. The separate prepared-image route authenticates to the registry on every start, even on a cache hit (`ensure_prepared_registry_image_disk`) [S].
- The bootstrap image must hold `/bin/bash`, `mount`, `chroot` and `sed` (`validate_sandbox_rootfs`). `deploy/assistant/Dockerfile` is Debian bookworm-slim, so it should [I].
- `bootstrap_image` unset falls back to `default_image`. The documented default is `nvcr.io/nvidia/base/ubuntu:24.04`, so we must set ours or a Mac pulls a second image.
- **Rootfs tar.** Works without a registry, but the bootstrap image is still resolved first, so it saves nothing. The file must sit one folder deep in the staging folder, it is deleted after use, and it is hashed and copied on each request (`validate_rootfs_tar_path`, `ensure_prepared_rootfs_tar_disk`) [S].
- **Prepared disk.** No setting takes one [S, settings; and desktop#155]. Writing into the driver's private cache would work until its key changes. Not recommended.

Disk use [S unless marked]: `<state>/images/<id>/rootfs.ext4` is content plus 25% (at least 256 MiB), at least 512 MiB, plus layers and an unpacked copy during the build. The per-sandbox overlay is a sparse 4 GiB file, cloned from a template (`cp -c`). For the measured 1.47 GB image, expect about 2 GB at rest and several GB free while building [I].

New versions: the cache key holds the layout, the OpenShell version, the guest runtime's hash and the image digest (`bootstrap_image_cache_identity`). A new image or OpenShell version builds a new disk. **I found no code that removes old image disks**, and the README says older cache files stay. Our app must delete `images/` entries on an update, with the gateway stopped. The driver does prune its old extracted libkrun folders (`cleanup_old_versions`).

### 1.4 The socket path
macOS allows 103 bytes plus the terminator. Two kinds of socket:
- **Gateway to driver:** `<state_dir>/run/<6 random>/driver.sock` (core@v0.1.12 `launcher.rs:30,167-222`) [S]. That adds 23 bytes, so **`state_dir` may be at most 80 bytes**.
- **Per sandbox:** in v0.1.11, v0.1.12 and desktop these sit in `/tmp/os-<uid>-<32 hex>/<sandbox id>/control.sock`, mode 0700, whatever `state_dir` is (`allocate_socket_root`) [S]. 94 bytes with uid 501 and a 36-character id (counted).

| User name | `state_dir` | `state_dir` bytes | Socket bytes |
|---|---|---|---|
| `maria` (5) | `~/Library/Application Support/AIOS/openshell/vm` | 58 | 81 |
| `christopher.montgomery` (22) | same | 75 | 98 |
| `maximiliana.featherstonehaugh` (29) | same | 82 | **105, fails** |
| `maximiliana.featherstonehaugh` (29) | `~/Library/Application Support/AIOS/vm` | 72 | 95 |
| `anne-marie.vandenberghe-oconnor` (31) | `~/Library/Application Support/AIOS/vm` | 74 | 97 |

**Safe place: `<userData>/vm`**, which holds up to a 37-byte user name, with a check that falls back to `~/.aios-vm`. That keeps everything in the one folder the app owns. `--user-data-dir` and test folders under `$TMPDIR` are long, so tests need the same fallback. `$TMPDIR` and `/tmp` are wrong for the state itself: `/usr/libexec/tmp_cleaner` removes files in `/tmp` untouched for 3 days (read on this Mac). It deletes files and empty folders only, so live sockets survive [I].

### 1.5 Local access and ports
**One TCP port cannot be avoided: the gateway's. The meter's could be, with extra work.**
- The gateway listens on TCP only. `bind_gateway_listener` takes a `SocketAddr` and calls `TcpListener::bind` in v0.1.14 (`gateway_listener.rs`), identical in v0.1.12 [S]. I found no Unix socket setting for it in the CLI flags or config docs.
- VM guests have no network card. Guest traffic goes over vsock to a supervisor on the Mac, which makes the connection (README:291; docs `runtimes.mdx:257`) [S]. That supervisor dials the approved address with `TcpStream` (`proxy/destination.rs`, `UpstreamConnector::connect`) and there is no Unix socket upstream [S]. **So a meter reached as `host.openshell.internal` needs a TCP listener on the Mac.** `127.0.0.1` is enough: `session-core.md:40` saw that work.
- The VM supervisor opens no proxy port: with an isolation source it "consumes isolation-boundary streams" (`proxy.rs:349-358`) [S]. The health and metrics listeners are off by default (`--health-port` 0, `--metrics-port` 0) [S].

So, with the assistant **on**, exactly:

| Port | Bound | Guard |
|---|---|---|
| Gateway, a free port chosen at launch | `127.0.0.1` | TLS, and a client certificate for every user call. The app makes the certificates with `generate-certs`. Run already on the VM driver (`session-core.md:34`, `step5-gateway.toml`) |
| Meter, a free port chosen at launch | `127.0.0.1` | The meter key (`x-api-key`) and a live turn's token, checked at `meter.ts:425-445`. New meter key at each launch |

- A client certificate is optional at the handshake. Calls without one are refused by authorization, not by the connection (docs `configuration.mdx`, "Client certificates are optional at the transport layer") [D]. Another account on the Mac can connect and learn that a gateway is there. It cannot call it.
- A program running as the same person can read the client key file and use the gateway. That is the same limit the app's own socket folder has. The gateway then holds only the meter key, never the person's model key.
- `ASSISTANT_METER_PORT` refuses 0 and the provider profile names a fixed port 8788, so a chosen port means importing the profile again at launch.
- **Keeping the meter off TCP.** Our server could run a small Node relay in the sandbox through `execInteractive`: `claude` calls `127.0.0.1` in the guest, the relay carries bytes over the exec stream, and the server hands them to the meter in process. The sandbox code permits workload loopback sockets (`linux/socket_confinement.rs`, `network_broker.rs`) [S]. That a relay works end to end is [I]. It removes one port of two, so it does not meet the rule by itself.
- OpenShell sends telemetry by default. Set `OPENSHELL_TELEMETRY_ENABLED=false` (docs `observability/telemetry.mdx:22`) [S].

The rule still holds as written if the assistant is off until the person turns it on: standalone opens no TCP port **by default**.

### 1.6 Signing, notarization, quarantine
- **Entitlement:** `com.apple.security.hypervisor`, nothing else (`crates/openshell-driver-vm/entitlements.plist`; the driver uses Hypervisor.framework through libkrun, not Virtualization.framework) [S]. Apple says it is required for the Hypervisor APIs in any process and lists no approval step [D].
- **Upstream signing:** ad hoc. The release workflow runs `codesign --entitlements … --force -s -` on the driver, with no Developer ID, no hardened runtime and no notarization (core@v0.1.12 `.github/actions/build-rust-binary/action.yml:75`, `build-vm-driver-macos.yml`) [S]. The gateway gets no signing step there. Apple Silicon needs at least an ad hoc signature, which the linker adds [I].
- **Quarantine:** an app marks the files it creates only when `LSFileQuarantineEnabled` is set [D]. The installed AIOS.app does not set it (read on this Mac), nor does our Electron version's own `Info.plist`. Files written by Node's `fs` should therefore carry no quarantine mark, and Gatekeeper's notarization check should not stop them [I]. Electron's own download manager may add the mark [N], so use Node or `net.fetch` and write the file ourselves. macOS still scans every new program for known malware [D].
- **A child does not inherit the app's hardened runtime** [I]. So the app can start upstream's ad hoc binaries as they are. No entitlement is added to AIOS.app.
- **If we bundle or re-sign the v0.1.12 driver it gets harder.** Notarization needs the hardened runtime. The driver writes `libkrun.dylib` to disk, sets `DYLD_LIBRARY_PATH`, restarts itself and loads the library (`main.rs:571-616`, `ffi.rs:112-200`) [S]. Under the hardened runtime that needs `cs.disable-library-validation` and perhaps `cs.allow-dyld-environment-variables` [D, then I]. Newer drivers link libkrun statically (`Cargo.toml`, `libkrun = "=1.19.6"`; no `dlopen` in the source), so they need only the hypervisor entitlement [I].
- **electron-builder** signs every nested binary with `entitlementsInherit`, for us `allow-jit` only, and that replaces a nested binary's own entitlements. A bundled driver or `openshelld` needs its own entitlements through a custom `mac.sign` hook (app-builder-lib 26.18.0 `out/mac/MacTargetHelper.js`, `getOptionsForFile`) [S; the hook is I]. e2fsprogs needs none.
- An organization that blocks unsigned software on its Macs would block upstream's binaries [I].

### 1.7 The person's own model key
What works today:
- `readSecrets`/`writeSecrets` (`apps/desktop/src/secrets.ts`) seal a small JSON file with the operating system's secure storage. The model key fits as an optional field. `isSecrets` ignores unknown fields, so old files still open. Backups list their contents by name, so the key stays out unless added.
- `standaloneEnv` (`first-run.ts:96`) builds the server's settings, sent to the server process in a message, not in its environment. `parseAssistantKeys` reads `ASSISTANT_MODEL_KEY` and `ASSISTANT_METER_KEY` from there. Nothing else is needed for the key to reach the meter.

What does not:
- **`standalone.ts` never opens the meter or stops the sandboxes.** `buildDeps` makes both, but `meter.listen`, `pool.stopAll` and `meter.close` are called only in `main.ts:run`. With the settings passed today, every turn would end with `MODEL`.
- There is no screen to enter, check, replace or remove a key, and changing settings needs a server restart.

Role: the local account is the organization's owner and has the `admin` role (`auth/bootstrap.ts:182,270`). `standalone.spec.ts:187` says the same. So the budget routes, the price routes and skill approval already pass for it. **An owner approves their own skill, by the decision of 2026-12-05**, so standalone needs no new rule.
- `Shell.tsx:97-138` shows Assistant, Skills and Usage as soon as the assistant is on. Only Members, Teams and the like are hidden in standalone.
- No limit exists until someone sets one (`standing()` gives `limit: null`), so a person alone has no spending limit by default.
- `ASSISTANT_PERSONAL_NOTES` defaults to off. Then `grill-me` and `onboard` are not offered. The operator's name is required when it is on.

Anthropic's page on Claude Code says products may preinstall it if the binary is unmodified, each end user uses their own key, and nobody resells usage [D, code.claude.com/docs/en/legal-and-compliance]. The person's own key in standalone fits that. The same page also says customers may not remove or restrict its built-in authentication methods. **How that applies to our image, where `claude` reaches only the meter, and to an organization's key serving its members, is a question for Anthropic, not for this report.**

### 1.8 Lifecycle and memory
- **Start:** when the person first opens the assistant, not at app launch. The pool already starts a sandbox on demand. The owner is Electron's main process, beside `createSupervisor`.
- **Stop:** `before-quit` awaits `shutDown()`. The order must be `pool.stopAll()` (deletes sandboxes), the server, then SIGTERM to the gateway. The driver allows up to 22 s for a supervisor and 5 s for a VM (docs `runtimes.mdx`). Our server grace is 5 s, then a kill. Sandboxes hold nothing durable, so a kill is safe.
- **App crash:** the driver and VMs die with the gateway (`procguard.rs`, `die_with_parent`) [S]. **The gateway does not watch our app** [I: no such code found in its `main.rs` or flags]. The app must record the gateway's process id and, at the next start, end that process only after checking its path.
- **After a crash the gateway restarts retained sandboxes at its next start** (README:251-256) [S]. That would boot a 2 GiB VM nobody asked for. Remove `sandboxes/` and the gateway's database before starting it, and import the provider again. Nothing in them is worth keeping.
- **Gateway crash:** the provider call and log watch fail and turns end. Show it, restart once on the next question.
- **Sleep:** nothing in the driver handles it [N]. Safest is to stop the sandboxes on `suspend`, where `lockForSystem` already runs.
- **App update:** the update stops the server first. The gateway must stop there too. Then compare the pinned version with the installed one, download, and remove the old version's folder and images.
- **Uninstall:** dragging the app to the Bin removes no data today. The assistant adds several GB, so Settings needs "Remove the assistant's files". v0.1.12 also writes to `~/.local/share/openshell/vm-runtime` unless `XDG_DATA_HOME` is set (`runtime_cache_dir`) [S]. Set it, `XDG_STATE_HOME` and `XDG_CONFIG_HOME` to our folder, so we also never read a developer's own `~/.config/openshell`.
- **Memory:** 2 GiB is a default, not fixed: `mem_mib` and `vcpus` are settings of the driver, the same for every sandbox (`driver.rs:114-116`) [S]. One person needs one sandbox: set `ASSISTANT_MAX_SANDBOXES=1`. On an 8 GB Mac that caps the guest at 25% of memory. The host should commit pages only as the guest touches them, and may not get them back until the VM stops [I]. The 10-minute idle stop returns it. 1.5 GiB might be enough [N].

## 2. What must change in our repo
- `apps/server/src/standalone.ts`: listen the meter on `127.0.0.1` port 0 and close it, call `stopAll` in `shutdown`.
- `packages/core/src/config/assistant.ts`: allow port 0, or take the port from the caller, since `meterUrl` and the profile need the real one.
- New `apps/desktop/src/standalone/openshell.ts`: download, SHA-256 check, unpack, certificates, `gateway.toml`, start, stop, stale process, cleanup. A path-length check like `transport/socket.ts:14`.
- `apps/desktop/src/secrets.ts`, `standalone/first-run.ts` (`standaloneEnv`), `standalone/supervisor.ts`, `server-process.ts`, `ipc.ts`, `preload-shell.cts`, `shell/shell.ts`, `main.ts`: key entry, the switch, progress, quit, `suspend`, update.
- Provider profile: the host and port of `deploy/assistant/profile.yaml` filled in at launch, imported through the SDK.
- `apps/desktop/electron-builder.yml`, `scripts/stage.mjs`: e2fsprogs as an extra resource. Leave out `@anthropic-ai/claude-agent-sdk-darwin-arm64` (383 MB in our `node_modules`), which the server never starts when `claude` runs in the sandbox. The installed 0.1.3 predates it.
- `.github/workflows/desktop-release.yml`: build e2fsprogs, attach its source and script. A job for the sandbox image.
- `scripts/check-packaged.mjs`, `e2e/standalone.spec.ts`: keep "no TCP by default", add "with the assistant on, exactly these two ports on 127.0.0.1".
- `deploy/DESKTOP.md`, new `deploy/ASSISTANT.md`, a licences page, `.claude/rules/server.md` rows for the port rule and the key.

## 3. Now wrong in the skeleton or spec
- "The desktop app downloads OpenShell's release files": true only up to v0.1.12 for the VM driver.
- "OpenShell's release files" as a source to keep following: the driver now lives in another repository with no release.
- "How e2fsprogs reaches a user … or fetched": there is no "avoid" route.
- "The VM driver's socket path must be under 104 bytes": right, but the part we control is `state_dir`, at most 80 bytes. The per-sandbox sockets are in `/tmp`.
- "Each sandbox has 2 vCPUs and about 2 GiB": defaults, both settable.
- "Pulled from the registry … or shipped as a rootfs tar": the tar still needs a bootstrap image, so it is no substitute.
- "Signing and notarization of the bundled binaries": needed only for what we bundle. Downloaded files run under upstream's ad hoc signature [I, run 2 below].
- v0.1.12 is newer than our pin and was never run by us. The spec's "end users never install mise" stands.

## 4. What only a run can settle
1. **v0.1.12 works for us.** On this Mac: gateway and driver v0.1.12, TLS and client certificate, our image, then `pnpm --filter @aios/server test:sandbox`.
2. **Quarantine and hardened runtime.** A signed, notarized test build downloads the driver with Node, starts it and boots one VM. Check `xattr -l` on the files. On a clean macOS virtual machine only if it supports nested virtualization, otherwise on a second Mac.
3. **Registry route with no runtime.** Stop OrbStack and Podman, set `bootstrap_image` and the sandbox image to one public digest, start twice, the second time with the network off. Record `du -sh images` and the peak.
4. **e2fsprogs from source.** Configure 1.47.4 for arm64 with `--disable-nls`, check `otool -L` names only `/usr/lib`, then run 1 with only that folder on `PATH`.
5. **Memory.** One turn, then `footprint` of the VM process, at 2048 and 1536 MiB, and once on an 8 GB Mac.
6. **Crash.** `kill -9` the app during a turn, list processes, start again, list again.
7. **Sleep.** Close the lid for ten minutes in a turn, then ask again.
8. **A current driver.** Build `openshelld` from desktop at its v0.1.14 pin with `driver-vm`, sign it with a Developer ID, the hardened runtime and the hypervisor entitlement only, and boot one VM.
9. **The relay,** only if the owner wants one port: a Node script in the guest through `execInteractive`, one streamed answer.

No CI job can cover 1 to 7 on GitHub's own macOS runners (packages#35, as reported).

## 5. The owner's decisions
1. **Which OpenShell the Mac runs.** (a) Pin v0.1.12 and download it from OpenShell's release. (b) Build `openshelld` in our CI, sign it, publish it with our release. (c) Wait for packages#36. **Recommend (a) to build and prove plan 6, with (b) or (c) required before a wide release.** (a) needs the least and keeps the decided download design. It is a version that will get no fixes, and the Mac and Kubernetes would run different versions. (b) adds the kernel and Rust supply chain and GPL source duties.
2. **How e2fsprogs ships.** (a) In the app. (b) Downloaded from our release. **Recommend (a)**, with source, build script and licences on the same release.
3. **The no-port rule.** (a) The assistant is a switch, off at first, and turning it on opens two guarded ports on `127.0.0.1`, named on the screen. (b) One port, with the relay. (c) No standalone assistant. **Recommend (a).** It matches the connector switch.
4. **The spending limit alone on a Mac.** (a) None until set. (b) The person sets one when entering the key, with a suggested amount and "no limit" as a choice. **Recommend (b)**: the meter enforces it already and a loop costs their own money.
5. **Usage and Skills in standalone.** **Recommend showing both when the assistant is on.** They work for the owner role now. Usage needs wording for one person ("Your spending"), not a table of people.
6. **Where the image is published.** The Mac pulls without signing in, so it must be public. It holds Claude Code, which is Anthropic's proprietary program. (a) Publish it on GitHub Container Registry. (b) Publish a base and install Claude Code on the Mac. **Recommend (a) after asking Anthropic** whether a public image is "preinstalling" under their terms.
7. **An organization's locked-down Mac.** Upstream's files are unsigned by any known developer. Accept it for the first release and write it in the guide, or choose 1(b).

## 6. Not checked
- Nothing was run. No attestation was verified. No binary's signature was read, only the workflow that makes it.
- Whether v0.1.14's gateway drives v0.1.12's driver. The compute protocol changed between them (`proto/compute_driver.proto`), so do not mix them.
- Whether SDK 0.1.11 speaks to a v0.1.12 gateway in full.
- Known security fixes in v0.1.13 and v0.1.14 that v0.1.12 lacks.
- The gateway's own database and how it encrypts the meter key at rest.
- Exact sizes of a built e2fsprogs and of the kernel image. The current size of a packaged app with the assistant's dependencies.
- macOS `driver-macos-appsandbox`, a separate alpha without a VM: its notes ask for an administrator and Full Disk Access, so I did not follow it.
- Legal advice on GPL-2.0 or on Anthropic's terms.

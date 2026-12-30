# The Mac driver, run

**Not the design any more:** the owner chose the macOS sandbox on 2026-12-30 (`mac-sandbox.md`). Kept for the day a shell for skills needs a virtual machine on the Mac.

Run on 2026-12-29 and 2026-12-30 on one Mac (M3 Pro, 18 GB, macOS with Darwin 27.3.0), for plan 6b. This is run C of `deployment.md`, "Runs that need the owner's word", which the owner approved on 2026-12-29. The scripts are in `scripts/mac/`. Everything here was run unless it says otherwise.

## What was used

- OpenShell v0.1.12's `openshell-gateway` and `openshell-driver-vm` for `aarch64-apple-darwin`. Both match the hashes in `deployment-reports/deployment-standalone-mac.md`, 1.1. `gh attestation verify` passed for both: built by `release-publish.yml` of `ai-openshell/openshell`.
- `@ai-openshell/sdk` 0.1.14, our pin, against that 0.1.12 gateway. TLS on, client certificate required for calls.
- Homebrew's e2fsprogs 1.47.4.
- Both programs need macOS 14 (`minos 14.0`). Our app's `LSMinimumSystemVersion` is 13.0.

## Results

| Question | Answer |
|---|---|
| Does v0.1.12 work with our image and tests? | Yes. `test:sandbox`: 21 of 21 |
| Can Claude Code come from the Mac and not from the image? | Yes. An image with no Claude Code, and the folder `@anthropic-ai` mounted read-only from the Mac: 21 of 21 |
| Can the sandbox write to that folder, or see the rest of the Mac? | No. A write fails with "Read-only file system", and `/Users` does not exist in it |
| Where may the folder be mounted? | Under `/usr`. At `/opt/anthropic` the sandbox's user was refused with "Permission denied" |
| Does a path with a space work? | Yes, for the programs, `state_dir` and the mounted folder |
| Is `mke2fs`, `debugfs` and `e2fsck` alone on `PATH`, with `/usr/bin:/bin`, enough? | Yes |
| Which ports are open? | One: the gateway's, on `127.0.0.1` |
| A client with no certificate? | It gets `health` and the version. A list of sandboxes is refused |
| `kill -9` of the gateway with a sandbox running? | The driver, the VM and the supervisor were gone 3 s later |
| The next start after that? | It starts the old sandbox again, in state `error`. With `vm/sandboxes` and the gateway's database removed first, it starts none |
| SIGTERM with a sandbox running? | All gone in 0.3 s |

Times: the gateway listens after 1.8 s. The first sandbox of a new image took 9.9 and 13.8 s, later ones 1.0 to 3.8 s. Idle, the gateway and the driver hold about 50 and 67 MB (`footprint`). `footprint` of a VM's process does not show the guest's memory, so what a turn costs an 8 GB Mac is not known.

Sizes: 77 MB for the two OpenShell files. The base image is about 87 MB compressed and 351 MB as a disk, with its overlay template. Claude Code for Linux on arm64 is 400 MB unpacked.

## What mounting needs

Three settings of the VM driver, each off by default: `allow_driver_config = true`, `enable_bind_mounts = true`, and `resource_admission.enabled = false`. OpenShell's own comment calls the second an "unsafe operator override". Together they let whoever may create a sandbox mount any folder the gateway can read. Here that is whoever holds the client key, a file only the person's own account can read, and that account can read those folders anyway. The process inside the sandbox holds no such key. On a shared gateway it would be wrong, so nothing outside the app may set it.

The image needs the link `/usr/local/bin/claude`, which npm makes otherwise: our server starts `claude` by name. Without it 13 of the 21 tests fail.

## Not run

- **The registry route.** The driver found the image in the local Docker engine each time, also with no `docker` on its `PATH`. No public image of ours exists to pull. The driver falls back to the registry when no engine is there (read in `driver.rs`, `resolve_local_container_image`).
- A Mac other than this one, an 8 GB Mac, macOS 14, sleep, and files downloaded by a signed and notarized build.
- e2fsprogs built from source.
- A real model.

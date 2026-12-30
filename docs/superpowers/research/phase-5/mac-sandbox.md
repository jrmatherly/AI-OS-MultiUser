# The macOS sandbox in place of a virtual machine

Researched and run on 2026-12-30, for plan 6b. The owner asked for more research before approving a plan built on OpenShell v0.1.12. This is what it found, and why the plan changed. Three agents read, and the lead session ran what is marked "run". The profile and the scripts for the ports, the files, the environment and the 135 tests are in `scripts/mac/seatbelt/`. The other rows were run by hand and have no script.

## Why OpenShell was left

- v0.1.13, v0.1.14 and v0.1.15 (2026-12-30) have no driver for the Mac (read, release lists). OpenShell's own installer is pinned back to v0.1.12 for Macs "until the desktop installer replaces this script" (read, `ai-openshell/openshell` pull request 6913). No date is given.
- `ai-openshell/packages` pull request 36 would bring one. It is open, in conflict, and unreviewed. `ai-openshell/desktop` has tags and no release, and does not build that driver for the Mac in CI (read).
- The assistant's Claude Code has no shell, file or web tool. The note tools run in the server. So the virtual machine held one process that needs one address.

## What was run

On an M3 Pro with macOS 27.3.1. The program is the Agent SDK's `claude` 2.1.334 for the Mac, under `sandbox-exec` with a profile that starts with `(deny default)`.

| Question | Answer |
|---|---|
| Does the real Claude Code work under it, with a fake model? | Yes. `turn.test.ts`, `leak.test.ts` and `chats.test.ts`, with `localSandbox` wrapped: 135 passed, none failed. The PostgreSQL half was skipped |
| What does the profile let a program reach? | With `curl` as the program: the one port answered. Another local port, an internet address, a name, `~/.zshrc` and `/etc/hosts` were refused |
| The keychain? | `security` found no keychain and no item |
| Another program, or a child? | `/bin/ls` was refused. Claude Code runs with forking denied |
| The environment of the person's other programs? | The first profile let it be read, through `kern.procargs2`. A review found that. Denying that name and `process-info*` together closes it, and either alone does not (`procargs.c`, with a control). The 135 tests passed again with both |
| Only the meter on its port? | Not by the profile alone. "localhost" is `::1` too, and another program there was reached. The meter has to hold both. Found later, in Task 2: it is every address of this Mac, the one on the local network included |
| What did it need beyond its own folder? | The system's libraries, `/private/etc/ssl` and `/private/var/db/timezone`. No service of the system's (no `mach-lookup`). Without the time zone files it crashes. Without `CLAUDE_CODE_TMPDIR` it wants `/tmp/claude-501` |
| Who made it? | `codesign` accepts it for Anthropic's team `Q6L2SF6YDW`, and `spctl` says "Notarized Developer ID". It needs macOS 13 |
| Is it what Anthropic published? | The hashes of the Mac and the Linux program equal those in `downloads.claude.ai/claude-code-releases/2.1.334/manifest.json`. The manifest's signature was not checked |
| Can its files stay off the disk? | Yes. A disk in memory took 1.1 s, with no administrator. The same 135 tests passed on it. Its device comes readable by every account's group, and takes mode 0600. A process with a file open keeps it from closing, unless forced |
| Does it end when the server is killed? | No (Task 2). Alive after 90 s in 8 of 8 runs, ended by itself after 152 s and 189 s in two more. A program that took the meter's port got the prompt and the meter's key within 0.5 s, in 3 of 3 |
| Can Electron's server process start it? | Yes, from a copy of our Electron, as shipped and with the hardened runtime signed ad hoc. That signature needed `disable-library-validation`, which the app does not have. Not tried from AIOS itself |
| Can another program of the same person read its environment? | Yes, with `ps`. It holds the meter's key, never the person's |

For OpenShell the same worry had an answer too. In 8 of 23 looks a note's text was in the sandbox's disk file on the Mac. With `CLAUDE_CONFIG_DIR=/tmp/claude`, which is in memory there, it was in none of 22, and 21 of 21 tests passed.

## What the virtual machine does better

- It holds a malicious `claude` better: a kernel of its own is in between. Against a planted instruction the two are equal, since the model has only the note tools (inferred). Two things weaken its lead here. It would have been v0.1.12, with no fixes and three safeguards off. And the Agent SDK's own code, from the same maker, runs in our server unconfined either way.
- A memory limit, and a Linux system for a shell. The shell was to have a second sandbox in any case.

Other ways looked at: Apple's `container` needs macOS 26 and an administrator. krunkit and Lima leave the image and the disk work and add a driver to maintain. No sandbox at all leaves nothing between a fault in `claude` and the person's files.

`sandbox-exec` is marked deprecated in its manual, and Apple does not support profiles of others' making (read). Chromium and Claude Code's own sandbox use the same mechanism (read).

## Anthropic's terms, read on 2026-12-30

- A product may run Claude Code with each person's own key. Its maker agrees to the Commercial Terms, the program is run as published, no sign-in method is removed or restricted, and the maker does not pay for, resell or intermediate the use: each person signs in with their own key and is billed directly (`code.claude.com/docs/en/legal-and-compliance`).
- Gateways that hold the key, through `ANTHROPIC_BASE_URL`, are a documented setup for an organization (`code.claude.com/docs/en/llm-gateway`). Whether a product whose sandbox reaches only such a gateway restricts sign-in, and whether a meter on the person's own Mac intermediates their use, is said nowhere. Both need Anthropic's answer.
- A feature may not be named "Claude Code". Plain text may say that it runs it.
- npm is a supported way to get it, and not deprecated.

## The API, read on 2026-12-30

- `claude-haiku-5-5`, `claude-sonnet-5-6` and `claude-opus-5-6` are active. `SHIPPED_PRICES` equals the price page.
- Kept for 30 days, flagged text for up to 2 years. Not used for training without leave. Opus 5.6 needs the 30 days.
- 401 is a bad key, 403 a key without permission, 402 billing. A limit the person set at Anthropic is a 400 whose message says so. A tier's cap is a 429 with `enforced_spend_limit_reached`. An empty account's message is documented and its status is not.
- A question about notes costs an estimated $0.06 to $0.08 with Sonnet 5.6: four requests, about 10,000 tokens of instructions and tools, 8,000 of notes and 1,200 of answer. Not measured.

## Found on the way

The Agent SDK's platform package holds Claude Code itself, 400 MB. `pnpm deploy` copied it into the server image and the app. Neither has been released since the SDK came in on 2026-12-04. Fixed in plan 6b's Task 1. The SDK's own JavaScript, which both do carry, has the same licence text (read).

## Not run

A Developer ID signed and notarized app starting the sandbox. macOS 13 to 25 (GitHub's runner has 26.7.3, and runs `mac.test.ts`). A real model. Sleep.

# Phase 5, plan 6b: The assistant on the Mac (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** Written 2026-12-30. The owner chose the macOS sandbox over OpenShell that day, after the research he asked for, and asked for its confirmed findings to be written here as our decisions. Tasks 1 to 6 are on `main` (pull requests 82, 83 and 84), with Task 7's Steps 1 to 4. The owner cleared the merge on 2026-12-30, ahead of his sitting (Step 5). Task 8, a gateway of the person's own, is proposed and waits for his word. The sitting follows it, and then the close (Step 6).

**Goal:** A person alone on an Apple Silicon Mac turns the assistant on in the app's settings with their own Anthropic key, and it answers, with nothing else for them to install.

**Architecture:** The app downloads Claude Code for the Mac from Anthropic and checks it. For each answer the embedded server starts it under macOS's own sandbox, with a profile that lets it read and write its own folder, read macOS's own libraries, and reach one local port. That port is the server's meter, which holds the person's key and calls Anthropic. What Claude Code keeps of a conversation is on a disk that exists in memory alone.

**Tech Stack:** As before. `/usr/bin/sandbox-exec`, `hdiutil`, `diskutil` and `codesign`, which macOS has. No new npm dependency and no migration.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`. Read "Goals", "Anti-goals", "Owner decisions" (settled), "### Desktop app" and "### Assistant" before any task.

**Research:** `docs/superpowers/research/phase-5/mac-sandbox.md`: what was run, what was read and why OpenShell was left. `mac-driver.md` beside it is the OpenShell run, kept for the day a shell needs a virtual machine.

**Rules for the server code:** `.claude/rules/server.md`. Read it before Task 2.

**Replaces:** `completed/phase-5-6-deployment.skeleton.md`.

## Our decisions

1. **The macOS sandbox, not OpenShell's virtual machine** (the owner, 2026-12-30). The assistant has no shell, file or web tool, so the sandbox has one process to hold, and it needs one port. No release of OpenShell since v0.1.12 has a driver for the Mac. This takes away the virtual machine, a public base image, the disk tools, one of the two ports, and three safeguards that had to be off.
2. **What it costs, plainly.** The sandbox shares the Mac's kernel, so it holds a malicious Claude Code less well than a virtual machine would. Apple calls the `sandbox-exec` command deprecated. Chromium and Claude Code's own sandbox rest on the same part of macOS. The app checks at every launch that the sandbox still refuses a file and a port, and does not start the assistant when it does not.
3. **A shell for skills, when it comes, gets a virtual machine of its own.** That was decided on 2026-12-05 for its own reasons, and stands.
4. **Claude Code comes from Anthropic's own package, never in ours.** The app checks the file's hash, which equals the one in Anthropic's release list, and that Anthropic signed it. Neither the app nor the server image carries it (Task 1). Both would have from the next release on. The Agent SDK's own JavaScript has the same licence text and does ship in both: npm installs it as our dependency, and it is part of what the owner asks in decision 6.
5. **Note text is kept off the disk.** Claude Code must keep a conversation somewhere to go on with it. That is a disk in memory, which goes when the app quits, when the Mac restarts, or at the next launch after a crash. Locking the personal space ends a conversation that read personal notes, as it does today.
6. **Hidden until Anthropic answers how its terms meet our design.** Its terms let a product run Claude Code with each person's own key, if the maker has agreed to its Commercial Terms, the program is run as published, none of its sign-in methods is restricted, and the maker does not pay for, resell or intermediate the person's use. Our sandbox reaches the meter alone, so a claude.ai sign-in cannot work in it. And the meter, on the person's own Mac, holds their key and forwards their requests to Anthropic, which bills them directly. The docs describe such gateways as supported for an organization, and do not say what a product may do. So the settings page shows the assistant only with a line in `settings.json`, `"assistantPreview": true`. **The owner's to do:** agree to the Commercial Terms if that is not done, and ask Anthropic three things: whether our sandbox restricts Claude Code's sign-in, whether such a local meter intermediates the person's use, and whether our public image and app may carry the Agent SDK's JavaScript. The first two keep the assistant hidden.
7. **Another program running as the person** can already do much on a Mac. With the assistant on it could also read the meter's key from the process list, and spend the person's money, up to their limit, while an answer is being written. It could read a conversation's file while the app runs. Other accounts on the Mac must be able to do neither. The disk's device is closed to them, and so is the folder above the disk, since a mode on the disk itself may not hold (Task 3). macOS does neither by itself.
8. **The assistant may read personal notes here,** after the same question as on a server. The notice names Anthropic and the person's own account, and says how long Anthropic keeps text: 30 days, and up to 2 years for what it flags. Alone on a Mac the person is the deployment, and without this two of the three skills are not offered.
9. **Three models:** Claude Sonnet 5.6, chosen at first, Haiku 5.5 and Opus 5.6. All are current, with prices equal to ours (checked 2026-12-30). None retires before October 2027.
10. **A suggested limit of $20 a month,** which the person changes or replaces with "No limit". An estimate: a question costs $0.06 to $0.08 with Sonnet, so $20 is about 280 questions. Opus costs twice as much. Task 7 measures one.
11. **The model key is not in the backups AIOS makes.** After a restore the assistant is off, and the person enters the key again.
12. **A change takes effect at the next launch,** with a button, "Restart AIOS". Restarting the server under open windows would lock the personal space and could lose unsaved text.
13. **Every macOS the app runs on.** Claude Code needs macOS 13, as the app does.

Rows 2, 10 and 11 of "Decisions for the owner" in `../research/phase-5/deployment.md` go with OpenShell. Rows 12 and 13 stand.

## What this plan leaves out, on purpose

- **Schedules in standalone, the tray and the login item.** They follow this plan (2026-12-26).
- **Windows and Intel Macs.** Decided.
- **A cloud as the model source in standalone.** Nobody has asked. A gateway was left out too, until the owner asked for one on 2026-12-30: Task 8 proposes it.
- **A record of refused network requests.** macOS gives the server none, so the audit log gets no such row in standalone.
- **A network that needs a proxy, or a certificate authority of its own.** The download follows the Mac's settings. The meter does not, so the key check goes the meter's way and says at once that Anthropic cannot be reached.
- **A memory limit for Claude Code.** macOS has none to give a process from outside. The turn's time limit holds.
- **The base image's own updates.** Debian 12 is past regular support and the pinned Node is one release old, in `deploy/Containerfile` and `deploy/assistant/Dockerfile`. Worth doing, on its own.

## Global Constraints

- Claude Code: `https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.334.tgz`, integrity `sha512-azMyWQtTR4f3I5rdlTHXu++Uj/4R0uW6hyZO/S1gD/b2EmTJAOb42wg9kD0ForO8kJJ7quGueTYv9s+sIDGUNw==`. The program in it: 401,383,040 bytes, sha256 `99400f510692e6ff7ce1a5b816c2e88ad5ac8f67e4aac6dfca57d3ac6f6a127d`, identifier `com.anthropic.claude-code`, team `Q6L2SF6YDW`. Its version equals `claudeCodeVersion` of the installed Agent SDK.
- With the assistant off, standalone opens no TCP port and starts no process of the assistant's. The test `the switch is off on first run and no TCP socket is listed` stays as it is.
- With it on, exactly one more port, on `127.0.0.1` and `::1`.
- Claude Code is never started outside the sandbox, on any failure.
- Notes open whatever the assistant does. A server that does not start with the assistant's settings is started once more without them, before any page says that it is blocked. Every step of the assistant's at a launch and at a quit has a time limit, and its failure is caught: none may keep the notes from opening or the app from quitting.
- With `assistantPreview` missing or no key, a start counts the assistant as off.
- The model key is in `secrets.bin`, sealed by the operating system, and in the server's memory. It reaches the server in the start message, never in a process's environment. Never in `settings.json`, a log, an argument, a backup AIOS makes, or the sandbox.
- A log line holds a fixed word and a code, never a path or a key. Each step that can fail logs its own, since the page says "The log says where it stopped".
- The feature is named "Assistant". "Claude Code" is said in plain text where the app says what it downloads, never as a name of ours (Anthropic's branding rules).
- A new behaviour gets a test that fails when the behaviour is removed. Remove it once to see that.

## Data

```ts
// packages/core/src/config/assistant.ts. The gateway's fields move into the first case, so half of each cannot be set.
type AssistantConfig = {
  /* every field that is not about the gateway, as today */
  sandbox:
    | { kind: "openshell"; gatewayUrl: string; tls?: { ca: string; cert: string; key: string }; image: string }
    | { kind: "mac"; program: string; dir: string };
};

// packages/core/src/budget/prices.ts has a price for each.
type AssistantModel = "claude-haiku-5-5" | "claude-sonnet-5-6" | "claude-opus-5-6";

// apps/desktop/src/settings.ts. No secret here. `parse` drops a field it does not know, so both are added to it.
type Settings = {
  /* as today */
  /** Shows the assistant's part of the settings page. No page writes it. */
  assistantPreview?: true;
  assistant?: {
    enabled: boolean;
    model: AssistantModel;
    /** In dollars, null for none. The server's route takes millionths of a dollar. Set there at the next start, then removed. After that the limit is in Usage alone. */
    newLimit?: number | null;
  };
};

// apps/desktop/src/secrets.ts. Optional, so today's files still open.
type Secrets = { /* as today */ modelKey?: string };

// apps/desktop/src/ipc.ts. What the settings page draws. One value, so no two of these can be true at once.
type AssistantFailure = "download" | "space" | "check" | "not-stored" | "not-removed"; // why the last change did not work
type AssistantState =
  | { kind: "hidden" } // no preview line, connect mode, not an Apple Silicon Mac, or a start is under way
  | { kind: "off"; model: AssistantModel; hasKey: boolean; hasProgram: boolean; needsLimit: boolean; failed?: AssistantFailure }
  | { kind: "downloading"; done: number; total: number }
  | { kind: "restart"; to: "on" | "off" }
  | { kind: "on"; model: AssistantModel; port: number; failed?: AssistantFailure }
  | { kind: "failed"; model: AssistantModel; failed?: AssistantFailure }; // on, and it did not start
```

| In this state | A person can | Which leads to |
|---|---|---|
| `off` | turn it on, with a key, a model and a limit | `downloading`, or `restart` to `on` when the program is there. A refused key stays `off` |
| `off` | forget the key, remove the program | `off` |
| `downloading` | stop it | `off` |
| `restart` | press "Restart AIOS", or go on working | the next launch |
| `on`, `failed` | turn it off, change the model or the key | `restart` |
| `failed` | press "Restart AIOS" | the next launch |

On disk, under the app's data folder (`userData`, beside `settings.json`, not the `data` folder a restore moves):

| Path | Holds | Lives |
|---|---|---|
| `assistant/2.1.334/claude` | Claude Code | until the pin changes or the person removes it |
| `assistant/memory/` | where the disk in memory is mounted: one folder for each conversation's sandbox | the disk, from launch to quit |

## Files

| File | Responsibility |
|---|---|
| `packages/core/src/config/assistant.ts` | The two kinds of sandbox |
| `apps/server/src/assistant/mac.ts` (new) | The profile, and a `SandboxRuntime` that starts Claude Code under it |
| `apps/server/src/standalone.ts`, `main.ts` | Picks the runtime, opens the meter, stops the runs |
| `apps/desktop/src/assistant/program.ts` (new) | The pin, download, check, remove |
| `apps/desktop/src/assistant/memory-disk.ts` (new) | Makes and ends the disk in memory |
| `apps/desktop/src/assistant/step.ts` (new) | What both share: a command with a time limit, and errors that a log may hold |
| `apps/desktop/src/assistant/model.ts` (new) | Checks a key, and makes the server's settings |
| `apps/desktop/src/assistant/assistant.ts` (new) | What the settings page shows, and the order of a launch and of a quit |
| `apps/desktop/src/main.ts`, `ipc.ts`, `preload-shell.cts`, `secrets.ts`, `settings.ts`, `standalone/first-run.ts` | Wiring |
| `apps/desktop/src/shell/shell.ts` | The settings page's new part |
| `apps/server/src/assistant/meter.ts`, `turn.ts`, `background.ts` | `KEY` and `ACCOUNT`, two more ways a turn ends |
| `apps/web/src/copy.ts`, `pages/Usage.tsx`, `pages/Skills.tsx`, `pages/SkillVersion.tsx`, `assistant/` | Words for one person |

## Review Focus

What a person is most likely to meet that the main path does not exercise. Each has a test in the task named.

1. **The download stops halfway, or the disk is full.** The page says so, a second try works, and no half file is ever run (Task 3).
2. **The app is killed while the assistant is answering.** Claude Code ends, and the next launch has no old disk in memory (Tasks 2, 3 and 7).
3. **The key is wrong, or the account has no credit.** A wrong key is refused as it is entered. One that stops working later, and an empty account, each give an answer that says so (Tasks 4 and 6).
4. **Another program holds the meter's port.** Notes open, nothing is sent to that program, and the settings page says that the assistant is not running (Tasks 2 and 4).
5. **A half-written vault note when "Restart AIOS" is pressed.** The person is asked, and may stay (Task 4).
6. **A backup is restored.** The notes open, and the assistant is off (Task 4).
7. **A new macOS no longer enforces the profile.** The assistant does not start (Task 2).

## Our sentences

Written under the same word of the owner's as the decisions. He sees them on the pages in Task 5 and may change any.

On the settings page, under the heading "Assistant":

| Where | Words |
|---|---|
| Off | "Ask questions about your notes. You need your own Anthropic API key, and Anthropic charges you for what you use." |
| Off, before the download | "Turning it on downloads Claude Code from Anthropic, about 180 MB, and uses about 400 MB on this Mac." |
| The key's field | "Anthropic API key" |
| Under it | "Kept in this Mac's secure storage. It is not in the backups AIOS makes." |
| The model's field | "Model" |
| The limit's field | "Spending limit, in dollars a month" and the box "No limit" |
| Under it | "AIOS stops at this limit. You can also set one in your Anthropic account." |
| The switch | "Use the assistant on this Mac" |
| Downloading | "Downloading: 120 of 180 MB." |
| A restart is due | "Save your notes, then restart AIOS to finish." and the button "Restart AIOS" |
| On | "The assistant is on. It uses port 51234 on this Mac. Only programs on this Mac can reach it, and it refuses requests without AIOS's key." |
| A refused key | "Anthropic did not accept this key." |
| No answer from Anthropic | "The key could not be checked. Look at your connection and try again." |
| Download failed | "The download did not finish. Try again." |
| The program is not the one Anthropic signed | "The download is not what Anthropic published, so AIOS did not keep it. Try again later." |
| The key could not be kept | "This Mac's secure storage did not take the key, so nothing was changed." |
| No space | "There is not enough space on this Mac. The assistant needs about 1 GB free while it is set up." |
| It failed | "The assistant is not running. Your notes are not affected. The log says where it stopped." |
| Remove | the button "Remove Claude Code" and "Frees about 400 MB. Your notes and your key stay." |
| Forget the key | the button "Forget the key" |

Added while Task 5 was built, for the owner to see and change:

| Where | Words |
|---|---|
| The page's first line, once the assistant is on, did not start, or waits for a restart | "Your notes are kept on this computer. When you ask the assistant, what it reads goes to Anthropic." Before that it stays "Your notes stay on this computer. Nothing is sent to a server.", which would then be untrue |
| Under the key's field, with a key kept | "A key is kept. Leave this empty to use it, or type another one." |
| No key typed, and none kept | "Type your Anthropic API key." |
| A limit that is empty or not an amount | "Type an amount from 0 to 1 million, or choose No limit." |
| While the key is checked | "Checking the key with Anthropic." |
| Claude Code could not be removed | "Claude Code was not removed. The log says why." |
| Downloading, and on | the buttons "Stop the download" and "Save" |

In the product, in standalone only:

| Where | Words |
|---|---|
| At the limit | "You have reached your spending limit for this month. You can ask again from 1 January, UTC, or change your limit in Usage." |
| Usage, the introduction | "What the assistant has cost you this month, at the prices below. When you reach your limit it stops answering until the next month or a higher limit. A month starts on the 1st, by UTC. Anthropic's own bill is the one that counts." |
| Usage, the limit's field | "Your limit, in dollars a month" |
| The key stopped working | "Anthropic refused your key. Check it in AIOS's settings." |
| No credit, or Anthropic's own limit | "Your Anthropic account has no credit left, or has reached a limit of its own. Look at your account with Anthropic." |

The notice in standalone, where a server's says "Your organization says:" before the operator's line: "It goes to Anthropic, through your own Anthropic account. Anthropic keeps text for 30 days, and for up to 2 years if it flags it."

---

### Task 1: Our packages carry no Claude Code

Built with this plan, in its pull request. Without it the next release of the server image or the app would publish Anthropic's program: the Agent SDK pulls it in as an optional package, and `pnpm deploy` copies it. Nothing released so far has it.

**Files:** `deploy/Containerfile`, `apps/desktop/scripts/stage.mjs`, `.claude/rules/server.md`

- [x] **Step 1:** Measure. The server image was 1.16 GB with a 400 MB `claude`. The staged app was 560 MB with a 401 MB one.
- [x] **Step 2:** Remove the platform packages in both builds, and fail either build when a file over 50 MB is left. Taking the removal out fails each build (run). By size and not by name: the SDK's own list already names a compressed `claude.zst`. The largest file in either package is 9.5 MB.
- [x] **Step 3:** The image is 555 MB and the staged app 177 MB. `check:packaged` passes, and the Agent SDK loads in the image.

### Task 2: Claude Code under the macOS sandbox

**Files:**
- Create: `apps/server/src/assistant/mac.ts`
- Modify: `packages/core/src/config/assistant.ts`, `apps/server/src/main.ts`, `apps/server/src/standalone.ts`, `apps/server/src/assistant/meter.ts`, `apps/server/src/assistant/openshell.ts` and whatever else reads the gateway's fields, `deploy/README.md` (the settings table), `.github/workflows/desktop.yml`
- Test: `apps/server/src/assistant/mac.test.ts` (new), `meter.test.ts`, `packages/core/src/config/assistant.test.ts`, `apps/server/src/standalone.test.ts`

**Interfaces:**
- Produces: `AssistantConfig.sandbox`, as under "Data". `ASSISTANT_MAC_PROGRAM` and `ASSISTANT_MAC_DIR`, both absolute paths, give the kind `mac`. They may not stand beside `ASSISTANT_OPENSHELL_URL`. `main.ts`'s `run` refuses the kind `mac`: it is standalone's alone.
- Produces: `macRuntime({ program, dir, meterKey, log }): SandboxRuntime & { check(): Promise<void> }`. `check` rejects when the profile does not hold. `startStandalone` makes the runtime, awaits `check`, and hands it to `buildDeps` as its fourth parameter, `assistant`.
- Produces: `Meter.listen` may be called for more than one address. It keeps every listener, `close` ends them all, and an error after listening is logged.
- Produces: errors with names of their own, `AssistantCheckError` and `AssistantPortError`: the name is all that crosses from the server's process to the app's log (`server-process.ts`).
- Produces: `startStandalone` rejects when `check` does, or when the meter's port cannot be opened. So no turn ever goes to a program that holds that port.

- [x] **Step 1:** Start from `../research/phase-5/scripts/mac/seatbelt/claude.sb` as a constant in `mac.ts`, with every line of it (its two denials about processes work only together, run), given to `sandbox-exec` with `-p` and its three values with `-D`. The port is the meter's. Resolve every path first: macOS matches the real one, `/private/var` and not `/var`.
- [x] **Step 2:** Tests that fail, on macOS only, with `/usr/bin/curl` or `/bin/cat` as the program so that a refusal is seen and not assumed. It reads and writes its own folder. It reaches the meter's port. It is refused another local port, UDP to the meter's port, an address on the internet, a file in the home folder, a write beside its folder, a listener, another program (not a setuid one such as `/bin/ps`, which fails for a reason of its own) and a child process. `procargs.c` beside the profile, built by the test, cannot read the environment of a program the test started. Give each refusal a control with the same command outside the sandbox that succeeds.
- [x] **Step 3:** `start` first compares the device of `dir` with its parent's and throws `SandboxError` when they are the same: the disk in memory was ejected, and the folder under it is on the real disk. Then it makes a folder of mode 0700 under `dir` with `home` and `work`. `spawn` starts the program with an environment made from nothing: the turn's own values, `HOME`, `TMPDIR` and `CLAUDE_CODE_TMPDIR` in that folder, `PATH=/usr/bin:/bin`, and the meter's key as `ANTHROPIC_API_KEY`. Without `CLAUDE_CODE_TMPDIR` it wants `/tmp/claude-<uid>` and fails (run). `place` writes the skills there. `log` yields nothing. `ready` compares the devices again, since a sandbox is kept between questions. A spawn that fails and an exit by a signal are logged by code, and stderr is read and dropped. `stop` kills with SIGKILL, waits for the exit and removes the folder. The turn passes `cwd: "/sandbox"` and a skills path as the process sees it: see that both hold for this kind.
- [x] **Step 4:** Real turns on macOS, in `mac.test.ts`: read a note, ask before a shared write, go on with a conversation, use a skill, and stop. `testing/assistant.ts`'s `localSandbox` and `scripts/mac/seatbelt/local-sandbox.patch` show how the prototype ran the 135 tests of three files, with the real Claude Code and a fake model. Kill the server's process during a turn and write down whether Claude Code ends by itself. Task 3 ends one that does not.
- [x] **Step 5:** `check` runs `/bin/cat` under the profile on a file inside its folder, which must work, and on one outside, which must not. `/usr/bin/curl -m 2` must reach a listener on the port the profile names and not one on another port. The program of macOS that reads another's environment, `/bin/ps`, is setuid and fails under the sandbox for a reason of its own, so Step 2's test alone covers that.
- [x] **Step 6:** `standalone.ts`: `check`, then `meter.listen`, before the socket listens. The meter holds `127.0.0.1` and `::1` on that port, or the start is rejected: the profile's "localhost" takes in both, so another program on the second would be reached (run). Only `EADDRNOTAVAIL` and `EAFNOSUPPORT` on `::1` are passed over, never `EADDRINUSE`. When one address fails, the other is closed. `close()` waits for `assistant.stopAll()` for at most 3 s, then closes the meter, then the database. The supervisor kills the process at 5 s. Tests: a turn is answered over the socket. A taken port rejects the start, closes the database, and a second start without the settings opens the same notes. `close()` during a turn ends within 4 s with a fake sandbox whose `stop()` never settles.
- [x] **Step 7:** `desktop.yml`'s macOS job runs `mac.test.ts`. `ci.yml` runs on Linux and skips it, so a rule in `repo-rules.test.ts` holds that `desktop.yml` names it. Commit.

**Changed while building:**

- Claude Code does not end when the server is killed. It ran on for over 90 s in 8 of 8 runs, and for 152 s and 189 s in two more that were left alone. In that time it sends the conversation and the meter's key to whatever holds the port next, which any account on the Mac may (run). So `mac.ts` starts a second small process with each `claude`, outside the sandbox, that ends it as soon as the server is gone. Task 3's way of ending one stays, for a guard that was killed too.
- "localhost" in the profile is every address of this Mac, not only `127.0.0.1` and `::1` (run). `claude` is told `127.0.0.1` alone, so the meter holds those two as planned.
- The profile let a program put a link in the place of its own folder, and the server, which nothing confines, then followed it to delete and write a `skills` folder elsewhere (each half run). The program may now change neither its folder's own entry nor the skills. `claude.sb` in the research has no such line.
- A program that sent the meter a `CONNECT` and hung up ended the server, with the notes (run). The fault was older, and this task is what brings the meter into the app.
- `check` runs before the database is opened, so a sandbox that does not hold never touches the notes.
- stderr goes to `/dev/null` instead of being read and dropped.
- Standalone refuses `ASSISTANT_OPENSHELL_URL`.
- `mac.test.ts` needs the internet for one test, whose control reaches `1.1.1.1`.

### Task 3: The program and the disk in memory

**Files:**
- Create: `apps/desktop/src/assistant/program.ts`, `apps/desktop/src/assistant/memory-disk.ts`, `apps/desktop/src/assistant/step.ts` (what both share)
- Test: `program.test.ts`, `memory-disk.test.ts`, `packages/core/src/repo-rules.test.ts`

**Interfaces:**
- Produces: `ensureProgram(dir, onProgress, signal, fetch): Promise<string>`, the program's path. It rejects with a `ProgramError` whose `at` is `"download"`, `"space"` or `"check"`. `haveProgram(dir): boolean`, for this build's pin. `removeProgram(dir): Promise<void>`. `main.ts` passes Electron's `net.fetch`, which follows the Mac's proxy settings. Node's does not.
- Produces: `openMemoryDisk(at: string): Promise<void>` and `closeLeftover(at: string, program: string): Promise<void>`. Each command has a time limit of 10 s. `closeLeftover` is the one way to close: it first ends every process whose program is ours at `program`, since one that has a file open keeps the disk (run), and then detaches with `-force`. It also empties the folder under the mount point.

- [x] **Step 1:** Tests that fail, against a local HTTP server and a small archive: a wrong hash leaves nothing in place. A body longer than its pin is cut off. A stop halfway leaves no file of the final name, and the next call succeeds. A second call with the file there fetches nothing. A program changed on disk is found and fetched again. A changed pin removes the old folder.
- [x] **Step 2:** Build it. The archive goes to `assistant/incoming/`, is hashed as it is written, and `/usr/bin/tar` takes `package/claude` alone out of it. Check the program's own sha256, and `codesign --verify --strict` with the requirement for Anthropic's team and identifier. Then a rename, mode 0500. Both checks run again before every launch that uses it, in about 2 s together (measured: 1.0 and 1.2 s). Look at free space first with `statfs`: 1 GB.
- [x] **Step 3:** The disk: `hdiutil attach -nomount ram://1048576` (512 MB, taken only as it is used), `newfs_hfs`, mode 0600 on both of its device nodes, and `diskutil mount nobrowse -mountPoint`. The nodes come readable by the group `staff`, which every account on the Mac is in, so without that another account could read the disk raw. The disk mounts with `noowners` (run), so a mode on it may not keep another account out (not tried with one): make `assistant/` itself with mode 0700, and hold that in a test too. A test holds the nodes' mode, and one closes a disk that a process is using. It took 1.1 s and no administrator (run). macOS 27 calls that form of `hdiutil` deprecated and names `diskutil image attach`, and `diskutil eject force` for `hdiutil detach -force`. Use whichever the Mac has, and test both where they exist. `closeLeftover` detaches a disk of ours that an earlier launch left, found by its mount point.
- [x] **Step 4:** A repository test: the pin's version equals the Agent SDK's `claudeCodeVersion`, so a bump of one alone fails. Write beside the pin how to make a new one: the version's `manifest.json` at `downloads.claude.ai/claude-code-releases/`, its signature checked by hand with the key Anthropic's setup page names.
- [x] **Step 5:** Run it once against the real address and put the measured size into the sentences. Commit.

**Changed while building:**

- The download is 181,686,834 bytes, so the sentences say 180 MB and not 190. Through Electron's `net.fetch` from the pinned address it was downloaded, unpacked, checked and in place in 2.4 s, and the checks before a launch took 0.5 s (run once, on an M3 Pro and a fast line).
- The manifest's signature was checked by hand for 2.1.334, with the key whose fingerprint Anthropic's setup page gives: good, and its checksum is the pin's.
- `checkProgram(dir): Promise<string>` is one more function: the two checks and nothing else. Task 4 calls it at a launch, where `ensureProgram` would start a download. It rejects with a `ProgramError` at `"check"`.
- Every rejection's message is a fixed word and a code, such as `download ERR_INTERNET_DISCONNECTED` or `attach TIMEOUT`, so Task 4 may log it as it is.
- A disk is found by its mount point alone, never by a device kept from before. macOS gives the number of an ejected disk to the next one, and `-force` on that could take the person's own disk. Two disks can be mounted at one point, and macOS ends no disk that another covers (run), so closing takes the last one first and stops at one that fails.
- `ps` writes an accent in a path as an escape unless its locale is UTF-8, and an app opened from the Finder has none. Without that set, a Claude Code left behind would not be found for a person whose folder has one (run).
- `hdiutil` leaves both device nodes readable by `staff`. `diskutil image attach` makes them 0600 by itself (run). So `diskutil` is tried first, and `hdiutil` when it fails. A command that runs out of time ends the try: it may have done its work.
- Between `hdiutil` making a disk and our `chmod`, another account's program could open the device and go on reading it. It then found a note's text there (run, with both opened by one account). So the disk holds an encrypted APFS volume, with a new random key at each launch that nothing keeps, given to `diskutil` on its standard input. A reader that opened the device first now finds no text (run, for both tools, with a plain APFS disk as the control). This is so on every Mac and not only where `hdiutil` is used, so there is one way to test. It takes about 2 s in place of 1. Such a reader can still keep the disk from being made or ejected: then the assistant does not start, or the encrypted bytes stay in memory with nothing mounted.
- A full APFS disk still says that it has some free, 11 MB of 512 (run), so a download that filled the disk as it was unpacked was called a failed download. The line is now 100 MB.
- macOS asks the person for an administrator's password before it mounts a disk over an encrypted one that is still there (run: 9 dialogs for 9 such mounts, and none for the ordinary ones). So `openMemoryDisk` refuses with `mount TAKEN` when a disk is mounted at its place. A launch whose `closeLeftover` failed starts without the assistant.
- A server that sends nothing for 30 s is a failed download. Without that the page would say "Downloading" until the person stops it.

**For Task 4:**

- `haveProgram` is false after an update that moves the pin, and the old 400 MB stay until a download or `removeProgram`. So does what a download left when the app was killed. Call `removeProgram` at a launch where `haveProgram` is false.
- A stop is noticed at once while bytes come, and up to about 2 s later once the last one is there (inferred). Stay in `downloading` until the promise of `ensureProgram` settles, and start no second one before: both use `assistant/incoming/`, and the second would fail (run). Tell a stop by the signal and not by the error, which may be at `"check"`.
- `openMemoryDisk` may take about 80 s when every command is slow (added up, not run). Let its promise settle before `closeLeftover`, at a start that gave up and at a quit, or the disk is mounted after it.
- An app killed in the second between making the disk and mounting it leaves an empty disk that `closeLeftover` cannot find. It holds no text, and goes when the Mac restarts.

### Task 4: Key, switch, launch, quit

**Files:**
- Create: `apps/desktop/src/assistant/model.ts`
- Modify: `secrets.ts`, `settings.ts`, `ipc.ts`, `preload-shell.cts`, `main.ts`, `standalone/first-run.ts`, `standalone/supervisor.ts`
- Test: `model.test.ts`, `standalone/supervisor.test.ts`, `secrets.test.ts`, `settings.test.ts`, `ipc.test.ts`, `standalone/backup.test.ts`, `standalone/first-run.test.ts`, `e2e/standalone.spec.ts`

**Interfaces:**
- Produces: `checkKey(key, fetch): Promise<"ok" | "refused" | "unreachable">`, one `GET https://api.anthropic.com/v1/models`. Its page names no price (read 2026-12-30). Only a 2xx is `ok`. 401 and 403 are `refused`, and anything else is `unreachable`. It is made with Node's client, as the meter's requests are, so that a network the meter cannot use is found now and not at the first question.
- Produces: `assistantEnv(...)`: `ASSISTANT_MAC_PROGRAM`, `ASSISTANT_MAC_DIR`, `ASSISTANT_MODEL`, `ASSISTANT_MODEL_KEY`, `ASSISTANT_METER_KEY` (new at each launch), `ASSISTANT_METER_URL` = `http://127.0.0.1:<port>`, `ASSISTANT_METER_PORT`, `ASSISTANT_MAX_SANDBOXES=1`, `ASSISTANT_PERSONAL_NOTES=true`, `ASSISTANT_MODEL_OPERATOR`. The app picks a free port. If another program takes it first, the start fails as in Task 2.
- Produces the channels, for the shell pages alone. None ever returns the key:
  - `shell:assistant` `() => AssistantState`, and `shell:assistant-changed`, sent to the page with an `AssistantState`
  - `shell:set-assistant` `(want: { enabled: true; model: AssistantModel; key?: string; limit?: number | null } | { enabled: false }) => "ok" | "refused" | "unreachable" | "not-stored" | "no-limit-given"`. The last answers a first turn-on whose `limit` is missing: only `null` means none
  - `shell:stop-download`, `shell:forget-model-key`, `shell:remove-assistant-program`, `shell:restart`, each `() => void`. Forgetting the key and removing the program are refused unless the state is `off`.
- Produces: overrides read only when the app is not packaged, as `AIOS_TEST_VAULT` is: the download's address and the key check's. A test shows that a packaged build ignores them.

- [x] **Step 1:** Tests that fail: a hand-edited `assistant` in `settings.json` falls back to off. `assistantPreview` is still there after the app saves its settings. The product page and the vault page may call none of the channels. `refused` stores nothing. Guards that pass today and must go on passing: an old `secrets.bin` opens, and a backup made with a key set does not hold it, looked for in the whole unpacked archive.
- [x] **Step 2:** Turning it on: check the key, store it, `ensureProgram`, and only then store `enabled: true` with the model and `newLimit`. The state is `restart`. The running server is not touched. `limit` is asked for the first time only. After that it is changed in Usage, and `newLimit` is not written again. A restore, and a start that makes new notes, remove `assistant` from the settings and keep the preview line: the limit is in the database, which is then another one, so it is asked for again.
- [x] **Step 3:** At every start of the server, in `begin`, so also after "Try again" and after a restore: `closeLeftover` always, and a failure of it is logged and passed over. With the preview line, `enabled`, a key and a program that passes `checkProgram`: open the disk, start the server with `assistantEnv`, set `newLimit`, times 1,000,000, through `PUT /api/admin/usage/default-limit` over the socket, see a 204, and remove it from the settings, and then open the window. If the disk, the server or the limit fails, or the start takes over 30 s, stop the server, wait for its exit, start it without the assistant, and the state is `failed`. So it is for a program that is there and does not pass its checks. `supervisor.start` has no time limit today. A limit that could not be set must not leave the assistant on without one. With `enabled` and no program for this build's pin, start without it. The page offers the download. Tests: $20 reads back as 20,000,000. A server process killed and started by "Try again" has one disk and one Claude Code at most. A command that never ends leaves the notes open.
- [x] **Step 4:** `shell:restart` goes through `app.quit()` and so through `before-quit`, which asks about unsaved vault text. `app.relaunch()` is called at the end of `shutDown`, not before, so a person who chose to stay gets no second start later, and the wish for it is dropped where `quitAfterVault` is. "Switch mode" does not ask today and loses such text: move it to the same path, with a test.
- [x] **Step 5:** `shutDown` stops the server and then closes the disk, with a time limit and its failure caught: the quit waits on it with no catch today. The next start's `closeLeftover` is behind it. An update's install, a restore and a change of mode go through it or do the same.
- [x] **Step 6:** Tests in `e2e/standalone.spec.ts` for Review Focus 4, 5 and 6: a meter port held by a listener in the test gets no byte, and the notes open. A half-written vault note keeps the app open when the person stays. A restore with the switch on opens the notes with the assistant off.
- [x] **Step 7:** `--check-only` never starts the assistant. Commit.

**Changed while building:**

- `apps/desktop/src/assistant/assistant.ts` is one more file: it decides `AssistantState`, and holds the order of a launch and of a quit. `main.ts` hands it what it needs. `supervisor.ts` did not change. The 30 s are counted in `assistant.ts`, which then calls the supervisor's `stop`. The supervisor got a test for a start that never ends.
- One more override, `AIOS_TEST_METER_PORT`, since a test cannot otherwise hold the port that the app is about to pick. The other two are `AIOS_TEST_DOWNLOAD` and `AIOS_TEST_KEY_CHECK`.
- `shell:set-assistant` answers `ok` once the key is kept and the download has begun, and not when the download ends. The state says how it goes on. To show that at once, `ensureProgram` reports 0 bytes before it asks for the first.
- It follows the table under "Data" to the letter: in `downloading` and `restart` it refuses every change, as it does during a start and a restore. Everything it refuses rejects, and the five answers are for a person.
- The key check follows no redirect, which would take the key to another address, and gives up after 15 s. With no key given it checks the one that is kept.
- In connect mode the state is `hidden`.
- A wrong `newLimit` in `settings.json` drops the whole of `assistant`. Dropping it alone would leave the assistant on with no limit.
- `app.relaunch()` comes right after `shutDown` in a quit and not in it: an update's install also calls `shutDown`, and starts the app itself. "Switch mode" writes the new mode there too, so a person who stays keeps the old one.
- A crash in the last moment of a restore is settled at the next launch, which also removes `assistant` from the settings. Otherwise the limit would not be asked for again.
- A server that ends while it is tried with the assistant shows no "AIOS stopped" page. It is started again without the assistant.
- A disk is cleared in 15 s at most, before a start and at a quit. A quit can so take about 20 s in the worst case, with the server's 5. That is added up, not run.
- The Agent SDK's own `claude` in `node_modules` is the same file as the pinned one (same sha256). The app's tests put a copy in place, so nothing is downloaded.

- A server that ends by itself, and a restore, change `on` to `failed`, or the page would name a port where nothing listens.
- When `assistant` has to go from the settings and the file cannot be written, the app still holds it as gone, and the next save leaves it out.

**For Task 5:**

- While a start is under way a person can open the settings from the menu. Draw nothing of the assistant then, or add a state. (Task 5 made the state `hidden`.)
- `AIOS_TEST_DOWNLOAD` changes the address alone. A download that succeeds needs the pinned archive itself, so a test can show progress, a stop and a failure.
- There is no override for the address the meter sends to, which is Anthropic's. A test that asks a question needs one first: `ASSISTANT_MODEL_BASE_URL` takes `https` alone, with `ASSISTANT_MODEL_CA` for the test's own authority.
- The bridge is in `preload-shell.cts`, and typed in `shell.ts`: `assistant`, `setAssistant`, `stopDownload`, `forgetModelKey`, `removeAssistantProgram`, `restart` and `onAssistant`.

### Task 5: The settings page

**Files:**
- Modify: `apps/desktop/src/shell/shell.ts`, its stylesheet
- Test: `apps/desktop/e2e/assistant-standalone.spec.ts` (new, macOS only)

- [x] **Step 1:** Draw `AssistantState`, one function with a case for each kind, in the way `renderConnector` does. The channels and types are Task 4's. The key's field is a password field that is emptied after it is sent.
- [x] **Step 2:** Browser tests with Task 4's overrides: hidden without the preview line. Then each row of the table under "Data". With it on, a real turn is answered from a fake model, and `appListeners` shows exactly the port the page names. After a restart with it off, it shows none.
- [x] **Step 3:** By keyboard alone, at the window's narrowest width, and with the switch's name and state read out. Progress is said at most every ten seconds.
- [x] **Step 4:** Screenshots of each state for the owner. Commit.

**Changed while building:**

- `off` says `needsLimit`, so the page asks for a limit before the first try, and `failed` says its model, or a new key there would have set the model back to Sonnet. A removal that failed is one more `failed` of `off`. `on` and `failed` have a `failed` too, so a change that did not work there is said.
- While a start is under way the state is `hidden`. The page draws the assistant when it is over.
- `AIOS_TEST_MODEL_URL` and `AIOS_TEST_MODEL_CA` are two more overrides, for the model's address. `AIOS_SCREENSHOTS` names a folder for the pictures of `e2e/assistant-standalone.spec.ts`.
- A call of the assistant's that is refused or fails leaves a line in the log, since the page says that the log says why.
- The page takes a limit in dollars and cents, with a point.
- The shell's window is at least 390 points wide, as the notes window is.
- Not tried: VoiceOver (the switch's role, name and state are read from the accessibility tree), and a download that succeeds through the page (Task 7, Step 1).

### Task 6: The product, for one person

**Files:**
- Modify: `apps/web/src/copy.ts` (`noticeOperator` among it), `apps/web/src/pages/Usage.tsx`, `apps/web/src/assistant/api.ts`, `apps/server/src/assistant/meter.ts`, `turn.ts`, `background.ts`
- Test: `Usage.test.tsx`, the assistant's tests, `meter.test.ts`, `turn.test.ts`

- [x] **Step 1:** Usage with `isStandalone()`: one sum, one limit, the prices. No table of people. The limit it changes is the default one, which Task 4 sets.
- [x] **Step 2:** Two new codes end a turn. `KEY` for the model's 401 and 403. `ACCOUNT` for 402, for a 400 whose message says "credit balance is too low" or "specified API usage limits", and for a 429 with `enforced_spend_limit_reached`. The meter tells a turn only about its own limit today, so `meter.open` gains a way to tell it these. On a server the page shows today's words for `MODEL`, since a member can do nothing about either, and a scheduled run stores both as `MODEL`. The status of an empty account is reported by others and not in Anthropic's docs, so match the message.
- [x] **Step 3:** Look for every sentence that names an administrator, an organization or other people on the pages the assistant opens. Put the list in the pull request, with our words for each. Commit.

**The list, for the pull request.** The two versions stand side by side in `words()` in `apps/web/src/copy.ts`. A server's sentences did not change.

| Where | On a server | For one person |
|---|---|---|
| The assistant is full | "The assistant is busy with other people. Try again in a few minutes." | "The assistant is busy. Try again in a few minutes." |
| An approval, for a note in Organization | "This note belongs to the organization." | "This note is one of your notes in Organization." |
| The notice's last line | "It asks you before it changes any note other people can read." | "It asks you before it changes a note, or adds one to Organization." |
| The notice has changed | "Your organization changed these settings while this was open. Read it again." | "This changed while it was open. Read it again." |
| What is left of the limit | "… It starts again on 31 December." (the browser's day) | "… It starts again on 1 January, UTC." |
| Skills, the introduction | "A skill is a set of instructions the assistant follows for everyone it is offered to. A change takes effect when an owner approves it." | "A skill is a set of instructions the assistant follows. A change takes effect when you approve it." |
| Versions that wait | "1 version is waiting for an owner." | "1 version is waiting for your approval." |
| The form's button | "Send to an owner" | "Save for your approval" |
| Sent | "Version 2 of x is waiting for an owner." | "Version 2 of x is waiting for your approval." |
| Five wait already | "You have 5 versions waiting for an owner. One stops counting when an owner approves or turns down …" | "You have 5 versions waiting for your approval. One stops counting when you approve or turn down …" |
| Fifty skills | "This server already has 50 skills." | "You already have 50 skills." |
| What approving means | "If you approve it, the assistant follows this for everyone who is offered the skill." | "If you approve it, the assistant follows this whenever it uses the skill." |
| The button | "Approve for everyone" | "Approve" |
| A skill is stopped | "Nobody is offered x now." | "The assistant no longer offers x." |
| Who a skill is for | two sentences and a box | not shown: both are the one person |
| Usage, below the total | the table and a limit for each person | "Your limit is $20.00 a month." or "You have no limit." |
| Usage, the limit is saved or removed | "Everyone's default limit is now $20.00." and "There is no default limit now." | "Your limit is now $20.00." and "There is no limit now.", with the button "Remove the limit" |

Left as they are: the shipped skill "onboard-organization", whose name and text are about an organization, and the sentences that say "the server", such as "It came with the server". The pages for schedules and the Automation folder do not open in standalone.

**Changed while building:**

- A workspace's own limit at Anthropic has another sentence, "specified workspace API usage limits". `ACCOUNT` matches it too.
- `ACCOUNT` ends the turn at once, since `claude` may go on asking after a 429. `KEY` is said when the turn then fails: a gateway may refuse a key for one model alone, and a turn can go on after that. No test has such a turn.
- The audit log and the server's log say `KEY` and `ACCOUNT` on a server too, where an administrator can act on them.

### Task 7: The whole path, and the record

Steps 1 to 4 need no key and no person. Step 5 is the owner's, in one sitting. A packaged build ignores every `AIOS_TEST_*` address (`testOverrides`), so whatever is asked there goes to Anthropic, or to the gateway of Task 8, with a real key, and may cost money.

What tests hold already, with a fake model and the app not packaged: turning it on and off, an answer, one port or none, a restart, removing the program (`e2e/assistant-standalone.spec.ts`). A server that is killed takes Claude Code with it (`mac.test.ts`) and leaves one disk after a new start (`e2e/standalone.spec.ts`).

- [x] **Step 1: the real download, through the page.** Once and by hand, not in CI: 180 MB. The app not packaged, with `AIOS_TEST_KEY_CHECK`, `AIOS_TEST_MODEL_URL` and `AIOS_TEST_MODEL_CA` set as the spec does, and without `AIOS_TEST_DOWNLOAD`. Expected: progress, then "Save your notes, then restart AIOS to finish.", and after a start an answer to a question for which the fake model reads a note.
- [x] **Step 2: the app killed during an answer.** A test in `e2e/assistant-standalone.spec.ts`. The fake model reads a personal note that holds a word made for the test, and then hangs. `kill -9` the app's main process, whose utility process no test has shown to end with it. Look for the word in every file under the data folder, and for `claude` and the mount, at three moments:

  | Moment | The word | Claude Code | The disk |
  |---|---|---|---|
  | While it answers | under `assistant/memory/`, and nowhere else. Not found there: the search is wrong | runs | mounted |
  | Killed, before the next launch | the same | gone within a few seconds | still mounted: decision 5 |
  | After the next launch, with its notes open | nowhere | none of the old | one, and new |

- [x] **Step 3: the guides and the rules.** Each statement with how it is known.
  - `deploy/DESKTOP.md` has the files on disk and the overrides. It gains what a person does and sees, the port, and what the log says when it does not start.
  - `.claude/rules/server.md` gains rows for the profile, the port and the pin. The environment and the two codes are there.
  - `deploy/README.md`, "The assistant (not finished)": its heading, "plan 6b, is not", "standalone mode has no entry" and "Not run".
  - `deploy/ASSISTANT.md`, the line on the Mac near its end.
  - The design: its status line, "Assistant" (the row for macOS), "Phases" (5.6b), "Platform support" and "Open and unverified".
- [x] **Step 4: the pull request** for Tasks 3 to 7, opened on the owner's word. It is 84, merged on 2026-12-30 with every check green: `desktop.yml` runs `mac.test.ts` and the app's tests on its Mac, which adds that macOS version, and `ci.yml` runs the PostgreSQL half. Put Task 6's list of sentences in it. No new version and no line in `apps/desktop/CHANGELOG.md`: nobody can see the feature yet.
- [ ] **Step 5: the owner's,** after the merge, which he cleared first. The preview line hides the feature until then. It settles the largest open question, whether the hardened app may start the sandbox, and run B of `deployment.md`: the headers, the cost, and what a question costs against decision 10.
  1. The build: `pnpm --filter @aios/desktop package:signed` on this Mac signs with the Developer ID in the keychain. Without the notarization key in the environment it is not notarized, which Gatekeeper asks for and the sandbox should not (inferred). `codesign -dv --verbose=2` on the app must name the Developer ID and `runtime`. Done once on 2026-12-30 at 4911dbc: both are there, it is not notarized, and it opened a new folder with the assistant off and no port. Build again after Task 8.
  2. A folder of its own: start `AIOS.app/Contents/MacOS/AIOS --user-data-dir=<folder>`, choose "On this computer only", quit, add `"assistantPreview": true` to `<folder>/settings.json`, and start it again. The app writes that file from memory, so it must not run meanwhile.
  3. The owner types the key, from a Console key with a small spend limit, or once Task 8 is built the address and key of his gateway. A gateway does not settle the cost against Anthropic's bill, nor the direct path: say in the record which was run. Turn it on, restart, ask about a note, restart, ask again. Usage against Anthropic's Console gives the cost.
  4. Ask about a note in Organization and close the lid for ten minutes. A turn has 300 s, so expected: an answer, or "This answer took too long, so the assistant stopped it." The next question works.
  5. Look at the settings page in dark mode, and hear it with VoiceOver: the switch, a refused key and the download.
  6. Turn it off, restart, and only then "Remove Claude Code" and "Forget the key": both are refused before the restart.
  7. The sentences: "Our sentences", what Task 5 added there, and Task 6's list. His changes go into a pull request of their own, with Step 6.

  If the sandbox does not start, the page says "The assistant is not running", and `<folder>/logs/app.log` has `assistant: sandbox check failed: …` and `assistant: not started: AssistantCheckError`. Then stop and bring it to the owner: Claude Code is never started outside the sandbox.
- [ ] **Step 6: close.** What Step 5 showed goes into the guides, "Open and unverified", `mac-sandbox.md` ("Not run") and `decisions/log.md`. `plans/later-not-yet-scheduled.skeleton.md` gains what follows Anthropic's answer: the preview line goes, and the version that shows the feature gets its changelog lines. Move the plan to `completed/`, and mend what names its old place: `git grep 2026-12-30-phase-5-mac-assistant`, less `decisions/log.md`, which is append-only, and this plan's own links to `../research/` and `completed/`. Open that pull request, and merge it on the owner's word.

**Found in Steps 1 to 3 (2026-12-30):**

- The real download through the page took 3.9 s from the press of the switch to "Save your notes, then restart AIOS to finish.", on a fast line. The page showed 0 to 181 MB. The file had the pinned hash, its size and mode 0500, and after the restart an answer used a note. The spec that did it was thrown away.
- The app's server process ends when the main process is killed, which nothing had shown, and Claude Code with it. The table of Step 2 holds as written. The test fails with the guard of `mac.ts` taken out (Claude Code still ran after 10 s) and with the clearing at a launch taken out (the assistant does not start, since a disk is there).
- The word was looked for as plain bytes in every file of the app's folder. Text that a file holds compressed or encoded would not be found.
- From the review of the pull request (84): a launch that stops before the server, such as one with no secure storage, now also ends the disk that a killed app left. Before the notes are opened Settings shows nothing of the assistant, since a change there blamed the key or the secure storage. A key check that does not reach Anthropic, and a limit that is not set, leave their code in the log.

### Task 8: A gateway of the person's own (proposed 2026-12-30, not approved)

The owner asked for it on 2026-12-30: he would use a gateway that he runs, and a key of Anthropic's own must go on working. It comes before Task 7's Step 5, which then tries the gateway. Nothing of it is built. It was reviewed against the code the same day, and rewritten.

**Proposed decisions**

1. **Two sources, Anthropic at first.** Settings asks "Where answers come from": "Anthropic", or "A gateway of your own" with an address. One is in use at a time, and nothing falls back from one to the other: that would send notes, or a bill, where the person did not choose.
2. **The key and its address are one value,** in `secrets.bin` and nowhere else. A key is kept before the download, when `settings.json` knows nothing of the assistant yet, so an address kept there could be lost and the gateway's key then sent to Anthropic. Another source or address needs a key typed again. "Forget the key", and a restore, take both.
3. **The address** is `https`, has no user name, query or fragment, and stops before `/v1`, which is the server's own rule. It is kept as `new URL` writes it, without a slash at its end, and compared in that form.
4. **The check of a key** is the same request to the chosen address, `GET <address>/v1/models`. A gateway without that page cannot be used until someone has one.
5. **The same three models,** which the gateway must serve under Anthropic's names.
6. **The limit counts Anthropic's list prices,** and the page says so.
7. **One set of sentences, true for both sources.** They say "your key" and "the address you chose" where they said "Anthropic". So no page has to learn which source is in use, and none can be wrong between a change and the restart, when the server still sends to the old one. The notice alone names the receiver: the server gives it the host already, and a changed address asks for the agreement again (`a changed model base URL asks again` in `apps/server/src/http/routes/assistant.test.ts`).
8. **Left out:** a gateway with a certificate authority of its own, one that takes its key in another header, one that needs the Mac's proxy settings, and reading a gateway's own errors. A 401 or 403 says that the key was refused, a 402 the account, and any other error that the answer could not be finished (`refusalOf` in `meter.ts`).

**Terms.** A gateway may be backed by anything. The design's rule stands: a proxy backed by subscription-plan logins may not serve a deployment's users ("The assistant's model source"). The app cannot tell, so `deploy/DESKTOP.md` says it. Whether a person may use such a proxy for themselves alone is question 6 for Anthropic in `../research/phase-5/deployment.md`.

**What was looked at, 2026-12-30.** The owner's gateway, by its version's source and by requests without a key and with a made-up one, from Node as the app sends them: a certificate from a public authority, the key taken in `x-api-key`, and 401 for a wrong key on the three paths the app and the meter use. Not tried: a good key, its list of models, an answer.

**Data**

```ts
// apps/desktop/src/secrets.ts. In place of `modelKey`: no release has stored one (`git tag --contains 01ce069` is empty).
type ModelAccess = { key: string; /** Missing: Anthropic. */ gateway?: string };
type Secrets = { /* as today, without modelKey */ model?: ModelAccess };

// apps/desktop/src/ipc.ts
type AssistantWish = { enabled: false } | { enabled: true; model: AssistantModel; key?: string; limit?: number | null; /** Missing: Anthropic. */ gateway?: string };
type AssistantAnswer = /* as today */ | "bad-address" | "no-key"; // "no-key": none typed, and none kept for this address
// `off`, `on` and `failed` gain `gateway?: string`, the address of the kept key, for the form alone.
```

`settings.json` gains nothing. A `model` of the wrong shape in `secrets.bin` is dropped. It must not make the file unreadable, as a wrong `modelKey` does today (`isSecrets`): that would keep the notes closed.

**Our sentences,** for the owner to change. These take the place of today's, for both sources:

| Where | Today | Words |
|---|---|---|
| Off | "… You need your own Anthropic API key, and Anthropic charges you for what you use." | "Ask questions about your notes. You need an Anthropic API key, or a gateway of your own, and pay for what you use there." |
| The page's first line | "… what it reads goes to Anthropic." | "Your notes are kept on this computer. When you ask the assistant, what it reads goes to Anthropic, or to the gateway you chose." |
| While the key is checked | "Checking the key with Anthropic." | "Checking the key." |
| No key typed | "Type your Anthropic API key." | "Type the key for this address." |
| A refused key | "Anthropic did not accept this key." | "This key was not accepted." |
| No answer | "… Look at your connection and try again." | "The key could not be checked. Look at your connection, and at the address if you typed one, and try again." |
| Under the limit | "… You can also set one in your Anthropic account." | "AIOS stops at this limit. It counts Anthropic's list prices." |
| An answer that ends with `KEY` | "Anthropic refused your key. …" | "Your key was refused. Check it in AIOS's settings." |
| An answer that ends with `ACCOUNT` | "Your Anthropic account has no credit left, …" | "The account behind your key has no credit left, or has reached a limit of its own." |
| Usage, the introduction's last sentence | "Anthropic's own bill is the one that counts." | "These are Anthropic's list prices. The bill you get is the one that counts." |

New:

| Where | Words |
|---|---|
| The choice | "Where answers come from", with "Anthropic" and "A gateway of your own" |
| The address | "Gateway address", and under it "Starts with https and stops before /v1. The gateway must offer the model you choose." |
| The key's label | "Anthropic API key", or "Gateway key" |
| A wrong address | "Type an address that starts with https and stops before /v1." |
| The notice's line, with a gateway | "It goes to a gateway that you chose. Whoever runs it, and whoever it uses, may keep the text." |

**Files**
- Create: `packages/core/src/config/model-base.ts`, the address rule with no import. It is `isModelBase` and the `/v1` test of `config/assistant.ts`, which then uses it, exported through `@aios/core/desktop`: the app's main process does not load `@aios/core` itself, which brings the database code. The settings page can import types alone, so the main process checks the address and answers `bad-address`.
- Modify: `apps/desktop/src/secrets.ts`, `ipc.ts`, `assistant/assistant.ts`, `assistant/model.ts`, `main.ts`, `shell/shell.ts`, and three sentences in `apps/web/src/copy.ts`
- Test: the tests beside them, and `apps/desktop/e2e/assistant-standalone.spec.ts`, which holds the old sentences too
- The server's code does not change: `ASSISTANT_MODEL_BASE_URL` and `ASSISTANT_MODEL_OPERATOR` are there

- [ ] **Step 0:** The owner runs one command with his key against his gateway: does it list the three models? It is his to run, since no session handles the key. A name that is missing is settled first.
- [ ] **Step 1:** Tests that fail. Another source or address with no key typed answers `no-key` and sends no request, after a finished turn-on and after a stopped download. An address with `http`, a user name, a query or `/v1` answers `bad-address` and sends none. `https://gw/` and `https://gw` are one address. A `model` of the wrong shape leaves the notes open. The start gives the server the address that was stored with its key. Neither the address nor the key is in a backup, `settings.json` or the log: an address can name a private network. Guards that pass today and must go on passing: a redirect is not followed, and a `secrets.bin` without a key opens.
- [ ] **Step 2:** `ModelAccess` takes the key's place wherever it passes: `key()`, `storeKey`, `checkKey`, `Server.key`, `wanted` and `assistantEnv` in `assistant.ts` and `model.ts`, and in `main.ts` `storeKey` and `startOnce`, which keeps a key that was stored during a start. `assistantEnv` adds `ASSISTANT_MODEL_BASE_URL` and the notice's line when there is a gateway.
- [ ] **Step 3:** The settings page: the choice, the address, and the sentences, by keyboard and in the narrowest window. The form is drawn again when the choice changes, which typing does not do today. "A key is kept" is shown only while the source and address are the kept ones.
- [ ] **Step 4:** The three sentences in `copy.ts`.
- [ ] **Step 5:** The browser test. `testOverrides` changes first: `AIOS_TEST_MODEL_URL` is laid over every address today, and `AIOS_TEST_KEY_CHECK` over every check, so a gateway would never be reached. Both stand in for Anthropic's addresses alone, and `AIOS_TEST_MODEL_CA` goes to the server with either source. The app's own check trusts the test's certificate through `NODE_EXTRA_CA_CERTS` (run, in our Electron, not packaged). Then: turn on with a second fake at another address and another key, restart, ask. The question arrives there with that key, and the first fake gets nothing. Back to Anthropic asks for a key.
- [ ] **Step 6:** `deploy/DESKTOP.md`, the design's "Model key", "Our sentences" above and `.claude/rules/server.md` (a kept key goes to its own address alone). One pull request, on the owner's word, still behind the preview line.

## Order

Merged: Task 1 with this plan (82), Task 2 (83), and Tasks 3 to 7 up to Step 4 (84), hidden by the preview line. To come, in this order: Task 8, once the owner has approved it, in a pull request of its own. Then his sitting, Task 7's Step 5. Then the close, Step 6, in another.

Known of Step 5's question so far, tried on 2026-12-30 from a `utilityProcess` of a copy of our Electron, not from AIOS itself: `cat`, `curl` and `claude --version` ran under the profile, and a file outside and another port were refused, as Electron ships it and with the hardened runtime, signed ad hoc. That signature needed `disable-library-validation`, which the app does not have.

## Done when

- On an Apple Silicon Mac with nothing else installed, and with the preview line, the app sets the assistant up and it answers.
- With no key set, the settings page says what is needed and nothing else in the product is affected.
- With it off, no port is open.

## Not covered

- **Anthropic's answer** (decision 6). The preview line stays until it comes.
- A notarized build. The next desktop release makes one (`desktop-release.yml`, on a tag). Start the assistant in it once, with the preview line.
- macOS 13 to 25. Everything was run on macOS 27.3.1, and GitHub's runner has 26.7.3. The rest stays under "Open and unverified".
- A profile hides a file's contents, not that it exists, nor its size and times: Claude Code may ask those of any path.

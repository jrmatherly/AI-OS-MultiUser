# Later, not yet scheduled (skeleton)

**Status:** Skeleton. These items were named during design and are not assigned to a phase. Each needs its own design round before it gets a plan. Nothing here is committed.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`.
**Research so far:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`.

## Personal notes through the connector

**What:** a person's own AI client reads their personal notes.

**Decided:** not in the first releases, yes long-term. The scope name is reserved, and unlock state already sits behind an interface that can take a second kind of caller.

**Likely shape:** while unlocked in the web UI or desktop app, the user links one connection for the current unlock.

**Open:** how the user sees and ends that link, and that the client's other tools are outside our control and could leak what it reads.

## The standalone assistant on Windows

**What:** the built-in assistant running on a Windows machine with no server.

**Decided:** later, after the Mac. Virtualization, with its admin step and restart, is a stated requirement. Podman is the runtime.

**Known:** OpenShell cannot drive Podman on Windows. Podman installs per user without admin rights, but its default Windows machine mounts every Windows drive inside it, which is not a clean boundary (reported).

**Likely shape:** the app runs the assistant in a locked-down Podman container inside a Podman machine dedicated to the app, using Hyper-V or a locked-down WSL machine.

**Prototypes needed:**
1. A container on a Hyper-V machine with no volumes cannot see any Windows path.
2. A WSL machine with drive mounting and Windows interop turned off stays that way across a restart.
3. A proxy that reaches only the model API works from inside the container.
4. The assistant's process streams over the container's input and output for a full session.

**Open:** onboarding steps on a managed company laptop, where the user is not an administrator.

## Keep unlocked for a set time

**What:** a person leaves their personal space unlocked for a window, so a later scheduled run can read all of it.

**Decided:** a named later option. If built: off by default, capped at 24 hours, and administrators can lower the cap.

**Known:** it is the only option that covers all personal notes with the laptop closed. For that window, someone with full control of the server can read every one of that user's private notes, whatever storage is used. With several server replicas, the run must reach the replica holding the key.

**Requirements if built:** the key is held in memory only and zero-filled on expiry. It is dropped on sign-out anywhere, any password or email change, removal or deprovisioning. Each use is logged and the user is told. The user is told plainly that the server can read their private notes until a stated time.

## Approve from a phone or desktop

**What:** a background run pauses and asks the person to approve a short unlock, then continues.

**Decided:** a named later option.

**Known:** it gives the tightest bound on key exposure, but it needs the person to respond. The passkey feature that would produce the key is unreliable today: Electron does not support it, and synced passkeys have reported mismatches (reported).

**Requirements if built:** each approval is bound to a key pair made for that one run, so the server relays something it cannot read. The prompt says what the run is and shows a number to match. Prompts are rate-limited and expire, and an unanswered one falls back to finishing on the next unlock.

**Open:** how the prompt reaches a person when the server is on a private network and there is no mobile app.

## Running several copies of the server

**What:** more than one replica of the application server, for availability and load.

**Known:** phase 1 must run as one replica, because unlock state lives in one process's memory.

**Open:** how replicas share unlock state without writing a key somewhere an operator can read it. Routing each user to one replica is the simplest candidate.

## The 3D brain as a product view

**What:** the kit's 3D knowledge globe, shown inside the product for the notes a person may see.

**Decided:** a non-goal for now. It stays a kit skill.

**Open:** whether it belongs in the web UI at all, and how it respects scopes and the encrypted personal space.

## A mobile app

**Decided:** a non-goal. Listed here so the decision is on record.

## Real-time collaborative editing

**Decided:** a non-goal. Notes use revisions and refuse a stale save.

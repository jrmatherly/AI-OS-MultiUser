---
paths:
  - ".claude/skills/**"
---

# Skill authoring

- `.claude/skills/` is canonical. `.agents/skills/` is a generated mirror for Codex. In Claude Code a hook syncs the mirror after each Edit or Write and blocks those tools on the mirror. Shell writes bypass both. Without `jq` the block is skipped and the sync only prints a warning. Anywhere else, run `bash scripts/sync-codex-skills.sh <name>` after changing a skill. `git status --short .agents` then shows any drift.
- Write `.claude/skills/` paths inside skill markdown. The sync rewrites them for the mirror.
- Keep `SKILL.md` under 500 lines. Move detail into `references/` in the skill folder and say when to read it.
- The `description` says when to use the skill. A skill that should start only when a person types it gets `disable-model-invocation: true`, and `allow_implicit_invocation: false` in its `agents/openai.yaml`.
- The server ships its own versions of `onboard` and `grill-me`, in `packages/skills/assistant/`. After changing either kit skill, update them as `packages/skills/src/assistant.test.ts` says, or CI fails.
- Add a skill only when it solves a real need, normally through `/level-up`. When one is added or retired, update the skill lists in `AGENTS.md`, `EXPANSIONS.md`, `README.md` and rule 6 of `.claude/skills/onboard/SKILL.md`.
- A retired skill moves to `archives/`. Never delete it.

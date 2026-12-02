# Phase 2: Connector (skeleton)

**Status:** Superseded on 2026-11-30 by `2026-11-30-phase-2-connector.md`, which is the plan. Kept as the record of what was known before the research. Two lines below no longer hold: skills are not delivered as MCP prompts, and the MCP plugin had not run in a prototype.

**Spec:** `docs/superpowers/specs/2026-11-28-multi-user-aios-design.md`, sections "Connector" and "Needs its own design round later".
**Research so far:** `docs/superpowers/research/2026-11-28-multi-user-aios-research.md`, "Connecting a person's own AI client" and "Better Auth".
**Depends on:** Phase 1 complete.

## Goal

A person's own AI client, such as Claude Code, signs in to the server and reads and writes only the notes that person may access.

## What will be built

- A remote MCP endpoint on the server, over Streamable HTTP.
- Sign-in for AI clients through Better Auth's MCP plugin, acting as an OAuth 2.1 authorization server, with our own sign-in and consent pages.
- Tools for listing, reading, searching, creating and updating organization and team notes, all through the phase 1 policy layer.
- Permission scopes that follow the knowledge scopes: organization read, team read, and write.
- The kit's six skills delivered to clients as MCP prompts.
- `packages/skills`: the kit's skills packaged for seeding, built from `.claude/skills/`.
- A Claude Code plugin that an organization can push to its staff with managed settings, carrying the server address and the skills.
- A record on every note written through the connector of which client wrote it.
- Audit events for consent, token issue and token revocation.
- Setup instructions per client: Claude Code, Claude Desktop and claude.ai connectors, Codex, ChatGPT, Cursor, VS Code.

## Already decided

- **Personal notes are not readable through the connector in this phase.** The owner wants it long-term, after its own design round. The personal read scope name is reserved and the server refuses to grant it.
- Unlock state sits behind an interface that maps a caller to a key. Phase 1 builds it with one kind of caller. A linked connection is a second kind, added later.
- Dynamic client registration stays off. Clients identify themselves with client ID metadata documents.
- Refresh token reuse is not tolerated. The plugin's default 30-second reuse window is set to zero. The JWT plugin's token route is disabled.
- Tokens are bound to our resource and their audience is checked.
- Membership is checked on every call. Holding a scope is not enough.

## Known from research

- The MCP authorization spec requires protected resource metadata and OAuth 2.1 (reported).
- Hosted clients such as claude.ai and ChatGPT call from the vendor's cloud. They cannot reach a private-network server without a public endpoint, an IP allowlist or a tunnel (reported). Local clients such as Claude Code and Codex can.
- A Claude Team or Enterprise owner can add a custom connector once, and members then connect and sign in. Claude Code can have a server pushed through managed settings (reported).
- Better Auth's MCP plugin ran on the embedded database in a prototype. Its OAuth client columns are `jsonb`.
- Access tokens are verified locally, so the per-call membership check is the only thing that stops a removed member's unexpired token.

## Done when

- Claude Code signs in and reads only what that user may read.
- A removed member's token stops working on the next call.
- A note written through the connector shows which client wrote it.

## To research before planning

- The current MCP TypeScript SDK and how its Streamable HTTP transport mounts in Hono.
- Whether skills should reach clients as MCP prompts, through the newer skills-over-MCP extension, through the plugin, or a mix, and what each client supports today.
- How an organization on a private network serves hosted clients, and whether to document a tunnel.
- The consent screen: what it must show so a person can tell a real client from an impostor.
- Rate limits and size limits per tool call.
- How the connector behaves when the user's client has other tools that could leak what it reads. See the threat model in the research record.

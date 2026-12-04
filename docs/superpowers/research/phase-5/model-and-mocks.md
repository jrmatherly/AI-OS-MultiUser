# Phase 5 research: model access and test fakes

Researched on 2026-12-04 for the session-core plan, at the owner's request. Four research agents did the reading and the runs. Each row says who checked it: "agent" means a research agent read or ran it and the plan's author did not, "author" means the author read or ran it too. Local docs are the Claude docs cache at `~/.claude-code-docs/cache/`.

## Model access

| Finding | Source | Checked by |
|---|---|---|
| Claude Code takes its credential, in this order, from a cloud provider flag, `ANTHROPIC_AUTH_TOKEN` (sent as `Authorization: Bearer`), `ANTHROPIC_API_KEY` (sent as `x-api-key`), `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, a profile or Workload Identity Federation, then `/login` | `claude-code__authentication.md` | agent |
| Cloud sources are `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY` and a fourth the spec does not list, `CLAUDE_CODE_USE_ANTHROPIC_AWS` | same | agent |
| The Agent SDK has no gateway options. It passes environment variables to the process, and `options.env` replaces the environment | `claude-code__llm-gateway-connect.md` | agent |
| A gateway that serves `/v1/messages` is a supported route. Anthropic does not endorse or audit third-party gateways. A gateway must forward `anthropic-beta` and `anthropic-version` unchanged and keep `cache_control` | `claude-code__llm-gateway.md`, `claude-code__llm-gateway-protocol.md` | agent |
| A key-injecting proxy outside the sandbox, with `ANTHROPIC_BASE_URL` on the process, is the documented deployment shape | `agent-sdk__secure-deployment.md`, `agent-sdk__hosting.md` | agent |
| Developers building on the Agent SDK should use API key authentication through the Console or a supported cloud provider, and may not route requests through Free, Pro, Max or Ultra plan credentials on behalf of their users | `claude-code__legal-and-compliance.md:55` | author |
| Without prior approval, a third-party product may not offer claude.ai login or rate limits | `claude-code__agent-sdk__overview.md:45` | author |
| The fast-mode check and the WebFetch domain check call `api.anthropic.com` directly and ignore `ANTHROPIC_BASE_URL`. A one-host sandbox blocks them | `claude-code__llm-gateway-protocol.md` | agent |
| The SDK's `total_cost_usd` is a client-side estimate, and the docs say not to bill end users from it | `claude-code__agent-sdk__cost-tracking.md:15-23` | author |
| Anthropic's usage and cost interface groups by workspace, key, model or actor. Spend limits are per organization and per workspace. There is no per-end-user dimension under one key | `docs__en__manage-claude__usage-cost-analytics-api.md`, `docs__en__api__rate-limits.md` | agent |

What follows from it, as inference:

- A custom base URL setting is the documented gateway mechanism.
- A proxy backed by subscription logins cannot serve a product's users. The prototypes reached the model through one, as a one-person test.
- A real deployment needs a Console key or a cloud provider credential. The owner has neither today, and deferred the choice of supported sources on 2026-12-04.
- Per-person limits need metering of our own or a key per person. This is plan 5's research.

## Test fakes

Anthropic publishes no mock, fixture format or test mode for the Agent SDK (agent: grep of the 31 local Agent SDK pages, and both SDK repositories). Its Python SDK's unit tests fake the `claude` process, and its end-to-end tests call the real API. Its client SDKs test request and response shapes against a Stainless mock of the OpenAPI spec, and inject hand-written events for streaming and tool use.

Other agent frameworks ship a scripted model inside their own SDK (OpenAI Agents' `ScriptedModel`, Vercel AI SDK's `MockLanguageModelV4`, LangChain's `fakeModel`, Pydantic AI's `TestModel`). None applies here: the model is called by a separate `claude` process, so the fake has to be an HTTP server behind `ANTHROPIC_BASE_URL` (agent, read at each guide).

### What Claude Code sends

Run through `@anthropic-ai/claude-agent-sdk` 0.3.334 on macOS with `scripts/mock-survey.mjs`, one turn with one MCP tool call (agent, and run again by the author):

- `HEAD /api/hello` once. A 404 is harmless.
- `POST /v1/messages?beta=true` three times: a side call that offers 0 tools, the main call, and the call that carries the tool result.
- With default options the main call offers 12 built-in tools. The MCP tool is not among them: Claude Code defers it behind `ToolSearch`. A scripted `tool_use` naming the MCP tool still runs its handler.
- No `count_tokens` and no `/v1/models`.

### Candidates

The first four were run through the Agent SDK by an agent. The rest were read at their README. Stars, licence and last push of the first three and of `anthropic-mock-server` were checked by the author with `gh api`.

| Candidate | Licence | Last activity | Notes |
|---|---|---|---|
| A hand-written `node:http` server, about 35 lines | ours | n/a | Ran. 2 ms start. One endpoint |
| `@copilotkit/aimock` (github.com/CopilotKit/aimock) | MIT | 1.49.1, 2026-12-04 | Ran at 1.49.0. 1,040 stars. 17 MB installed, 86 ms start, four releases in 30 days. Request journal, strict mode, record and replay. A tool call's `arguments` must be a JSON string |
| `mock-llm-server` (github.com/acus9345/mock-llm-server) | MIT | 0.2.1, 2026-11-25 | Ran. 144 KB, no dependencies. 2 stars, one maintainer. Its request journal drops the query string |
| `llm-mock-server` (github.com/theblixguy/llm-mock-server) | MIT | 1.1.0, 2026-06-12 | Ran. 5 stars. Depends on fastify and zod |
| `anthropic-mock-server` (github.com/pistachiomatt/anthropic-mock-server) | none stated in a licence file | 2026-04-20 | Built for the Agent SDK. Not on npm. Not run |
| `mock-anthropic` (github.com/promptctl/mock-anthropic), Go | none | 2026-10-27 | An HTTPS proxy with its own certificate authority. Not run |
| `vcr` (github.com/codesweep-ai/vcr), Go | Apache-2.0 | 2026-11-03 | Record and replay only. Not run |
| `llmao`, `llmock` (piyook), `llm-mock` (axium-lab) | MIT | September to November 2026 | Serve the Messages API by their READMEs. Not run |
| `mock-llm` (dwmkerr), `mockai`, `openai-responses-python`, `vcr-langchain` | MIT | 2024 to 2026 | OpenAI only |
| `mockllm` (StacklokLabs), Python | Apache-2.0 | archived | |

Also able to serve the Messages API but not Node: fakes in Rust, Go, Python and Kotlin. MSW, nock and Polly patch the test's own process and cannot intercept another process. WireMock, Mockoon, Hoverfly, mitmproxy, Microsoft's Dev Proxy and LiteLLM were not read: searches found no Anthropic template, and each needs Java, Python, .NET or a separate binary.

### Recommendation

The hand-written server. Claude Code uses one endpoint, the test owns the exact bytes, and there is nothing to keep up to date but our own 35 lines. If a package is wanted, `@copilotkit/aimock` is the only maintained one.

The risk is the same for every choice: Anthropic promises no stable contract for a fake, and the gateway page says headers and body fields are open lists that grow with releases. A fake can pass while Claude Code drifts. The guards are a pinned Claude Code version and, once a key exists, a scheduled test against a real model.

## Not checked

- Any fake on a Linux runner or inside vitest. Runs were on macOS, one each.
- Long sessions, compaction, subagents, thinking blocks, and the retry paths.
- The Claude Code changelog, release by release, for changes that would break a fake.
- The consumer terms' raw text. An agent read them through a summariser.
- Network traffic of the three packages. A grep of their installed code found no telemetry.

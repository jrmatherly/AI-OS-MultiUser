# Phase 5 plan 5 (budgets and usage): what the providers and the SDK document

Goal: evidence for where a per-person spending limit can be enforced and what number the server can trust, before the plan is written. Read-only research, 2026-12-05.

Labels: **fetched** = read today from the page named (Anthropic pages from the local docs cache `~/.claude-code-docs/cache/`, synced 2026-11-13 to 2026-12-04, the canonical URL given; AWS, LiteLLM and GitHub pages over the web). **read** = read from a file in the repo or `node_modules`. **inferred** = my reasoning, not stated by a source.

Not checked: Google Cloud's own docs (labels, budgets, quotas), Microsoft Foundry, the OpenShell proxy, the default value of `cfg.model`, and any live API call. Nothing here was run against a real key.

## 0. The five findings that change the plan

1. **The SDK's dollar figure is documented as an estimate made in the client.** `total_cost_usd` and `costUSD` are "client-side estimates, not authoritative billing data", computed "locally from a price table bundled at build time". Docs say not to "trigger financial decisions from these fields". (fetched, https://code.claude.com/docs/en/agent-sdk/cost-tracking) So the skeleton's worry is right twice over: the sandbox could misstate it, and even an honest sandbox reports an estimate.
2. **Token counts in an API response are the billing basis, but the server never sees an API response.** It sees the SDK's stream, which the sandboxed process writes. Only something on the network path (OpenShell's proxy, a proxy of ours, or a gateway) reads `usage` first-hand. (first half fetched, second half inferred from the brief)
3. **Anthropic's own reports cannot attribute one shared key's spend to people.** The grouping dimensions are API key, workspace, model, actor and a few others. `metadata.user_id` is not one of them. With one organization key every row is that key. (fetched, dimension list in https://platform.claude.com/docs/en/api/beta/organization/analytics/usage/list) Reports also lag: about 30 minutes on the legacy usage endpoint, typically 4 hours and up to 24 on the new one. Too slow to stop a run "within one model turn".
4. **No native per-person spend limit exists for a Console organization's ordinary key.** Native caps are per organization and per workspace, monthly, set in the Console. Per-user limits exist only for Claude Enterprise members and for the "Claude Code" workspace (sign-in with a Console account), neither of which is this product's shared key. The Admin API cannot create API keys. (fetched, sections 2c and 2d)
5. **Anthropic ships a gateway that does exactly this job, and documents how.** The Claude apps gateway meters at the gateway from each response's token counts, keeps daily, weekly and monthly dollar counters per user, and returns 429 at the cap. It calls its amounts "USD estimates, a circuit breaker rather than an invoice". (fetched, https://code.claude.com/docs/en/claude-apps-gateway-spend-limits) It is the closest documented precedent for "enforce at the key proxy", whether we use it or copy its design. Its sign-in is OIDC per developer, so fitting it under a server-run sandbox is unproven (inferred).

## 1. Messages API `usage`

Source: https://platform.claude.com/docs/en/api/messages/create (fetched), https://platform.claude.com/docs/en/build-with-claude/streaming (fetched), https://platform.claude.com/docs/en/api/service-tiers (fetched).

- The response's `usage` is described as "Billing and rate-limit usage. Anthropic's API bills and rate-limits by token counts". (fetched)
- Fields (fetched): `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `cache_creation.ephemeral_5m_input_tokens` and `.ephemeral_1h_input_tokens`, `server_tool_use.web_search_requests` and `.web_fetch_requests`, `service_tier` (`standard`, `priority`, `batch`), `speed` (`standard`, `fast`), `inference_geo`, `output_tokens_details.thinking_tokens`.
- "Total input tokens in a request is the summation of `input_tokens`, `cache_creation_input_tokens`, and `cache_read_input_tokens`." (fetched) So `input_tokens` alone is the uncached part.
- `output_tokens` "remains the inclusive, authoritative total used for billing"; thinking tokens are inside it. (fetched)
- Streaming: `message_start` carries a `usage` with input and cache counts and a placeholder output count (the examples show 1 to 3). The `message_delta` event carries `usage` whose counts "are *cumulative*", and in a server-tool example it also restates input counts and `server_tool_use`. (fetched) So the final `message_delta` is the one to read; a stream cut before it has no final output count. (second sentence inferred)
- Authoritative for billing? Token counts: yes, by the wording above. Dollars: the response carries no price. The same docs also sell the usage report as "precise token counts ... instead of relying solely on response token counting" and as the tool for "cost reconciliation". (fetched, https://platform.claude.com/docs/en/manage-claude/usage-cost-api) Reading: response usage is the right real-time meter, the reports are the ledger to reconcile against. (inferred)
- What a response's tokens do not tell you (fetched, pricing page): the 1.1x US-only inference multiplier (visible as `inference_geo`), fast mode pricing (visible as `speed`), Priority Tier (visible as `service_tier`), Haiku 5.5's higher rate above 100,000 prompt tokens, contracted discounts (not visible).

## 2. Anthropic Admin API: usage and cost reports

### 2a. Legacy Usage and Cost API

Source: https://platform.claude.com/docs/en/manage-claude/usage-cost-api (fetched). The page marks it "legacy" and says new integrations should use the Analytics API.

- `GET /v1/organizations/usage_report/messages`: buckets of `1m`, `1h` or `1d` (max 1,440, 168 and 31 buckets). Filter and group by API key, workspace, model, service tier, context window, data residency, speed. Tracks uncached input, cached input, cache creation, output, and server tool use.
- `GET /v1/organizations/cost_report`: USD as decimal strings in cents, daily buckets only, grouped by workspace or description. Priority Tier cost is not included.
- Freshness: "Usage data typically appears within about 30 minutes after an API request completes, though delays can be longer." A bucket is returned only after it ends. Cost is daily, "the most recent day can be incomplete".
- Polling: "once per minute for sustained use".
- Key: an Admin API key (`sk-ant-admin01-...`) or an OAuth token with `org:admin`. "Keys scoped to a single workspace, including workspace keys, don't work." Not available to Claude Enterprise organizations or to an individual Console account without an organization.

### 2b. Usage and Cost Analytics API (beta, recommended)

Source: https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api (fetched), dimension list in https://platform.claude.com/docs/en/api/beta/organization/analytics/usage/list (fetched).

- `GET /v1/organizations/analytics/usage` and `/cost`, header `anthropic-beta: analytics-usage-cost-2026-08-24`.
- `group_by[]` (at most five): `actor`, `actor_type`, `agent_id`, `api_key_id`, `claude_tag_category`, `claude_tag_user_id`, `context_window`, `deployment_id`, `environment_id`, `inference_geo`, `model`, `organization_id`, `product`, `rbac_group_id`, `service_tier`, `session_id`, `slack_channel_id`, `speed`, `user_profile_id`, `workspace_id`. Cost adds `cost_type` and `token_type`. Optional time buckets `1m`, `1h`, `1d`.
- Cost rows hold `amount` ("after discounts and before any credits") and `list_amount` (list price), in cents with six decimals. This is the only documented place a contracted rate shows up.
- `actor` is "a user, a service account, a federated cloud identity ... or, when none of those is behind the request, the API key itself". A workspace key (legacy) has no identity, so the actor is the key. (fetched) `session_id`, `agent_id` and similar are Claude Managed Agents dimensions, null elsewhere. (fetched for AWS; inferred that they are null for plain Messages traffic)
- Freshness: "Data typically refreshes within 4 hours of the underlying usage and can take up to 24 hours. Values can change later, and there's no fixed date after which a month's values are final." Each response carries `data_refreshed_at`.
- Range: start on or after 2026-01-01 and within 365 days, at most 31 days per request, `1m` buckets at most 24 hours.
- Key: Console organizations use an Admin API key; Enterprise organizations a key with `read:analytics`. On Claude Platform on AWS and Claude Models on Google Cloud (Anthropic managed) the same endpoints work with the cloud's own credentials.

### 2c. Can requests be attributed per person?

- **`metadata.user_id`**: exists on the Messages request, "An external identifier for the user ... Anthropic may use this id to help detect abuse." (fetched, messages/create) It is not in either report's grouping or filter list. (fetched, by absence from the lists above) So it does not give per-person reporting. Also, the request is built by the sandboxed process, so the sandbox would be the one setting it unless the proxy rewrites the body. (inferred)
- **One API key per person**: reports group by `api_key_id`, so it would attribute. But "Can the Admin API create API keys? No. You create API keys in the Claude Console. The Admin API can only read, rename, and change the status of existing keys." (fetched, https://platform.claude.com/docs/en/manage-claude/admin-api) So a key per person is a manual Console step for each person. Disabling a key by API is possible ("change the status"), which is a kill switch but one that lags the report by 30 minutes or more. (last clause inferred)
- **One workspace per person**: workspaces can be created by the Admin API; default cap "Maximum 1,000 workspaces for each organization". (fetched, https://platform.claude.com/docs/en/manage-claude/workspaces) A workspace has its own monthly spend limit (2d). But a key is still needed in each workspace, and keys are Console-only, unless one organization-scoped key is used with a workspace ID header per request ("With a key scoped to the organization, send a workspace ID header on each Claude API request to choose the workspace", fetched, same page). That header would have to be set by the proxy, not the sandbox, to be trusted. (inferred) Whether OpenShell's proxy can add a per-sandbox header is not checked.
- **Service accounts**: creatable by the Admin API with an `org:admin` OAuth token, and usable through Workload Identity Federation tokens without an API key; usage then shows the service account as `actor`. (fetched, admin-api and analytics pages) A service account per person is therefore the one fully API-driven route to per-person attribution in Anthropic's reports. It is heavy, and it still gives no per-person cap. (second and third sentences inferred)

### 2d. Native spend limits

Sources: https://platform.claude.com/docs/en/api/rate-limits, https://platform.claude.com/docs/en/manage-claude/workspaces, https://platform.claude.com/docs/en/manage-claude/spend-limits-api (all fetched).

- **Organization**: each tier has a monthly cap (Start $500, Build $1,000, Scale $200,000, Custom none) and the organization may set a lower one in the Console. At the tier cap requests return HTTP 429 `rate_limit_error` with `error.details.error_code: enforced_spend_limit_reached` and no `retry-after`. At a self-set limit they return HTTP 400 `invalid_request_error`, message starting "You have reached your specified API usage limits".
- **Workspace**: a monthly spend limit per workspace, set on the Console's Spend limits page. At the limit: HTTP 400, "You have reached your specified workspace API usage limits". Period is the calendar month, reset 00:00 UTC on the first. I found a Rate Limits API for setting workspace rate limits programmatically, and no documented endpoint that sets a workspace spend limit. (the absence is from the pages read, not an exhaustive search)
- **Per user**: "It [the Claude Code workspace] is the only workspace that supports per-user monthly spend limits." That workspace is for members who sign in to Claude Code with a Console account, and "You cannot create keys in it manually".
- **Spend Limits API** (`/v1/organizations/spend_limits`): "available to Claude Enterprise organizations only. It is not available to Claude Platform (Claude Console) organizations." Per-member, monthly only, amounts in cents as strings, hierarchy user > group > seat tier > organization.
- Answer to "could native limits do the enforcing": only at the grain of the whole organization or a workspace, only monthly, only in dollars, only on Anthropic's own API (and Claude Platform on AWS; a default-workspace limit is not available on the cloud platforms). Per person it would need a workspace per person plus a trusted way to select it. Not available at all on Bedrock, Vertex (Google managed) or an organization's own gateway. (last two sentences inferred from the above)

## 3. Agent SDK (installed: 0.3.334)

Sources: `apps/server/package.json` line 27 (read, `"@anthropic-ai/claude-agent-sdk": "0.3.334"`); `docs/superpowers/research/phase-5/scripts/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (read, same version); https://code.claude.com/docs/en/agent-sdk/cost-tracking and https://code.claude.com/docs/en/settings-reference#modelpricing (fetched).

- **`total_cost_usd`** (result message, success and error): "Cumulative estimated cost in USD for this query() call ... An estimate, not a billing statement." With `resume` it "continues from the total its transcript saved", so the first result of a resumed call already includes earlier turns: read the latest, do not sum. (read, sdk.d.ts ~6454) The server passes `resume: input.conversation` (read, `apps/server/src/assistant/turn.ts` ~435), so a per-turn cost is a difference between results, and the saved total lives in the sandbox's transcript. (second half inferred)
- **`modelUsage`**: per model `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, optional 5m and 1h splits, `webSearchRequests`, `costUSD`, optional `canonicalModel`, `provider` (`firstParty`, `bedrock`, `vertex`, `foundry`, `anthropicAws`, `mantle`, `gateway`) and `costBasis`. Includes subagents and internal calls such as compaction. "The correct field for token/cost accounting; treat it as an estimate." (read, sdk.d.ts 1576-1608, ~6462)
- **`usage`** on the result: main loop only, excludes subagents. Per-step `output_tokens` on assistant messages "is a placeholder" (the `message_start` value). (fetched, cost-tracking)
- **Unknown model**: `costBasis: 'unknown'` means "no pricing row and no built-in price matched the model ID, so costUSD is a guess at the default model's rate". (read, sdk.d.ts 1606) The apps gateway's equivalent tier is $5/$25 per million input/output. (fetched) The server's fake uses `model: "claude-test"` (read, `openshell.sandbox.ts` 201), which would hit this path. (inferred)
- **Custom base URL**: the server sets `ANTHROPIC_BASE_URL` when `cfg.modelBaseUrl` is set. (read, turn.ts 193) The SDK then prices by model ID from its bundled list table whatever the gateway charges; `provider` reads `gateway`. A gateway alias the table does not know is priced as unknown. (inferred from the two fields above)
- **`modelPricing`**: a managed-settings key that replaces the rates behind every figure, `total_cost_usd` and the budget included. `overrides` maps a model ID or gateway alias to `input`, `output`, `cacheRead`, `cacheWrite` in USD per million tokens; `multiplier` scales everything (up to 10). Managed scope only. A host that sets `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` can supply the table through the SDK `managedSettings` option. "You supply the rates: Claude Code doesn't read them from your contract or the Claude Console." (fetched) This is how a price table of ours could reach the SDK's own estimate, should the plan want the two to agree.
- **`maxBudgetUsd`**: "Maximum budget in USD for the query. The query will stop if this budget is exceeded, returning an `error_max_budget_usd` result." (read, sdk.d.ts 2084) It is checked against the client-side estimate, "the estimate can pass this value, so leave headroom". (fetched, https://code.claude.com/docs/en/agent-sdk/typescript) It "counts only the call's own spend: totals restored from a resumed session don't count against it, and a `/clear` starts the budget over". On that result `usage` omits the response that crossed the line while `total_cost_usd` and `modelUsage` include it. It also stops new and background subagents. (fetched, cost-tracking and subagents pages)
- What that means here (inferred): `maxBudgetUsd` is a per-`query()` cap, so the server could pass "what this person has left" at the start of each turn and get a run that stops itself one response after crossing. That meets "stops within one model turn" for an honest sandbox, and it runs inside the sandbox, so it is a convenience and not the control.
- **`taskBudget`** (alpha): a token budget the model is told about so it can pace itself. Advisory, not a cap. (read, sdk.d.ts 2089)
- A crash result "may carry zeroed" cost fields. (fetched) A recorder must not overwrite a known total with zero. (inferred)

## 4. List prices and keeping them current

Source: https://platform.claude.com/docs/en/about-claude/pricing (fetched, cache dated 2026-12-03). USD per million tokens.

| Model | Input | 5m cache write | 1h cache write | Cache read | Output |
| --- | --- | --- | --- | --- | --- |
| Claude Fable 5.2 | 8 | 10 | 16 | 0.20 | 40 |
| Claude Opus 5.5 | 4 | 5 | 8 | 0.20 | 20 |
| Claude Opus 5 | 5 | 6.25 | 10 | 0.50 | 25 |
| Claude Sonnet 5.5 | 2 | 2.50 | 4 | 0.10 | 10 |
| Claude Sonnet 5 | 2 | 2.50 | 4 | 0.20 | 10 |
| Claude Sonnet 4.6 | 3 | 3.75 | 6 | 0.30 | 15 |
| Claude Haiku 5.5, prompt up to 100,000 tokens | 0.10 | 0.125 | 0.20 | 0.01 | 0.50 |
| Claude Haiku 5.5, prompt over 100,000 tokens | 0.50 | 0.625 | 1 | 0.05 | 2.50 |
| Claude Haiku 4.5 | 1 | 1.25 | 2 | 0.10 | 5 |

- Cache write is 1.25x input (5 minutes) or 2x (1 hour). Cache read is 0.1x on most models, 0.05x on Opus 5.5 and Sonnet 5.5, 0.025x on Fable 5.1 and 5.2. So cache read is not a fixed ratio and must be a column, not a formula. (fetched; last clause inferred)
- Modifiers: US-only inference 1.1x on every token category; regional or multi-region endpoints on Bedrock and Vertex 10 percent over global; Batch 50 percent off; fast mode priced separately; web search is a per-request fee. Bedrock and Vertex (Google managed) have "independent regional pricing" on their own price pages. (fetched)
- "Claude 4.7 and later models ... produce approximately 30% more tokens for the same text" than Sonnet 4.6 and earlier. (fetched) Relevant if a limit is in tokens: the same limit buys less text on a newer model.
- Which model the product runs is `cfg.model`; I did not read its default.
- Keeping prices current: I found no machine-readable price source. The Models API pages (`/api/models/list`, `/retrieve`) do not mention price (read, zero matches). The Analytics cost endpoint returns amounts, not a rate card. The SDK's own table is "bundled at build time" and changes with the SDK version. (fetched) Options the docs leave (inferred): an administrator-editable rate table in our settings with the list prices above as shipped defaults; or lean on the SDK's bundled table and accept it moves when the SDK is upgraded; and in either case reconcile monthly against `analytics/cost` (`amount` vs our sum) where the organization has an Admin key. LiteLLM takes the first route with a model price map plus per-model overrides (fetched, section 5).

## 5. Bedrock, Vertex, and an organization's own gateway

### Amazon Bedrock

- Per-request usage: Converse returns `usage` with `inputTokens`, `outputTokens`, `totalTokens`, `cacheReadInputTokens`, `cacheWriteInputTokens`, `cacheDetails[].ttl`. (fetched, https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_Converse.html) Claude Code calls the Invoke API on Bedrock (fetched, https://code.claude.com/docs/en/amazon-bedrock), whose body is the Anthropic message with its own `usage` (inferred, not fetched).
- Attribution, three documented mechanisms:
  - **Model invocation logs** (off by default, CloudWatch Logs or S3): each record has `identity.arn` "captured automatically", token counts and optional `requestMetadata`. Not captured for calls on the `bedrock-mantle` endpoint. (fetched, https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html)
  - **Per-request metadata**: up to 16 key-value tags per call, header `X-Amzn-Bedrock-Request-Metadata` on InvokeModel. Lands in the logs only, "not delivered as an AWS cost allocation tag", "not enforced by Amazon Bedrock". AWS's own advice: "set request metadata in a shared client or LLM gateway". Cost from logs "is an estimate. You maintain the rate card." (fetched, https://docs.aws.amazon.com/bedrock/latest/userguide/cost-mgmt-request-metadata.html)
  - **Application inference profiles**: a taggable resource per caller; "Usage and costs for requests made ... will be tracked" and tags flow to Cost Explorer and CUR. (fetched, https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-create.html) The SDK prices an inference-profile ARN only after resolving it (`bedrock:GetInferenceProfile` or `modelOverrides`). (fetched, settings-reference)
- Budgets: ordinary AWS Budgets update "up to three times a day" and alert or run actions. "AI cost budgets" are "updated within minutes of usage" and can "block new Amazon Bedrock requests at the limit". "AI cost budgets for individual users and groups (preview) ... send alerts and don't block usage." (fetched, https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html) So Bedrock has an account-level hard stop and no per-caller hard stop.

### Vertex (Claude Models on Google Cloud, Google managed)

- A request "is nearly identical to a Messages API request"; the response's `usage` is therefore the Anthropic object (first part fetched, second inferred). https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed
- Not supported there: "Models API, Admin API, Compliance API, and Usage and Cost API". (fetched) So no Anthropic usage report at all on this route.
- Google invoices; rate limits and quotas are Google's; logging is Agent Platform's request-response logging. (fetched) Per-caller labels, budgets and whether a Google budget can stop traffic: not checked.
- The Anthropic-managed Google offering and Claude Platform on AWS are different: both serve the Analytics usage and cost endpoints with cloud credentials. (fetched, analytics page)

### An organization's own gateway

- Anthropic's description of any gateway: "Usage tracking: attribute usage by developer or team", "Cost controls: enforce budgets and rate limits in one place". "Issuing one key per developer rather than a shared key is what makes per-developer usage attribution ... work." (fetched, https://code.claude.com/docs/en/llm-gateway and `/llm-gateway-rollout`)
- Claude Code sends `x-claude-code-session-id` on every request, `x-claude-code-agent-id` for subagents, and any `ANTHROPIC_CUSTOM_HEADERS`. (fetched, https://code.claude.com/docs/en/llm-gateway-protocol) These come from the sandboxed process, so they group requests but do not prove identity. (inferred)
- **LiteLLM** (fetched, https://docs.litellm.ai/docs/proxy/users): USD `max_budget` on a virtual key, internal user, team, team member, end user ("customer") or the whole proxy; `budget_duration` such as `30s`, `30m`, `30h`, `30d`, per-model `1d` or `1mo`; separate `tpm_limit` and `rpm_limit`. Over budget returns an error (`ExceededBudget`, codes 400, 401 or 429 by scope). Spend is computed from "the model's pricing" with a reservation estimated from `max_tokens` before the call and reconciled after. Budgets need a database; without one the global budget "fails open".
- **Claude apps gateway** (fetched, https://code.claude.com/docs/en/claude-apps-gateway-spend-limits): caps by user, group or organization; `daily`, `weekly`, `monthly` on UTC boundaries; amounts in whole USD cents. Check before each `/v1/messages`, meter after each response, 429 `billing_error` with `x-should-retry: false` at the cap. Prices: override row, then list price by model ID, then an unknown-model tier of $5/$25 "so an ID the meter can't place is never free". A stream that ends without the final usage frame is billed "a floor estimate of about four characters per output token". Store outage fails open by default, `fail_closed_on_error` available. Warnings at 75 and 95 percent.
- Under an organization's own gateway the gateway's price is unknown to us and to the SDK. Tokens are the only unit both sides agree on; dollars need a rate table the administrator supplies (`modelPricing`-style). (inferred)

## 6. Units and periods in practice (evidence, not a recommendation)

| Product | Scope of limit | Unit | Period | At the limit | Source |
| --- | --- | --- | --- | --- | --- |
| Claude Enterprise spend limits | member (user > group > seat tier > org) | money, cents | monthly only, resets 00:00 UTC on the 1st | blocked; member can request more | fetched, spend-limits-api |
| Claude Console | organization, workspace | USD | calendar month | HTTP 400 or 429 | fetched, rate-limits |
| Claude Console rate limits | organization, workspace | requests and tokens per minute | minute | 429 with retry-after | fetched, rate-limits |
| Claude apps gateway | user, group, org | USD cents | daily, weekly, monthly, several at once | 429, message with reset date | fetched |
| LiteLLM | key, user, team, team member, end user | USD, plus tpm/rpm | any duration; multiple windows | error | fetched |
| AWS AI cost budgets | account (blocks); user or group (alerts only, preview) | USD | budget period | block or alert | fetched |
| GitHub budgets | enterprise, cost center, individual (Copilot AI credits) | USD | monthly | alert, or block for metered products | fetched, https://docs.github.com/en/billing/concepts/budgets-and-alerts |
| Agent SDK `maxBudgetUsd` | one `query()` call | USD estimate | the call | run ends, `error_max_budget_usd` | read |
| Agent SDK `maxTurns` | one call | model turns | the call | `error_max_turns` | read; the server sets 20 |

- Every per-person cap I found is in money, and monthly is the one period all of them offer. Tokens appear only as rates per minute, and runs or turns only as a per-call guard. (summary of the table)
- Two of the three gateways allow more than one window at once (daily under monthly). (fetched)
- Every money cap that meters itself calls its figure an estimate and tells the operator to reconcile against the provider's bill. (fetched: SDK, apps gateway, Bedrock metadata page)
- Sample was the products above, not a survey; OpenAI, Azure, Cursor and Open WebUI were not checked.

## 7. What each enforcement choice in the skeleton can rest on

All inferred from the sections above.

| Choice | Number it uses | Can the sandbox misstate it | Fresh enough to stop a run | Works on Bedrock / Vertex / own gateway |
| --- | --- | --- | --- | --- |
| Server counts from the session stream | SDK `modelUsage` / `total_cost_usd` | yes | yes, per result; per response only for input and cache tokens | yes, priced from the SDK table or `modelPricing` |
| Same, plus `maxBudgetUsd` per turn | same | yes | yes, stops itself one response after crossing | yes |
| Metering at the proxy path | `usage` in each real response | no | yes | yes if the proxy parses each wire format (Anthropic SSE, Bedrock event stream, Vertex) |
| Gateway product | gateway's own meter | no | yes | yes, by design |
| Anthropic usage report as the meter | provider's ledger | no | no (30 minutes to 24 hours), and not per person on a shared key | Anthropic API only |
| Native workspace limit per person | provider's ledger | no | provider-enforced | Anthropic API only; needs a trusted workspace selector |

A check that could combine the first and fifth rows: enforce from the stream, and compare the organization's total against the usage report grouped by `api_key_id` on a schedule, so a sandbox that under-reports shows up as a gap within the hour. That detects misstatement, it does not prevent it.

## Open questions for the planner

- Can OpenShell's proxy expose response bodies or a hook to the server? Settles whether "at the key proxy" is buildable without a second proxy. Check: OpenShell's proxy docs and the prototype notes in `docs/superpowers/research/phase-5/prototypes.md`.
- Can it add a per-sandbox request header (`anthropic-workspace-id`, or a gateway key)? Settles the workspace-per-person and gateway routes. Same check.
- Does the installed SDK emit per-response `usage` the server already receives (assistant messages carry input and cache tokens; output is a placeholder)? Check: log one real turn's stream in the prototype scripts.

# Track: model sources beyond Anthropic's own API

2026-12-25. Nothing here was run against a provider. Labels: **[src]** read in source, **[docs]** read in docs, **[run]** run here, **[inferred]**, **[not found]**.
"The binary" is the bundled `claude` of Agent SDK 0.3.334 in `node_modules`; its strings were read, minified names and all.
Doc short names: AC = platform.claude.com/docs/en, CC = code.claude.com/docs/en, AWS = docs.aws.amazon.com/bedrock/latest/userguide, MS = learn.microsoft.com/azure/foundry/foundry-models.

## 0. The short answer

- All three clouds now have an endpoint that speaks the Anthropic Messages protocol over https with server-sent events. Bedrock and Foundry also take a static key in `x-api-key`, which is exactly what the meter sends.
- What blocks both today is one check. `isOrigin` refuses an `ASSISTANT_MODEL_BASE_URL` with a path (`packages/core/src/config/assistant.ts:47-51`), and both live under `/anthropic`.
- Plan 6 smallest version: let the base URL carry a path, make the price table read Bedrock's ids, write the guide. No SDK, no signing.
- Google needs an expiring bearer token whichever way it is used. It should wait.

## 1. Answers

### 1.1 Endpoints

| | URL | Model id | SSE | count_tokens |
|---|---|---|---|---|
| Bedrock, `bedrock-mantle` | `https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages` | body, `anthropic.claude-haiku-5-5` | yes | yes, `/anthropic/v1/messages/count_tokens` |
| Bedrock, `bedrock-runtime` Messages route | `https://bedrock-runtime.{region}.amazonaws.com/anthropic/v1/messages` | body, `us.` / `global.` + `anthropic.…` | yes | not for Haiku 5.5 (model card: "Count tokens: No") |
| Bedrock, InvokeModel (old) | `/model/{id}/invoke-with-response-stream` | path | no, AWS binary event stream | other API |
| Foundry | `https://{resource}.services.ai.azure.com/anthropic/v1/messages` | body, the **deployment name** (defaults to `claude-haiku-5-5`) | yes | yes |
| Google, Anthropic managed | `https://claude.googleapis.com/v1/projects/{p}/locations/global/workspaces/{w}/invoke/v1/messages` | body, Claude API ids | yes | yes |
| Google, Google managed (Vertex) | `https://aiplatform.googleapis.com/v1/projects/{p}/locations/{l}/publishers/anthropic/models/{m}:streamRawPredict` | **path**; `anthropic_version` in the body | yes | `count-tokens:rawPredict` |

Sources **[docs]**: AC/build-with-claude/claude-in-amazon-bedrock; AWS/inference-messages-api.html, count-tokens.html, model-card-anthropic-claude-haiku-5-5.html; MS/concepts/claude-models and how-to/use-foundry-models-claude; AC/build-with-claude/claude-models-on-google-cloud/{overview,anthropic-managed,google-managed}; CC/llm-gateway-protocol.

- The two vendors disagree on `bedrock-runtime`. Anthropic's page calls it InvokeModel/Converse only. AWS's page documents the `/anthropic/v1/messages` route with `x-api-key` and `"stream": true`, and recommends it for new applications. AWS runs it, so I take AWS as right, unproven until run.
- Mantle's model table lacks Opus 5.6, Sonnet 5.6 and Fable 5.2 (AC). Runtime has them, through inference profiles.
- "Vertex" is now two products. Anthropic managed (`claude.googleapis.com`) is the Claude API behind Google sign-in, with an unchanged body. Google managed is the old rawPredict one.
- There is a fourth source nobody listed: **Claude Platform on AWS**, `https://aws-external-anthropic.{region}.api.aws/v1/messages`. Same Claude API and ids, key or SigV4, and a required `anthropic-workspace-id` header **[docs]** AC/build-with-claude/claude-platform-on-aws. The meter does not send that header.

### 1.2 Authentication

| | Static | Expiring | Signing | Pod identity without a stored secret |
|---|---|---|---|---|
| Bedrock | long-term API key in `x-api-key`. AWS: "Recommended only for exploration" | short-term key, up to 12 h or the AWS session if shorter, in `x-api-key` | SigV4 (AWS's preference) | Yes: IRSA credentials, then `@aws/bedrock-token-generator` makes the short-term key and caches it. JS package with IRSA: third-party report only |
| Foundry | resource key in `x-api-key` or `api-key` | Entra token in `Authorization: Bearer`, scope `https://ai.azure.com/.default`, typically about 1 h | none | Yes: AKS workload identity, through `@azure/identity` |
| Google, both | none; Anthropic managed "doesn't use API keys", and says do not send `x-api-key` | OAuth token in `Authorization: Bearer`, about 1 h (sample: `expires_in` 3599) | none | Yes: on GKE one GET to the metadata server with `Metadata-Flavor: Google`; it caches the token. Elsewhere `google-auth-library` |

**[docs]** as above, plus AWS/api-keys.html, MS (AKS workload identity overview), docs.cloud.google.com/compute/docs/access/authenticate-workloads.

- Foundry's Mythos models take Entra only. Not relevant to an ordinary deployment.
- Bedrock key permissions: mantle needs `bedrock-mantle:CallWithBearerToken`, `:CreateInference` and `:CountTokens`. Runtime needs `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`. An SCP can block long-term keys, so some organizations cannot use the static route.
- The meter holds one string read at start (`main.ts:76-84`, `parseAssistantKeys`). A key that expires in 12 h therefore needs a restart. Cheapest later fix, for every provider at once: re-read `ASSISTANT_MODEL_KEY_FILE` when it changes, and let the operator's sidecar or secret operator write it **[inferred]**.

### 1.3 What the meter must change

| | Bedrock (mantle, runtime) | Foundry | Google, Anthropic managed | Google managed |
|---|---|---|---|---|
| Path | prefix `/anthropic` | prefix `/anthropic` | prefix `/v1/projects/…/invoke` | rewrite, from the body's `model` and `stream` |
| Body | none | none | none | parse up to 32 MiB, drop `model`, add `anthropic_version` |
| Key header | none | none (static key) | Bearer, and no `x-api-key` | Bearer |
| Token refresh | none with a long-term key | none with a static key | yes | yes |
| Response | none for mantle | none | none | SSE, none expected |
| Errors | mantle count_tokens uses Anthropic's shape; Messages errors and runtime's route **[not found]** | gateway 401/403 bodies **[not found]** | Google returns its own 403 before Anthropic sees the request | Google's shape **[not found]** |

- Path is one line: `path: prefix + req.url` at `meter.ts:305`. The sandbox still controls only the two allowed paths, so the rule "never resolve a target as a URL" holds.
- `claude` posts to `/v1/messages?beta=true`, and the meter forwards the query. That Bedrock and Foundry accept it is **[inferred]**: neither page mentions it.
- Error shape matters little to the meter: a non-2xx is free and the body is passed on (`meter.ts:346-360`). It matters to `claude`, which reads a 400's text to retry without a rejected beta (CC/llm-gateway-protocol, "Automatic retry"). The meter forwards that body unchanged, so the recovery works through it **[inferred]**.
- Size limits below ours: Bedrock 20 MB, Google managed 30 MB (AC/api/overview). The provider's own refusal is enough.

**The BETAS list.** All of these providers take values in the `anthropic-beta` header, except InvokeModel, which takes them in the body (AC/api/beta-headers). An unknown value gets a 400 that names it.

| Value in `meter.ts:33-42` | Bedrock mantle | Foundry | Google managed | Google, Anthropic managed | Evidence |
|---|---|---|---|---|---|
| `context-management-2025-06-27` | yes | yes | yes | yes | AC/…/context-editing, Availability |
| `interleaved-thinking-2025-05-14` | yes | yes | yes | yes | AC/…/thinking/interleaved |
| `mid-conversation-tool-changes-2026-07-01` | yes | yes | yes | yes | AC/…/mid-conversation-system-messages, table |
| `thinking-display-updates-2026-08-18` | yes | yes | yes | yes | AC/…/thinking/progress-updates |
| `effort-2025-11-24` | effort itself is GA on all; that the old header is still taken is inferred | same | same | same | AC/…/effort; CC says cloud providers accept it |
| `thinking-token-count-2026-05-13` | not listed per platform | not listed | not listed | not listed | AC/…/thinking/reference/blocks; the binary sends it to clouds |
| `claude-code-20250219` | undocumented; the binary sends it to clouds | same | same | same | binary |
| `per-turn-control-2026-07-01` | **undocumented; the binary withholds it from Bedrock and Vertex** | binary treats Foundry as first party | withheld | not checked | binary; the public name for the feature is `mid-conversation-output-config-2026-07-01` |

- Read in the binary: for any provider but Anthropic, Claude Platform on AWS and Foundry, SDK-supplied betas are cut to a fixed set. That set lacks `per-turn-control` and `mid-conversation-tool-changes`. Behind our meter `claude` believes it talks to Anthropic, so it sends both to Bedrock too. **This is the likeliest first failure on Bedrock** **[inferred]**.
- Do not solve it by dropping the value in the meter: the paired body field would stay and fail with "Extra inputs are not permitted" (CC). If the run shows a failure that `claude`'s retry does not cure, set `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` in the turn's environment. In the binary that switches off the per-turn, tool-change, token-count and context-management values together, with their fields. It is a fifth variable, and the test `the process is given four variables…` and its row in `server.md` pin four.

**Google managed, other route.** `claude` can build rawPredict itself (`CLAUDE_CODE_USE_VERTEX=1`, `ANTHROPIC_VERTEX_BASE_URL`). The meter would then allow other paths, and OpenShell's key placeholder travels in `x-api-key`, which that mode may not send. Not worth following: the Anthropic managed product avoids it.

### 1.4 Usage frames, names and prices

- **Frames.** Foundry: "standard Claude API response format, including the `usage` object" (AC). Google, Anthropic managed: the response is the same as the Claude API's (AC). Mantle: "standard SSE streaming and the same request body shape" (AC); its usage fields are not spelled out. Runtime's route: AWS points to Anthropic's reference. Cache fields and `cache_creation.ephemeral_1h_input_tokens` on Bedrock: **[not found]**, a run settles it.
- **The name in the response.** No page states it for Bedrock or for a custom Foundry deployment **[not found]**. Google's samples show a plain Claude name, on old models. Until run, plan for both a bare and a prefixed name.
- **Against our table [run]**, `priceFor(name, [])` from the built core:

| Name | Row it gets |
|---|---|
| `claude-haiku-5-5`, `claude-haiku-4-5@20251001`, `claude-haiku-4-5-20251001` | its own |
| `anthropic.claude-haiku-5-5`, `us.anthropic.claude-haiku-5-5`, `us.anthropic.claude-haiku-4-5-20251001-v1:0`, a custom name | the "any other model" row, $10 in and $50 out |

  So on Bedrock, if the prefixed name comes back, Haiku 5.5 is charged at 100 times its list price and limits trip at once. It fails safe, and it is unusable until an administrator prices it.
- **Price differences.** Global rates equal Anthropic's list on all three. A named geography costs 1.1 times.

| | Global | Regional | Source |
|---|---|---|---|
| Bedrock, Haiku 5.5, us-east-1 | 0.10 / 0.50, cache 0.125, 0.20, 0.01; over 100k: 0.50 / 2.50 | 0.11 / 0.55; over 100k: 0.55 / 2.75 | AWS price list API, `AmazonBedrockFoundationModels`, published 2026-12-22 |
| Google managed, Haiku 5.5 | 0.10 / 0.50 | 0.11 / 0.55 | cloud.google.com/model-garden/partner-models/pricing |
| Foundry | Anthropic's list | US Data Zone: 1.1 times | AC/about-claude/pricing |

- **The 1.1 is invisible to us.** The meter applies it only when `usage.inference_geo` is `us` (`meter-usage.ts:64`). `inference_geo` is "not applicable" on Bedrock, Google managed and Foundry (AC/manage-claude/data-residency). A regional deployment is undercounted by about 9% unless an administrator enters the model's own price at 1.1 times. The guide must say so. That works today: an own row beats a shipped one, and once ids are read it keeps the long-prompt tier too.
- Which rate mantle bills is unclear. Anthropic's page says it offers a global endpoint. AWS's model card shows no geo or global id for mantle, which suggests in-region at 1.1. **[inferred]**

### 1.5 Does an organization's own gateway already cover it?

Yes in principle, with no code, if the gateway takes the Messages protocol at the root of a host over https, takes its key in `x-api-key`, is reachable from the server, and does the cloud's translation. Three limits:

- **No path.** A gateway mounted at `/anthropic` or behind a shared host is refused at start today. The same one-line change that opens Bedrock and Foundry opens these.
- **`x-api-key` only.** Claude Code's guide treats bearer gateways as an equal case (CC/llm-gateway-connect). Ours cannot use one.
- **Names.** A gateway that returns its alias, or a Bedrock id, falls to the $10/$50 row.

Anthropic's own Claude apps gateway fronts all three clouds with pod identity, but signs in each developer through a browser, so it does not fit a server (CC/claude-apps-gateway; `budgets.md` reached the same view). An organization that needs keyless Bedrock, Entra or Google on day one can use a gateway that takes a static key on the inside. That makes waiting on Google acceptable.

### 1.6 The skeleton's line about OpenShell's provider profiles

It no longer means anything for this product. OpenShell's provider holds the meter's key and its policy names the meter's host. The provider choice is made after the request has left the sandbox. Its profiles would not have helped either: `providers/aws-bedrock.yaml` at v0.1.14 grants no endpoint and says its AWS credentials are "declarative schema only", waiting on signing work, and `providers/google-vertex-ai.yaml` hands the sandbox a Google token path to the native endpoint, which would bypass the meter **[src]**. Delete the line.

### 1.7 Ranking and recommendation

| Rank | Provider | Work | Plan 6? |
|---|---|---|---|
| 1 | **Foundry**, static key | path prefix; guide says keep the default deployment name | Yes |
| 2 | **Bedrock**, API key, mantle endpoint | path prefix; read `anthropic.` ids in the price table; perhaps the betas switch | Yes, documented as "not run" until someone runs it |
| 3 | **Google**, Anthropic managed | path prefix, Bearer header, token source with refresh | Wait. When asked for: GKE metadata server only, about 20 lines, no dependency |
| 4 | Google managed | all of the above plus rewriting body and path | Do not build |

Wait for all: SigV4, Entra and IRSA, re-reading the key file, a bearer switch, Claude Platform on AWS (one extra header, so cheap when asked for).

Smallest version of rank 1 and 2 together: about ten lines of code, their tests, and one guide section.

## 2. What in our repo must change

- `packages/core/src/config/assistant.ts:46-51`: `isOrigin` accepts a path, still https, no query, no hash, no credentials in the URL (today `https://user:pw@host/` passes; refuse it while there). Reject `..`; `new URL` normalizes it, so compare after parsing.
- `packages/core/src/config/assistant.test.ts:113-124`: "the model base URL is still an https origin" expects `/v1` to be refused. Rewrite. A base URL ending in `/v1` is a likely mistake (it would give `/v1/v1/messages`), so keep refusing that ending with a clear error.
- `apps/server/src/assistant/meter.ts:157, 305`: prefix from `upstream.pathname` without its trailing slash. Test in `meter.test.ts`: a prefixed upstream receives `/anthropic/v1/messages?beta=true`, and any other path is still 404.
- `packages/core/src/budget/prices.ts:97`: `matches` first strips `^([a-z-]+\.)?anthropic\.` and a trailing `-v<n>` or `-v<n>:<n>` from both names. Exact match first, so an administrator's own Bedrock row still wins. This also gives those rows the long tier. Tests: the four names in 1.4.
- `packages/core/src/notice/notice.ts:18-20`: uses `.host` only, so the notice still names the right host. No change.
- `deploy/README.md:484` ("no path or query"), `deploy/ASSISTANT.md` (new): one table with base URL, model id, key and price note for Foundry and Bedrock.
- Only if the run demands it: `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` in `turn.ts`, its test and the row in `server.md`.

## 3. Facts in the skeleton or spec that are now wrong

- Skeleton, "To research": "through OpenShell's provider profiles. Its docs give Vertex its own rules." Moot since the meter (1.6).
- Skeleton, "What plan 5 leaves": "Google Cloud lists the plain `claude-haiku-5-5`, which matches" is right, and older ids with `@` match too **[run]**.
- Same bullet: an own price under a Bedrock id has no long tier. True today, fixed by the `matches` change.
- "Vertex" should read "Google Cloud", with the two products named.
- `meter.ts:28-32` calls BETAS what the pinned `claude` sends. True for a first-party upstream. It is not a list every provider accepts.

## 4. What only a run can settle

### 4.1 One real answer against Anthropic's own API

What it must check:

1. The log has no `anthropic-beta values not forwarded`, no `an answer carried no usage`, no `usage row not written`.
2. Every upstream status is 200. A 400 followed by a 200 means `claude` quietly dropped a beta or field: that is a failure of the list or the headers, though the person sees a good answer.
3. `message_start` and `message_delta` carry the fields `meter-usage.ts` reads, with the expected types: `input_tokens`, `output_tokens`, both cache counts, `cache_creation.ephemeral_1h_input_tokens`, `speed`, `inference_geo`. Record the literal `inference_geo` and `speed`.
4. The last `message_delta` is cumulative, and its counts equal the `app.assistant_usage` row, with `estimated` false.
5. `message.model` matches a shipped row and not the "" row.
6. A prompt that calls one note tool, so there are two model requests, a cache write and then a cache read, and tool blocks under the beta set.
7. The forwarded header names are enough (no 400 about a missing header), and no response header `claude` needs is dropped.
8. Next day: the Console's cost for that key equals the rows' sum. This is the only check of the bill.

How, with the least spend:

- The owner makes a Console workspace with a spend limit of $1 and a key in it, and puts the key in a file. Nobody pastes it into a chat. A Console key, not a subscription login (owner decision, 2026-12-04).
- One throwaway script outside the test suite, so no CI switch is needed. It reuses the kit: PGlite `deps`, `localSandbox`, `createMeter` with `modelKey` from the file, and `runTurn`. Its upstream is a 30-line recorder on 127.0.0.1 that forwards to `https://api.anthropic.com` and saves the status, header **names** and response bytes, never the key. `createMeter` accepts an http upstream (`meter.ts:158`).
- Runs: (a) a wrong key, for the 401 path, free. (b) Haiku 5.5, "List my notes, then say how many." (c) the same on the model the deployment will default to, because which betas `claude` sends depends on the model: `per-turn-control` is gated on model capability in the binary, so Haiku alone may not exercise the whole list. Compare the union of values sent with BETAS and say which were never tried.
- Cost, **estimated, not measured**: at 20,000 prompt tokens a request and two requests, (b) is under one cent and (c) on Opus 5.5 about 20 cents at worst. The $1 limit is the guard.
- OpenShell is not needed. That the key stays out of the sandbox is already tested with the fake.

### 4.2 The clouds

- **Foundry:** the same script with `https://{resource}.services.ai.azure.com/anthropic`, after the prefix change. Settles: `?beta=true`, all eight betas, `message.model` for a default and for a custom deployment name.
- **Bedrock:** the same with mantle and `ASSISTANT_MODEL=anthropic.claude-haiku-5-5`, then once with an Opus model for the two betas the binary withholds. Settles: `message.model`, cache fields, the 400 text, whether `claude`'s retry cures it. One extra call on `bedrock-runtime` with `global.anthropic.claude-haiku-5-5` tells which endpoint to recommend.
- Each is under 20 cents by the same estimate and needs an account the owner has. Without one, ship the code and label the guide's section "not run".

## 5. Decisions that are the owner's

1. **Which clouds plan 6 claims.** (a) Foundry and Bedrock by key, Google later; (b) all three; (c) none, only "your own gateway". Recommend (a): both ride on one small change that own gateways need anyway, and Google alone brings token refresh.
2. **Ship a cloud no one has run?** (a) ship with "not run" in the guide; (b) hold until an account is available. Recommend (a): `deploy/README.md` already labels claims that way, and the change is off unless the URL is set.
3. **Long-lived Bedrock keys.** AWS says long-term keys are for exploration only. (a) document the static key with that warning and point stricter organizations to a gateway; (b) build short-term keys first, which adds an AWS dependency. Recommend (a).
4. **A real Console key with a $1 limit** for 4.1. Recommend yes, before the guide is written. It is the only thing that proves the meter counts right.

## 6. What I did not check

- No provider was called. Every "accepts" in 1.3 is a doc or binary reading.
- The provider SDKs' source for how they send `?beta=true` or read errors.
- Government clouds, provisioned throughput, private links, data-retention terms per cloud.
- Whether `claude` treats `anthropic.claude-haiku-5-5` as the known model behind a custom base URL. Its default features may differ from the bare name's.
- Prices beyond Haiku 5.5 on Bedrock, and Opus 5.5, Sonnet 5.6 and Haiku 5.5 on Google's page. Google's page contradicts itself on a few batch and cache figures.
- Side requests: `turns` tests see exactly 20 model requests for 20 turns, so none are expected, but a side request naming a bare Haiku id would fail on Bedrock.

# Track: decisions 3, 4 and 7 (off by default, the sandbox image, the clouds)

2026-12-25, code at `e6d9e7b`. No provider was called, no image built, no container started.
Labels: **[src]** read in source, **[docs]** read in docs today, **[run]** run here, **[inferred]**, **[not found]**.
"The probe" is the Agent SDK's bundled `claude` 2.1.334 on this Mac against a fake model on localhost, with other network addresses blocked. "Prototype" is a throwaway script, not a change here.
Short names: CC = code.claude.com/docs/en, AC = platform.claude.com/docs/en, AWS = docs.aws.amazon.com/bedrock/latest/userguide, MS = learn.microsoft.com/azure/foundry/foundry-models.
Licence points are readings, not legal advice.

## 1. Decision 3: what "off" means
One variable decides. With `ASSISTANT_OPENSHELL_URL` unset or empty the assistant is off, and no other `ASSISTANT_*` value is checked (`packages/core/src/config/assistant.ts:113-116, 173-176`) **[src] [run]**.

- **Server.** No pool, no meter, no second port (`apps/server/src/main.ts:73-92, 132-138`). The assistant, usage and skills routes answer 404 (`routes/assistant.ts:76-81`, `usage.ts:41-46`, `skills.ts:75-78`). Each has a test **[src]**.
- **Web.** The page asks `GET /api/assistant`. A 404 becomes `null`, and Assistant, Usage and Skills are absent (`apps/web/src/assistant/useAssistant.ts:22-35`; tests at `apps/web/e2e/assistant.spec.ts:2099-2129`) **[src]**.
- **Chart.** The default render holds no `ASSISTANT_` text **[run]**.
- **Compose.** `deploy/compose.yaml` passes no `ASSISTANT_*` variable, so it is always off. Setting one in compose's environment file does nothing and says nothing **[src]**.

### Half-on states
The chart has two switches that do not know about each other: `assistant.meter.enabled` and `env.ASSISTANT_OPENSHELL_URL`. The deployment has one replica and `strategy: Recreate` (`deploy/chart/templates/deployment.yaml:10-12`) **[src]**. So a server that refuses to start takes the whole site down, not only the assistant **[inferred]**.

| State | Render | Server | A person sees | Should |
|---|---|---|---|---|
| Meter on, gateway address absent or empty | passes **[run]** | starts, off. The model key is mounted, and a Service port and a policy rule lead to nothing | no Assistant entry | fail the render |
| Gateway address, meter off | passes **[run]** | refuses to start: both keys missing **[run]** | the site is down | fail the render |
| Both on, no image, model or meter URL | passes **[run]** | refuses to start and names all three **[run]** | the site is down | fail the render, keep the start check |
| `secrets.assistant` set, meter off | passes, Secret not mounted **[run]** | off | no entry | fail the render |
| Plain `ASSISTANT_*` settings, no gateway | passes **[run]** | off, silent | no entry | fail the render. The server stays silent: a test pins it (`assistant.test.ts:20`) |
| Both on, no client certificate for the gateway | passes; the chart has no value for it | config accepted **[run]** | "The assistant could not start. Try again in a minute." (`copy.ts:208`) **[inferred]** | fail the render once plan 6a adds the value |
| Wrong meter host, or a wrong model name | passes | starts, no check | "The assistant could not finish this answer. Try again." (`copy.ts:207`) **[inferred]** | only a port that differs from `assistant.meter.port` can be caught |
| Meter on, `networkPolicy.enabled=false` | passes **[run]** | on | works | allow. The key and the turn token still guard it |
| Outside the chart: meter on its default `127.0.0.1`, sandboxes elsewhere | n/a | starts healthy | every question fails **[inferred]** | say it in the guide |

Smallest change: `aios.meter.required` (`deploy/chart/templates/_helpers.tpl:99-114`) also fails when only one switch is set, when assistant values are set with both off, and when the three settings are missing with both on. `deploy/chart/check.mjs` changes too: its `meter` values (line 102) set no gateway, and line 794 sets `env.ASSISTANT_MODEL` alone.
Opportunity: the chart knows its Service name and port, so it could supply `ASSISTANT_METER_URL` when it is unset.

## 2. Decision 4: the sandbox image
### What the terms say
| Source | Says |
|---|---|
| `LICENSE.md` in `@anthropic-ai/claude-code` 2.1.334 and in Agent SDK 0.3.334 **[src, from npm]** | All rights reserved. Use follows the legal page below. It states no right to redistribute |
| Both `package.json` files **[src]** | The licence field points to the README, which for Claude Code points to the Commercial Terms |
| CC/legal-and-compliance, "Can customers offer Claude Code in their products?" **[docs]** | Preinstalling or running it in a product, hosted sandboxes included, needs agreement to the Commercial Terms and two conditions. First: "Claude Code must be installed and run as published by Anthropic", with no sign-in method removed or restricted. Second: no paying for or reselling end users' usage |
| Same page, "Authentication and credential use" **[docs]** | An organization may put its own key in a secrets manager or machine image for its own authorized users, if the key's owner is billed and nothing is resold |
| anthropic.com/legal/commercial-terms, A.1 and D.4 **[docs]** | Customers may power products for their own users. No reselling, duplicating or reverse engineering of the Services. The page never mentions Claude Code, distribution or containers. Neither do the Service Specific Terms |
| CC/agent-sdk/overview, "License and terms" **[docs]** | The Commercial Terms, also inside products offered to others |
| CC/sandbox-environments **[docs]** | Any container image may run it, and an organization may hand it out through its own approved image |

- **Allowed:** an organization builds the image and runs it for its own members.
- **Allowed with conditions:** a product with Claude Code preinstalled.
- **Silent [not found]:** a public registry image that anyone may pull without agreeing to any terms, and whether its publisher is a "customer".
- **My reading:** preinstalling is not the obstacle. Anonymous public redistribution of an all-rights-reserved binary is, and only Anthropic can settle it.

**What Anthropic does itself** **[docs, src]**. It ships recipes. Its dev container example is a Dockerfile (github.com/anthropics/claude-code, `.devcontainer/Dockerfile`). Its public package `ghcr.io/anthropics/devcontainer-features/claude-code` is a script that runs `npm install -g` at build time (github.com/anthropics/devcontainer-features, `src/claude-code/install.sh`). Its gateway guide tells operators to build their own image around the binary (CC/claude-apps-gateway-deploy, "Container image"). I found no image of theirs described as holding Claude Code.

### Designs that do not need the answer
| Design | Operator's effort | Supply chain | Our CI |
|---|---|---|---|
| **A. Publish only the Dockerfile** | One build and push to a registry their nodes can pull from | The binary comes straight from npm. Their digest, no attestation from us | Nothing new. It already builds on amd64 (`ci.yml:157`) |
| B. Public base without Claude Code, plus a two-line Dockerfile | The same build and registry | One more image to trust, and our attestation misses the part that matters | A whole release job |
| C. Install from npm when a sandbox starts | None | Every sandbox needs npm egress and fetches about 400 MB. The path in the profile's `binaries` may change | New tests, slower first answer |
| D. A workflow the organization copies to its own repository | Least after setup, if it uses GitHub | As A, with its own attestation | One file to keep right |

A is enough. B saves no step. C weakens the egress rule that makes the sandbox worth having. D can come later.

### Architectures, signing, versions
- **arm64 should work, and CI does not prove it.** The pinned base index holds both architectures **[run]**. Claude Code 2.1.334 has glibc packages for both, and its installer picks by machine **[src]**. The Dockerfile names no architecture, and the binary path is the same. CI builds amd64 only.
- Unlike the server image, this one has `RUN` lines in its final stage, so a cross build needs QEMU or a native runner. GitHub offers `ubuntu-24.04-arm` **[docs]**.
- **`server-release.yml` makes one build-provenance attestation**, for the server image's digest, and pushes it to the registry (lines 271-277). The chart has none (line 284). There is no separate signing step and no SBOM step **[src]**.
- **An image job would reuse** `check`, QEMU, buildx, login, the registry check, the "this workflow attested it" check, and the attestation. Make it its own job: the "both are published already" step counts exactly two artifacts.
- **Versions agree today, and nothing tests it.** The SDK's `package.json` has `claudeCodeVersion` 2.1.334, and `deploy/assistant/Dockerfile:6` installs 2.1.334 **[src]**. Bumping the SDK alone would pass. One test that reads both files is enough.
- **Builds are not reproducible.** `apt-get` is unpinned. `ASSISTANT_IMAGE` accepts a digest, and the guide should advise one.

## 3. Decision 7: Bedrock and Foundry
### Endpoints today **[docs]**
| | Bedrock `bedrock-runtime` | Bedrock `bedrock-mantle` | Foundry |
|---|---|---|---|
| Our base URL | `https://bedrock-runtime.{region}.amazonaws.com/anthropic` | `https://bedrock-mantle.{region}.api.aws/anthropic` | `https://{resource}.services.ai.azure.com/anthropic` |
| Key in `x-api-key` | yes (AWS/inference-messages-api.html) | yes (same page; AC/build-with-claude/claude-in-amazon-bedrock) | yes (AC/build-with-claude/claude-in-microsoft-foundry; MS/how-to/use-foundry-models-claude) |
| Haiku 5.5 | `global.` or `us.` + `anthropic.claude-haiku-5-5` | `anthropic.claude-haiku-5-5` | `claude-haiku-5-5` |
| Opus 5.6, Sonnet 5.6 | `global.` or `us.` + `anthropic.claude-opus-5-6`, `anthropic.claude-sonnet-5-6` | **not offered**; 5.5 is the newest | `claude-opus-5-6`, `claude-sonnet-5-6` |
| `count_tokens` | no for these three (AWS model cards) | yes | yes |

- **The vendors disagree about `bedrock-runtime`.** AWS documents the Messages route there and recommends that endpoint for new applications. Anthropic's page (AC/build-with-claude/claude-on-amazon-bedrock-legacy) describes only InvokeModel and Converse. AWS runs it, so I follow AWS **[inferred]**.
- A bare `anthropic.` id fails with a 400 on `bedrock-runtime` in most regions. Other prefixes are `eu`, `jp`, `au`, `ca` and `in`, by model.
- **The model name in the response: [not found]** for Bedrock and for a custom Foundry deployment.
- **`?beta=true`: [not found]** in the cloud pages. `claude` always sends it **[run]** (also CC/llm-gateway-protocol).
- **Long-lived keys.** AWS says they are for exploration only and that production should use short-term keys, which last at most 12 hours (AWS/api-keys.html). An organization's policy can block them (AWS/api-keys-permissions.html).

### Beta values
- `claude` sends the same values and body fields for a Bedrock id as for the bare id **[run]**. Pages list most of them for both clouds, not all.
- **`per-turn-control-2026-07-01` goes out for Haiku 5.5 and not for Opus 5.6 [run].** I found it in no public page. Per-message effort is documented as `mid-conversation-output-config-2026-07-01` (AC/build-with-claude/effort-per-message).
- When the fake refused that value by name with a 400, `claude` retried without it and answered **[run]**. A refusal then costs one free request, probably once a turn **[inferred]**. A cloud's own wording may differ.
- `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` cuts the list to three values and drops `context_management` **[run]**. It stays the fallback.

### The base URL
`isOrigin` (`assistant.ts:47-51`) wants the path to be `/`, and the meter sends `path: req.url` (`meter.ts:305`) **[src]**. Smallest correct change:

1. A check for the model's base URL: `https`, no credentials, query or hash, and no path segment `v1`. Leave `isMeterUrl` alone.
2. In the meter: `path: upstream.pathname.replace(/\/+$/, "") + req.url`. The sandbox still controls only the two allowed paths.

| Input | Today **[run]** | After **[run, prototype]** |
|---|---|---|
| `https://h/anthropic`, with or without trailing slashes | refused | prefix `/anthropic` |
| `https://h/anthropic/v1`, `https://h/anthropic/v1/messages` | refused | refused. Say to stop before `/v1` |
| `https://user:pw@h/` | **accepted**, credentials silently ignored | refused |
| `https://h/a/../anthropic` | refused | `/anthropic`: `new URL` resolves it. Only the operator writes this value, so it needs no check |
| `?a=1`, `#x`, `http://` | refused | refused |

The `/v1/messages` row matters most. Foundry's portal shows a target URI that ends there, and AWS's table prints mantle's base URL that way. Rewrite the test at `assistant.test.ts:111`. The personal-notes notice uses only the host, so it does not change.

### Prices
Add no rows. Change the lookup in `priceFor` (`packages/core/src/budget/prices.ts:112-123`):

```ts
/** A Bedrock id's plain name: no `us.anthropic.` before it and no `-v1:0` after it. */
const bare = (m: string) =>
  m.replace(/^(?:[a-z-]+\.)?anthropic\./, "").replace(/-v\d+(?::\d+)?$/, "");
```

In each list, look for the served name first, then `bare(model)`. For an own row, find its shipped row by `bare(hit.model)`, so a row under a Bedrock id keeps the long-prompt tier.

| Served name | Today **[run]** | After **[run, prototype]** |
|---|---|---|
| `anthropic.`, `us.anthropic.` or `global.anthropic.` + a shipped name | $10 / $50 row | its own row |
| `anthropic.claude-haiku-4-5-20251001-v1:0`, `global.anthropic.claude-opus-4-6-v1` | $10 / $50 row | its own row |
| An inference profile's ARN, a custom Foundry deployment name | $10 / $50 row | the same, until an administrator sets a price |

- `prices.test.ts:67` pins `anthropic.claude-sonnet-5-5` to the $10 / $50 row on purpose. It changes.
- **The 1.1 gap.** AWS's price list of 2026-12-22 for us-east-1 has regional rates of $0.11 / $0.55 (Haiku 5.5), $4.40 / $22 (Opus 5.6) and $2.20 / $11 (Sonnet 5.6). Its global rates equal our rows **[run]**. Foundry's US Data Zone is 1.1 times too (AC/about-claude/pricing). The meter cannot see either, so it undercounts by about 9%.
- **One rule for the guide:** for regional inference, set an own price on the plain name, such as `claude-haiku-5-5`, at 1.1 times. After the change it covers both forms of the name and keeps the long tier **[run, prototype]**.
- **Foundry:** keep the default deployment name. A custom one has no long tier even with an own price.
- **The configuration check** takes any non-empty `ASSISTANT_MODEL` (`assistant.ts:79`). Every id above passes, and so does `typo` **[run]**. Add no list, because deployment names are free text.

**"Not run" in the guide:** both cloud sections. Name these: `?beta=true` and the beta list, the returned model name, the cache fields in `usage`, the wording of a 400, the `bedrock-runtime` Messages route, and any comparison with a bill.

## 4. Errors in the record, and new risks
- `deployment.md`, question 1 for Anthropic, says neither page speaks to it. The legal page covers preinstalling, with conditions. Only public redistribution is open.
- **Not publishing does not settle questions 2 and 3.** Those conditions also reach the organization that runs the image. Ask them anyway.
- `deployment-model-sources.md` ranks mantle first and tests `per-turn-control` with Opus. Mantle has no Opus 5.6 or Sonnet 5.6, and Opus 5.6 does not send that value. Test with Haiku 5.5.
- The same report strips both names in `matches`. With own rows for `us.` and `global.`, the first would win for both. Exact name first avoids that.
- **New: publishing cannot be undone.** GitHub does not let a public package become private again (docs.github.com, "Configuring a package's access control and visibility").
- **New: data location.** Opus 5.6 on Foundry runs only on Anthropic's infrastructure and needs 30-day retention unless the customer qualifies for an exception (AC/build-with-claude/claude-in-microsoft-foundry). Sonnet 5.6 and Haiku 5.5 can be hosted on Azure.
- **New: a key that expires stops the assistant.** The server reads it once. Changing it needs a restart, which locks every personal space and ends conversations **[src, inferred]**.
- **New: the pinned Claude Code is 20 published versions old [run].** A fix reaches an organization only when it rebuilds.

## 5. Recommendations
- **Decision 3: off by default, and the chart refuses every half-on state it can see.** What would change it: nothing found. One switch in place of two would be cleaner if 6a reworks those values.
- **Decision 4: publish no image in 6a.** Ship the Dockerfile and a tested build step, an arm64 build in CI, and a test that the two versions agree. What would change it: Anthropic's written yes to public redistribution. Then add one job to `server-release.yml`.
- **Decision 7: claim Foundry and Bedrock by static key, labelled "not run".** For Bedrock name `bedrock-runtime` with `global.` ids first, mantle second. Repeat AWS's warning. What would change it: a run in which the runtime route or `?beta=true` is refused, or a customer who may not use long-term keys. That customer uses its own gateway.

**Not checked:** any provider's real answer, an arm64 build, Anthropic's container packages beyond their names, government clouds, and AWS prices outside us-east-1.

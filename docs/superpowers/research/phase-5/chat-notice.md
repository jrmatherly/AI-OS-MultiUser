# Phase 5, plan 3 (chat): what the notice names

Research of 2026-12-04, copied as its author wrote it. The lead session opened `turn.ts:173-180`, `deploy/README.md:467` and `deploy/assistant/profile.yaml` to confirm that the server knows the host it sends text to. The cloud vendors' pages and the legal sources were read by a research agent and not opened again. The owner decided on 2026-12-04: the notice shows the host and one line the administrator writes.

---

## What the assistant's notice should name: research

Written 2026-12-04, against `main` at `174dd37`. Read-only: no repo file was changed and no test suite was run.

**Goal.** The owner must decide what the notice names when the assistant is about to read a person's personal notes. The settled decisions stand: a person is told their text goes "to the model's endpoint, which may keep it, and to a gateway the organization runs if one is set", and "a changed model endpoint or gateway asks the person again". This report is about how to honour them.

**How each line is known.** "Read" means I opened the file or page today. "Agent" means a research agent I started read the page today and I did not open it myself. "Inferred" means reasoned from what was read. Nothing here was run against a live gateway or a live model.

### The short answer

The plan's premise is half right. The server does know the endpoint's host: it is the host of `ASSISTANT_MODEL_BASE_URL`, or `api.anthropic.com` when that is unset. What the server cannot know is who holds the text behind that host and for how long. That depends on the operator's contract and on which model is called, and no API reports it. So the notice should show the host the server knows, and a line the administrator must write that names the operator. The record should keep the text the person was shown.

### Options against the criteria

| Option | Truthful | Specific enough to act on | Survives a config change | Build size | Burden on the administrator | Risk of going stale |
|---|---|---|---|---|---|---|
| 1. As drafted: model id, plus gateway host when set | Yes, but thin | No. A model id names no company, place or period | Yes, by hash | None beyond the plan | None | Low. It says little, so little can be wrong |
| 2. Required administrator line naming the operator | As true as the administrator | Yes | Only if the administrator edits the line. A server-known host change still asks again by hash | Small: one setting, one refusal, one sentence, one test | One line, once | Medium. The line can outlive a provider change the server cannot see |
| 3. Derive from the OpenShell provider profile | Yes for the host. The profile's `display_name` is whatever the profile's author typed | Host only. Same gap as option 1 for an organization's gateway | Not by itself: the profile can change with no server restart | Medium: two raw calls, a fake, error paths, a poll or a per-turn check | None | Low for the host. It still cannot see behind it |
| 4. Fixed table by provider type | Wrong for Foundry and Google, which each have two hosting modes with different recipients | Partly | Table is code, so it changes only with a release | Medium, and a table to maintain | None | High. Vendor terms and names moved during 2026 |
| 5. Administrator writes the whole body | As true as the administrator | Depends on the writer | No. The server cannot tie the text to its settings unless it also hashes them | Small | High: a blank page | High, and the product's own fixed promises can be dropped |
| 6. **1 + 2, with the shown text stored** (recommended) | Server facts are checked, the operator line is the administrator's | Yes | Yes: hash what is shown and what is configured | Small | One required line, one optional | Medium, bounded: the host and model lines cannot go stale |

### A. What the server can know today

1. **The settings.** `ASSISTANT_PROVIDER` is a provider's name and defaults to `model`. `ASSISTANT_MODEL` is required. `ASSISTANT_MODEL_BASE_URL` is optional and must be an `https` origin. (Read: `packages/core/src/config/assistant.ts:42-49`, `:31-36`.)
2. **How the model process is told.** The sandboxed `claude` gets three variables: `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, and `ANTHROPIC_BASE_URL` only when the base URL is set. The model id is passed as `model: cfg.model`. (Read: `apps/server/src/assistant/turn.ts:173-180`, `:353`.)
3. **Where the host is decided.** In two places that must agree for a turn to work.
   - `claude` picks the host: `ANTHROPIC_BASE_URL`, or its default, Anthropic's API. `deploy/README.md:467` already says "Unset means Anthropic's API". (Read.)
   - The OpenShell provider profile allows it: the proxy puts the key on requests to the profile's `endpoints` host and to no other. The shipped profile names `api.anthropic.com:443`. (Read: `deploy/assistant/profile.yaml`, and `deploy/README.md:502`, "With `ASSISTANT_MODEL_BASE_URL` set, the profile must name that host".)
   - So with the base URL unset, the host is `api.anthropic.com`. The plan's sentence "It does not know the endpoint's host otherwise" is wrong for today's code. (Inferred from the three reads above.)
4. **Bedrock, Vertex and Foundry are not reachable today.** `claude` needs `CLAUDE_CODE_USE_BEDROCK` and its siblings to call them (read: the local docs cache, `claude-code__env-vars.md:442`), and the server passes none. `deploy/README.md:457` calls them "a later plan". When that plan arrives the server itself will set the provider switch and the region, so it will know them. (Inferred.)
5. **One way the host could differ from what the server believes.** The sandbox image or a provider could set `ANTHROPIC_BASE_URL` or a provider switch in the process's environment. The shipped `deploy/assistant/Dockerfile` sets none (read: its only `claude` line is the install). Whether an exec inherits image `ENV` under OpenShell was not checked. The server could close this by always passing `ANTHROPIC_BASE_URL` explicitly. That is a hardening idea, not a finding.
6. **Can the server ask the gateway? Yes, in two raw calls.** The curated SDK has no helper ("Provider CRUD and profile helpers remain planned", read: SDK `README.md:291`). The raw client has both:
   - `client.raw.getProvider({ workspaceScope: { selection: { case: "workspace", value: "default" } }, name: cfg.provider })` returns `provider.type`, the id of the profile it was made from, and `provider.profileWorkspace`. (Read: `dist/gen/datamodel_pb.d.ts:216-272`, `openshell_pb.d.ts:3484-3495`.)
   - `client.raw.getProviderProfile({ id: provider.type })` returns `profile.endpoints[]` with `host` and `port`, and `profile.displayName`. (Read: `openshell_pb.d.ts:4520-4594`, `sandbox_pb.d.ts:322-344`.)
   - The key is never returned: every credential value comes back as the word `REDACTED`. (Read: OpenShell `v0.1.11`, `crates/openshell-server/src/grpc/provider.rs:54-70`, `:319-334`, `:3015-3037`, fetched from GitHub today.)
   - Both calls need workspace role `User` or higher (read: the same file, `:3024`, `:3172`). Whether the server's client certificate holds that role was not run.
7. **What that answer is worth.**
   - `host` may be a glob such as `*.example.com` (read: `sandbox_pb.d.ts:324-327`), and a profile may list several endpoints.
   - `displayName` is free text typed by whoever wrote the profile. Ours says "Anthropic".
   - It tells the server nothing the base URL does not, in a deployment that works. Its real use is a cross-check: a profile whose host differs from the configured one.
8. **It can change with no server restart.** A profile update "applies to provider instances of that type on their next sandbox config sync" (read: OpenShell `docs/how-it-works/providers/overview.mdx:339-342`). A provider can also be updated, or deleted and made again under the same name with another type. So a derived destination would have to be read again, per sandbox start or on a timer, to honour "a change asks again".
9. **The OpenShell gateway sees everything.** It holds the key and puts it in the `x-api-key` header, which it can only do by reading the request (read: `profile.yaml` header; `sandbox_pb.d.ts:346` says TLS is terminated by default). `deploy/README.md:519` already says whoever controls it "holds the credential and the conversations". The organization runs it (`deploy/README.md:457`).

### B. The providers, as of December 2026

Anthropic's own platform was read in the local docs cache (`~/.claude-code-docs/cache/docs__en__manage-claude__api-and-data-retention.md`, fetched 2026-12-03). The three clouds were read by an agent today from the vendors' pages.

| | Who runs the model and holds the text | Default retention | Zero retention | Training |
|---|---|---|---|---|
| **Anthropic API** | Anthropic | Prompts and outputs "not retained by default". Covered Models keep 30 days (lines 20, 149). Flagged content up to 2 years, even under ZDR (line 262) | Legacy ZDR by arrangement, per organization. Not for Covered Models unless Anthropic authorizes it (line 45). EFS ZDR is a separate arrangement (line 9) | Never without express permission (line 19) |
| **Amazon Bedrock** | AWS, in its own accounts. "Model providers don't have any access" (agent: AWS `data-protection.html`) | None for models before Fable 5. Fable 5.x: AWS keeps all traffic up to 30 days and may review it. Not shared with Anthropic (agent: `data-retention.html`, `abuse-detection.html`) | Per account and per model through the AWS account team. EFS customers through at least 2027-06-30 | Not used (agent: Bedrock FAQ) |
| **Google (Vertex AI, now "Gemini Enterprise Agent Platform")** | Two routes. Google-managed: Google. Anthropic-managed: Anthropic's own systems, "may route outside Google Cloud" | Opus, Sonnet, Haiku: none. Fable and Mythos: up to 30 days, and the customer must enable sharing with Anthropic (agent: Google ZDR and abuse-monitoring pages, updated 2026-12-04) | Through Anthropic's EFS program. A direct-API ZDR does not carry over | Not without permission |
| **Microsoft Foundry** | Two options. "Hosted on Azure": stays in Azure. "Hosted on Anthropic infrastructure": goes to Anthropic. In both, Anthropic is the operator and an independent processor. Fable and Mythos are Anthropic-hosted only (agent: Microsoft Learn `claude-models/data-privacy` and hosting comparison) | Governed by Anthropic's terms. Microsoft states no period | Not on Microsoft's pages | Not on Microsoft's pages |

**The repo's claim checks out.** `leak-rules.md:62` says Fable and Mythos 5.x are Covered Models with 30-day retention wherever offered. I read the three cited lines in the cache: 20, 45 and 161 say that. Line 161 adds that on Bedrock and Google the retained data stays with the cloud provider. One nuance for `deploy/README.md:476`: it is "up to 30 days" on Bedrock and Google, and a 30-day minimum by default in Anthropic's support article (agent).

**Is "which may keep it" accurate and enough?**
- Accurate: yes, on every route. Even a zero-retention arrangement leaves flagged content kept for up to 2 years on Anthropic's platform.
- Enough: it is the floor, not the detail. The true period runs from none to 30 days to 2 years, and it turns on three things the notice does not show: the route, the model family, and the organization's own arrangement.

**Does the model id tell a person who holds their text?** No.
- The same id reaches Anthropic directly, AWS on Bedrock, Google or Anthropic on Google's platform, and Azure or Anthropic on Foundry. Five different holders.
- Behind an organization's gateway, the id may be an alias the gateway maps to anything.
- The id does carry one true fact: a Fable or Mythos id means about 30 days at the provider. A person cannot be expected to know that.
- Region matters too. Bedrock's global profiles and Google's global endpoint can serve from any region.

### C. What a careful notice names

Not legal advice. This is what the sources say.

- **Law.** GDPR Article 13(1)(e) and 14(1)(e) require "the recipients or categories of recipients", and 13(1)(f) requires third-country transfers and their safeguards (agent: gdpr-info.eu, an unofficial mirror).
- **Law.** In C-154/21 the Court held that Article 15(1)(c) gives a person the right to the actual identity of recipients, unless they cannot be identified or the request is manifestly unfounded or excessive. The ruling is about an access request under Article 15. It does not decide the choice in an Article 13 or 14 notice (agent: EUR-Lex, read in full). So the brief's framing needs one correction: the case does not require a notice to name recipients. It means the organization must be able to name them when asked.
- **Regulator guidance.** WP260 rev.01, endorsed by the EDPB, says a notice should give what is "most meaningful", which will generally be named recipients. Processors count as recipients. Categories, if used, should be as specific as possible, with location. Adding a recipient or a third-country transfer is a fundamental change that should be notified in advance (agent: the Commission's copy, annex and paragraph 30).
- **Law.** EU AI Act Article 50(1), applying since 2026-08-02, has providers tell people they are interacting with an AI system unless it is obvious. The 2026 Digital Omnibus (Regulation 2026/1744) did not move that date. It moved the high-risk duties, including Article 26(7) on informing workers, to 2027-12-02 (agent: EUR-Lex for the Omnibus, an unofficial mirror for Articles 26 and 50).
- **Inferred.** A notes assistant that drafts and answers for its own user is not in Annex III. It would come close if its output were used to evaluate workers.
- **Vendor practice** (agent, each vendor's own page):
  - Microsoft 365 Copilot, Glean and Atlassian Rovo name the company (Anthropic, OpenAI, Google). Slack and the current Notion page do not.
  - All five say whether providers train on the data.
  - Retention is stated as "zero", as a period (Atlassian keeps 30 days itself, Notion "up to 30 days" on lower plans), or as an exception for one model. Glean singles out Claude Fable as its only model with limited retention.
  - None lets the administrator rewrite the wording. Administrators choose which models or providers are on.
- **Inferred: what a careful notice names.** The company that receives the text. Where, when it leaves the organization's region. Whether and how long it is kept. That it is not used for training, when that is true. And the organization keeps what each person was shown, so it can answer an access request.

The deployer is the controller here, and the product is self-hosted. The product cannot know the deployer's contract. What it can do is make the deployer state the recipient, show it, and keep the record.

### D. The options

**1. As drafted.** Model id, and the base URL's host when set.
- Costs nothing beyond the plan.
- Tells the person a model name they cannot act on, and withholds a host the server knows (`api.anthropic.com`).
- Change is detected by the hash of three settings.
- Wrong when: never false, but it does not meet "told where their text goes" in a way a regulator's guidance would call meaningful.

**2. A required administrator line.** For example `ASSISTANT_MODEL_OPERATOR="Anthropic, in the United States"`. The server refuses to start with personal notes on and the line empty, as it refuses today at `assistant.ts:78-83`.
- Cost: one zod field, one `ConfigError`, one row in `deploy/README.md`, one field on `GET /api/assistant`, one sentence in the notice, two tests. Small.
- Tells the person who holds their text, in the organization's words.
- Change is detected when the line is in the hash.
- Wrong when: the administrator changes what sits behind a gateway and forgets the line. Nothing can catch that. Structured fields (operator, region, days) were considered and are not worth it: the server could not validate them either.

**3. Derive from OpenShell.** Feasible (A6). 
- Cost: two raw calls, an `OpenShellApi` type widened beyond `openshell.ts:9-20`, a fake for tests, a decision for each failure (gateway down, role refused, glob host, several endpoints), and a re-read per sandbox start so a changed profile asks again. Medium.
- Tells the person a host. For a working deployment it is the same host the server already has.
- Wrong when: the profile's host is a glob, or the gateway is unreachable when the notice is drawn, which makes the notice depend on the sandbox service being up.
- Its honest use is a start-up or sandbox-start check that the profile's host matches the configured host. That is a hardening task, separate from the notice.

**4. A fixed table.** Do not build it. Foundry and Google each map one provider type to two different recipients, Google renamed its platform during 2026, and the server has no provider type today. It would be new code that is wrong on day one.

**5. Free text for the whole body.** Do not build it. It removes the two sentences only the product can vouch for (the host, and that it asks before changing a shared note), and it puts a blank page in front of every administrator.

**6. Recommended: 1 + 2, and store what was shown.** Details under "Recommendation".

**Should the notice name the OpenShell gateway?** It reads every request (A9), and the organization runs it. The decision's words are "a gateway the organization runs if one is set", which was written about the model gateway. Two honest choices:
- Fold it into one sentence about systems the organization runs, without its address. The server already hides gateway hosts from members (`openshell.ts:108`), and an internal address means nothing to a person. Then its URL leaves the hash.
- Keep its URL in the hash and out of the text, as the plan has it. Then a person can be asked again with a notice that reads the same as before, which teaches people to click through.
I recommend the first. It is the owner's call, because it reads the decision's "gateway" narrowly.

**Should the retention sentence be the administrator's?** Keep "may keep it" fixed: it is true on every route and it is the owner's wording. Let the administrator add to it in an optional second line (for example "kept for up to 30 days, not used for training", or a link to the organization's policy). Do not let the administrator replace it: a typed "is not kept" would be false on Anthropic's platform for flagged content.

### E. Gaps in the plan's design, whatever option is chosen

1. **The hash covers settings, not what was shown.** Hash the rendered facts instead: model id, endpoint host, the operator line, the optional detail line, and a notice template number. Then "asked again" happens exactly when the notice reads differently, and a wording change in a later release can ask again on purpose by bumping the number.
2. **What should and should not ask again.**
   - A provider or operator change with the same model id: must ask. Today it would not, unless the base URL also changed. The operator line fixes this.
   - A region change: should ask when it leaves the stated place. Only the operator line can carry it.
   - A model change within a family (Sonnet to Sonnet): the plan asks again. That is noise for the person. A change across the retention line (to or from Fable or Mythos) matters. The server cannot draw that line safely from an id, so asking on every model change is the safe default. Say so in `deploy/README.md` so administrators expect it.
   - An OpenShell URL change with the same operator: should not ask, per the choice above.
3. **The record cannot show what a person was told.** `assistant_notices` holds a version and a time. A hash proves nothing to an auditor unless the text can be rebuilt. Store the rendered facts with the row (a small JSON column, or the full text). It is one column in the migration the plan already writes.
4. **One row per person loses history.** An upsert overwrites the earlier agreement. An organization answering "what was this person told in March" needs every row. Either insert a row per version, or write an audit event `assistant.notice` with the version. The audit list is closed (`packages/core/src/audit/audit.ts:5-50`), so that is one new type.
5. **Nobody but the person can see who agreed.** The row policy is `user_id = current_user_id()`. An administrator cannot count who has been told. An audit event solves this with no new screen, because owners and administrators already read the audit page.
6. **No way to withdraw.** The plan has "Not now" before agreeing and nothing after. A person who agreed can stop using the personal switch, but the record stays until a purge. A "stop letting the assistant read my personal notes" action that deletes the row is one route and one button. Without it the notice is a one-way door.
7. **Nowhere to read it again.** After agreeing, the text is gone from the screen. A "Where my text goes" link beside the personal switch, drawing the same component, costs almost nothing and is where a withdraw button would live.
8. **`GET /api/assistant` returns `destination: { model, gateway }`.** With any option but 1 it needs the host and the operator line too, and the page must draw them as text nodes, like every other untrusted string in this plan. The operator line is administrator input, so it gets the same no-link, no-markup treatment.
9. **The model alias problem.** With a base URL set, `ASSISTANT_MODEL` may be a gateway alias. Showing it as "the model" can mislead. The operator line is where the administrator says what it really is.

### What I could not verify, and what would

| Not verified | What would verify it |
|---|---|
| That `getProvider` and `getProviderProfile` work with the server's client certificate | Run both raw calls against the local gateway used for `test:sandbox` |
| That a sandboxed exec does or does not inherit `ENV` from the image, so an image could redirect `claude` | `execInteractive` running `printenv` in an image built with a test `ENV` line |
| That `claude` 2.1.334 with no base URL calls only `api.anthropic.com` | The real-sandbox test with the shipped profile and a real key, or a read of OpenShell's network log |
| The cloud vendors' pages | An agent read them today. I opened none. The URLs are in section B. Bedrock's `data-retention.html` and Google's zero-data-retention page are the two that matter most |
| Anthropic's commercial terms and data processing addendum, which govern Foundry | Read them at Anthropic's site |
| C-154/21 paragraph numbers, and the official text of AI Act Articles 26 and 50 | EUR-Lex. The agent used a mirror for the articles |
| The docs cache against the live Anthropic page | Fetch `platform.claude.com/docs/en/manage-claude/api-and-data-retention`. The cache is one day old |
| Whether any of this meets a given organization's legal duties | That organization's counsel. This report is not legal advice |

### Recommendation

**Build option 6: show what the server knows, require one line from the administrator, and store what was shown.**

1. The notice shows the endpoint's host: the base URL's host, or `api.anthropic.com`. It shows the model id as a detail, not as the destination.
2. A new setting, required when `ASSISTANT_PERSONAL_NOTES=true`, names who runs the model and where. The server refuses to start without it. An optional second setting adds retention detail or a policy link.
3. "That service may keep it" stays fixed.
4. The version is a hash of exactly what the notice shows, plus a template number.
5. The record keeps the shown facts, and each agreement writes an audit event.
6. Leave option 3 out of this plan. If wanted later, it is a start-up cross-check, not the source of the name.

**Main reason.** Who holds a person's text is a fact about the organization's contract, not about a host or a model id. Section B shows the same model id and even the same provider type lead to different holders and different periods. Only the administrator knows which, so the product should make them say it, show it verbatim, and keep proof.

**What it costs if wrong.**
- If administrators write a careless or stale line, a person is told something false in the organization's name. The server's own host line limits the damage: the two would visibly disagree. The stored text shows who said what.
- If the owner would rather not add a required setting, the fallback is option 1 with the host shown, which is a one-line change to the draft and still more truthful than naming only the model.
- The added build is about one setting, one column, one audit type and three sentences. If it turns out to be unneeded, removing it is a small migration.

**Sentences this would add, for the owner to word.** The operator line's sentence, the "systems your organization runs" sentence, the start-up refusal, and the README row. I did not write the plan.

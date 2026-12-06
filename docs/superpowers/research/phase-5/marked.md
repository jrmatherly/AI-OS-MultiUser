# The server's dependency on `marked` (2026-12-06)

The question: does `apps/server` keep `marked`, which plan 2 added against its "adds no dependency" so that an approval's list of links is read by the parser the web page renders with (spec, call 21; `leak-rules.md`, "One decision for the owner")? Labels: **measured** (run here), **read** (source named), **inferred**.

## What the server does with it

- `linksOf` in `apps/server/src/assistant/approval.ts` lexes the title and the body of every write that asks for an approval, and lists each link, image and raw HTML tag. Read.
- Only the approval card on the web page uses the list (`apps/web/src/assistant/Approval.tsx`). No log line and no audit row holds it. Read.
- The text is what the model wrote, which a planted note can steer (the premise of `leak.test.ts`). Nothing caps it before the approval is built: the 1 MiB limit (`MAX_BODY_BYTES`, `packages/core/src/notes/repo.ts:85`) applies at the write, after the person answers. Read.
- A throw in `linksOf` is caught: the write is refused and the log gets `assistant: approval read failed: <class>` (`turn.ts`, the gate). Read.
- `repo-rules.test.ts` fails when the server's `marked` version and the web's differ. Read.

## `marked` as of December 2026

- Pinned 18.3.0 (2026-11-24). Latest 18.4.0 (2026-11-30), bug fixes and one change to its types. Releases come weekly. Read: npm registry, GitHub releases.
- GitHub's advisory database lists 18 advisories. Every one is a denial of service, or cross-site scripting and content injection in versions before 4.0.10. The newest, GHSA-6v9c-7cg6-27q7 (2026-04-29, high), is unbounded recursion in the tokenizer, affecting 18.0.0 to 18.0.1. None affects 18.3.0. Read: `gh api /advisories?affects=marked`.
- Releases since 18.1 keep fixing quadratic-time inputs without an advisory: unmatched emphasis delimiters (18.1.3), adjacent inline links and long email local parts (18.3.0). Read: release notes. So superlinear inputs are still being found.

## Measured (Apple Silicon Mac, Node 24.23.0, `scripts/marked/`)

`bench.mjs` times `lexer` plus `walkTokens`, as `linksOf` runs them, on crafted 1 MiB inputs. 18.3.0 and 18.4.0 agree on the slow cases.

| Input (1 MiB) | Time |
|---|---|
| Plain prose | 23 ms |
| Unmatched `*` or `_`, open `[` or `![`, raw `<`, backticks, tables, link definitions, autolinks | 85 to 260 ms |
| About 1,000 levels of nested list | 4,214 ms |
| `>` repeated | `RangeError`, stack overflow (caught by the gate) |

`scale.mjs`, nested lists: 64 KiB 124 ms, 128 KiB 231 ms, 256 KiB 545 ms, 512 KiB 1,465 ms, 1 MiB 4,156 ms. Roughly quadratic. The parse is synchronous, so for those seconds the server answers nobody. A model's output limit bounds the text, but runs of spaces tokenize densely (inferred), so a body near 1 MiB is plausible.

`worker.mjs`, the same parse in a `worker_threads` worker with a 1 s deadline: the nested 1 MiB list times out at 1,004 ms while the main thread's 10 ms timer fired 91 times. An ordinary note takes 29 ms, most of it the worker's start. The `>` input also ends at the deadline.

## Options

1. **Keep `marked`, unbounded (today).** The list agrees with the page by construction. One member, through a steered model, can stall the whole server for seconds per approval, and up to 20 steps a turn.
2. **Remove it and return to the regular expressions (the plan as approved).** No parser in the server. The list then disagrees with the page wherever the two readings differ, which happened in each of three review rounds. A regular-expression scan can also be superlinear unless it is written for that.
3. **Keep `marked`, bounded.** Refuse a body over `MAX_BODY_BYTES` before building the approval (the write would fail anyway). Parse in a worker with a deadline, and refuse the write when it times out or throws. The list still agrees with the page, and no input stalls the server.
4. **Move the list to the browser.** The page would need the raw body, hidden characters unmarked, because the marked-up text parses differently. That puts unmarked text in the page's hands, which the design avoids.

A different parser for both web and server (for example `micromark`, a state machine) was not measured here and would rewrite the page's renderer and the answer code.

## Recommendation

Option 3. Keep `marked` on the server at the web's version, and bound it with a size check and a worker with a 1 s deadline. Move both to 18.4.0 at the next routine bump.

## Built (2026-12-06)

- `linksOf` (`apps/server/src/assistant/approval.ts`) parses in a `node:worker_threads` worker, stopped at `LINKS_DEADLINE_MS`, 1,000 ms. A timeout or a throw rejects with `LinksUnreadError`, the write is refused with "The change is too complex to check.", and the log gets `assistant: approval links not read: <timeout | class>`.
- A body over `MAX_BODY_BYTES` is refused before the approval is built (`apps/server/src/assistant/turn.ts`).
- The worker's code is source text, not a file, so it loads the same from vitest and from `dist`. Checked under vitest, from `dist`, and in one browser run of the built server.
- 1 MiB of `>` now ends at the deadline in the worker, not in a stack overflow. A separate test makes the parser throw.
- Not done: a memory limit or a cap on workers. Each approval starts two, one for the title and one for the body.


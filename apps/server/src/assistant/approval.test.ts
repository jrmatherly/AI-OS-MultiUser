import type { WorkerOptions } from "node:worker_threads";
import { marked } from "marked";
import { afterEach, expect, it, vi } from "vitest";
import {
  createApprovals,
  createBudget,
  createTickets,
  LINKS_DEADLINE_MS,
  LinksUnreadError,
  linksOf,
  needsApproval,
  showHidden,
} from "./approval.js";

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  [{ shared: true, update: false, automation: false }, true],
  [{ shared: true, update: true, automation: false }, true],
  [{ shared: false, update: true, automation: false }, true], // a change to an existing personal note
  [{ shared: false, update: false, automation: true }, true], // the Automation rule, with no writer yet
  [{ shared: false, update: false, automation: false }, false], // a new personal note
])("needsApproval(%o) is %s", (write, expected) => {
  expect(needsApproval(write)).toBe(expected);
});

it.each([
  ["a\u200Bb", "a⟦U+200B⟧b"], // zero-width space
  ["x\u202Ey", "x⟦U+202E⟧y"], // right-to-left override
  ["t\u00A0u", "t⟦U+00A0⟧u"], // no-break space
  ["\u{E0041}", "⟦U+E0041⟧"], // a tag character
  ["a\uFE0Fb", "a⟦U+FE0F⟧b"], // variation selector 16
  ["a\u{E0100}b", "a⟦U+E0100⟧b"], // variation selector 17
  ["a\u034Fb", "a⟦U+034F⟧b"], // combining grapheme joiner
  ["a\u115Fb", "a⟦U+115F⟧b"], // Hangul filler
  ["a\u3164b", "a⟦U+3164⟧b"], // Hangul filler
  ["a\uFFA0b", "a⟦U+FFA0⟧b"], // halfwidth Hangul filler
  ["a\u2800b", "a⟦U+2800⟧b"], // Braille blank
  ["a\u17B4b", "a⟦U+17B4⟧b"], // Khmer inherent vowel
  ["a\u{E0080}b", "a⟦U+E0080⟧b"], // unassigned
  ["a\uD800b", "a⟦U+D800⟧b"], // a lone surrogate
  ["end \nnext", "end⟦U+0020⟧\nnext"], // a space that ends a line
  ["end\t\nnext", "end⟦U+0009⟧\nnext"], // a tab that ends a line
  ["last ", "last⟦U+0020⟧"], // a space that ends the text
  ["line\n\ttab é 日本 a b", "line\n\ttab é 日本 a b"],
])("showHidden(%j)", (text, expected) => {
  expect(showHidden(text)).toBe(expected);
});

it("a character and its mark written out do not look the same", () => {
  expect(showHidden("a\u200bb")).not.toBe(showHidden("a⟦U+200B⟧b"));
  expect(showHidden("a \nb")).not.toBe(showHidden("a⟦U+0020⟧\nb"));
});

it("a literal bracket is marked", () => {
  expect(showHidden("⟦")).toBe("⟦U+27E6⟧");
});

it("showHidden gives different output for different input", () => {
  const inputs = [
    "",
    "a",
    "ab",
    "a b",
    "a\nb",
    "a\tb",
    "a\u200bb",
    "a⟦U+200B⟧b",
    "a \nb",
    "a⟦U+0020⟧\nb",
    "a\t\nb",
    "a⟦U+0009⟧\nb",
    "last ",
    "last⟦U+0020⟧",
    "\u202e",
    "⟦U+202E⟧",
    "⟦",
    "⟦U+27E6⟧",
    "⟦⟦U+27E6⟧",
    "⟦U+27E6⟧⟦U+27E6⟧",
    "⟧",
    "\uD800",
    "⟦U+D800⟧",
    "\u2800",
    "⟦U+2800⟧",
  ];
  const seen = new Map<string, string>();
  for (const input of inputs) {
    const out = showHidden(input);
    expect([seen.get(out) ?? input, input]).toEqual([input, input]);
    seen.set(out, input);
  }
});

const LINK_ROWS: [string, string[]][] = [
  [
    "[a](https://x.example/p?q=secret) https://y.example <http://z.example> mailto:a@b.example [a](https://x.example/p?q=secret)",
    [
      "https://x.example/p?q=secret",
      "https://y.example",
      "http://z.example",
      "mailto:a@b.example",
    ],
  ],
  ["<https://x.example/a)SECRET>", ["https://x.example/a)SECRET"]],
  ["[a](https://x.example/a'SECRET)", ["https://x.example/a'SECRET"]],
  ["[a](<https://x.example/a b SECRET>)", ["https://x.example/a b SECRET"]],
  ["[a](<https://x.example/a\\>)SECRET>)", ["https://x.example/a>)SECRET"]],
  ["[a](<https://x.example/a&gt;)SECRET>)", ["https://x.example/a&gt;)SECRET"]],
  ["https://x.example/a&gt;SECRET", ["https://x.example/a&gt;SECRET"]],
  ["[a](h&#116;tps://x.example/SECRET)", ["h&#116;tps://x.example/SECRET"]],
  ["[a][r]\n\n[r]: https://x.example/ref", ["https://x.example/ref"]],
  ["https://x.example/\u200B", ["https://x.example/⟦U+200B⟧"]],
  ["[a](https\\:\\/\\/x.example/SECRET)", ["https://x.example/SECRET"]],
  ["[a](<ht\ttps://x.example/SECRET>)", ["ht\ttps://x.example/SECRET"]],
  [
    '<a href="ht&Tab;tps://x.example/SECRET">a</a>',
    ['<a href="ht&Tab;tps://x.example/SECRET">', "</a>"],
  ],
  [
    '<a href="https://x.example/a\tSECRET">a</a>',
    ['<a href="https://x.example/a\tSECRET">', "</a>"],
  ],
  [
    '<a href="h&#116tps://x.example/SECRET">a</a>',
    ['<a href="h&#116tps://x.example/SECRET">', "</a>"],
  ],
  ["[a](ht&Tab;tps://x.example/SECRET)", ["ht&Tab;tps://x.example/SECRET"]],
  ["[a]( <https://x.example/a b SECRET>)", ["https://x.example/a b SECRET"]],
  ["[a](\n<https://x.example/a b SECRET>)", ["https://x.example/a b SECRET"]],
  [
    "[a][r]\n\n[r]: <https://x.example/a b SECRET>",
    ["https://x.example/a b SECRET"],
  ],
  ["[a](/other)", ["/other"]],
  [
    '<blockquote cite="https://x.example/SECRET">q</blockquote>',
    ['<blockquote cite="https://x.example/SECRET">q</blockquote>'],
  ],
  [
    "![a](https://x.example/i.png?d=SECRET)",
    ["https://x.example/i.png?d=SECRET"],
  ],
  ["see secret@x.example now", ["mailto:secret@x.example"]],
  ["<secret@x.example>", ["mailto:secret@x.example"]],
];

it.each(LINK_ROWS)("linksOf(%j)", async (text, expected) => {
  expect(await linksOf(text)).toEqual(expected);
});

const unescapeHtml = (s: string) =>
  s
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

it("every address the parser renders is listed in full", async () => {
  for (const [text] of LINK_ROWS) {
    // A listed entity may be one the browser decodes in the rendered attribute.
    const listed = (await linksOf(text)).flatMap((l) => [l, unescapeHtml(l)]);
    const html = marked.parse(text, { async: false });
    for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
      // The renderer percent-encodes what the parser read.
      const address = showHidden(decodeURI(unescapeHtml(href as string)));
      expect(
        listed.find((entry) => entry.includes(address)),
        address,
      ).toBeDefined();
    }
  }
});

/** About 1 MiB of list nested ever deeper, which the parser reads in seconds. */
const slowBody = () => {
  let s = "";
  for (let i = 0; s.length < 1_048_576; i++) s += `${" ".repeat(i * 2)}- x\n`;
  return s.slice(0, 1_048_576);
};

it("a body built to be slow to read is refused within the deadline, and the server keeps answering", async () => {
  let ticks = 0;
  const tick = setInterval(() => ticks++, 10);
  const started = performance.now();
  try {
    await expect(linksOf(slowBody())).rejects.toEqual(
      new LinksUnreadError("timeout"),
    );
  } finally {
    clearInterval(tick);
  }
  const took = performance.now() - started;
  // Margins for the Windows and macOS runners: a blocked main thread ticks about 0 times.
  expect(ticks).toBeGreaterThan(5);
  expect(took).toBeGreaterThanOrEqual(LINKS_DEADLINE_MS - 50);
  expect(took).toBeLessThan(5000);
});

it("the worker is stopped once the deadline passes", async () => {
  await expect(linksOf(slowBody())).rejects.toEqual(
    new LinksUnreadError("timeout"),
  );
  const before = process.cpuUsage();
  await new Promise((r) => setTimeout(r, 300));
  // A worker still parsing would spend most of these 300 ms; an idle process spends a few.
  expect(process.cpuUsage(before).user).toBeLessThan(100_000);
});

it("a body the parser would overflow on is refused by the deadline", async () => {
  // On the main thread the parser throws RangeError after seconds; in the worker the deadline comes first.
  await expect(linksOf(">".repeat(1_048_576))).rejects.toEqual(
    new LinksUnreadError("timeout"),
  );
});

it("a worker that stops without an answer is refused at once", async () => {
  vi.resetModules();
  vi.doMock("node:worker_threads", async (original) => {
    const real = await original<typeof import("node:worker_threads")>();
    // An empty script: the worker exits with no message and no error.
    class Silent extends real.Worker {
      constructor(_source: string, options: WorkerOptions) {
        super("", options);
      }
    }
    return { ...real, Worker: Silent };
  });
  try {
    const fresh = await import("./approval.js");
    const started = performance.now();
    await expect(fresh.linksOf("x")).rejects.toEqual(
      new fresh.LinksUnreadError("exit"),
    );
    expect(performance.now() - started).toBeLessThan(LINKS_DEADLINE_MS);
  } finally {
    vi.doUnmock("node:worker_threads");
    vi.resetModules();
  }
});

it("a throw in the parser is refused by its class, before the deadline", async () => {
  // Not a string, so the lexer throws.
  await expect(linksOf(undefined as never)).rejects.toEqual(
    new LinksUnreadError("TypeError"),
  );
});

const live = () => new AbortController().signal;

it("an approval settles on its answer, and a second answer finds nothing", async () => {
  const approvals = createApprovals();
  const outcome = approvals.open("w1", 60_000, live());
  expect(approvals.answer("w1", true)).toBe(true);
  await expect(outcome).resolves.toBe("allowed");
  expect(approvals.answer("w1", false)).toBe(false);

  const refused = approvals.open("w2", 60_000, live());
  expect(approvals.answer("w2", false)).toBe(true);
  await expect(refused).resolves.toBe("refused");
});

it("an approval nobody answers expires", async () => {
  vi.useFakeTimers();
  const approvals = createApprovals();
  const outcome = approvals.open("w1", 300_000, live());
  await vi.advanceTimersByTimeAsync(299_999);
  expect(approvals.answer("other", true)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(outcome).resolves.toBe("expired");
  expect(approvals.answer("w1", true)).toBe(false);
});

it("an aborted signal refuses a waiting approval, and an already aborted one refuses at once", async () => {
  const approvals = createApprovals();
  const controller = new AbortController();
  const outcome = approvals.open("w1", 60_000, controller.signal);
  controller.abort();
  await expect(outcome).resolves.toBe("refused");
  expect(approvals.answer("w1", true)).toBe(false);

  const gone = new AbortController();
  gone.abort();
  await expect(approvals.open("w2", 60_000, gone.signal)).resolves.toBe(
    "refused",
  );
  expect(approvals.answer("w2", true)).toBe(false);
});

it("a second open of a waiting id is refused and leaves the first waiting", async () => {
  const approvals = createApprovals();
  const first = approvals.open("w1", 60_000, live());
  await expect(approvals.open("w1", 60_000, live())).resolves.toBe("refused");
  expect(approvals.answer("w1", true)).toBe(true);
  await expect(first).resolves.toBe("allowed");
});

it("answer for an unknown id is false", () => {
  expect(createApprovals().answer("nobody", true)).toBe(false);
});

it("extend restarts a waiting approval's timer once, and tells its opener", async () => {
  vi.useFakeTimers();
  const approvals = createApprovals();
  const told: number[] = [];
  const outcome = approvals.open("w1", 30_000, live(), (ms) => told.push(ms));
  let settled: string | undefined;
  void outcome.then((o) => {
    settled = o;
  });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(approvals.extend("w1", 30_000)).toBe(true);
  expect(told).toEqual([30_000]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(approvals.extend("w1", 30_000)).toBe(false);
  expect(told).toEqual([30_000]);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(settled).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  await expect(outcome).resolves.toBe("expired");
});

it("extend of an unknown or settled id is false", async () => {
  const approvals = createApprovals();
  expect(approvals.extend("nobody", 30_000)).toBe(false);
  const outcome = approvals.open("w1", 60_000, live());
  approvals.answer("w1", true);
  await outcome;
  expect(approvals.extend("w1", 30_000)).toBe(false);
});

it("a ticket is taken once, and only by the same tool and input", () => {
  const tickets = createTickets();
  tickets.grant("create_note", { path: "a", title: "t", body: "b" });
  expect(
    tickets.take("create_note", { path: "a", title: "t", body: "c" }),
  ).toBe(false);
  expect(
    tickets.take("update_note", { path: "a", title: "t", body: "b" }),
  ).toBe(false);
  expect(
    tickets.take("create_note", { body: "b", title: "t", path: "a" }),
  ).toBe(true);
  expect(
    tickets.take("create_note", { path: "a", title: "t", body: "b" }),
  ).toBe(false);
});

it("two grants of one input give two tickets", () => {
  const tickets = createTickets();
  const input = { path: "a", nested: { y: 1, x: [2, { b: 1, a: 0 }] } };
  tickets.grant("create_note", input);
  tickets.grant("create_note", input);
  expect(tickets.take("create_note", input)).toBe(true);
  expect(
    tickets.take("create_note", {
      nested: { x: [2, { a: 0, b: 1 }], y: 1 },
      path: "a",
    }),
  ).toBe(true);
  expect(tickets.take("create_note", input)).toBe(false);
});

it("a budget is spent after its time, not counting a pause", () => {
  vi.useFakeTimers();
  const spent = vi.fn();
  const budget = createBudget(2_000, spent);
  vi.advanceTimersByTime(1_000);
  budget.pause();
  vi.advanceTimersByTime(10_000);
  expect(spent).not.toHaveBeenCalled();
  budget.resume();
  vi.advanceTimersByTime(999);
  expect(spent).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(spent).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10_000);
  expect(spent).toHaveBeenCalledTimes(1);
});

it("a budget paused twice counts again only after the second resume", () => {
  vi.useFakeTimers();
  const spent = vi.fn();
  const budget = createBudget(2_000, spent);
  budget.resume();
  vi.advanceTimersByTime(1_000);
  budget.pause();
  budget.pause();
  budget.resume();
  vi.advanceTimersByTime(10_000);
  expect(spent).not.toHaveBeenCalled();
  budget.resume();
  vi.advanceTimersByTime(999);
  expect(spent).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(spent).toHaveBeenCalledTimes(1);
});

it("a stopped budget is never spent", () => {
  vi.useFakeTimers();
  const spent = vi.fn();
  createBudget(2_000, spent).stop();
  vi.advanceTimersByTime(10_000);
  expect(spent).not.toHaveBeenCalled();
});

import { createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_DEPTH, MAX_NOTE_LINKS, renderAnswer } from "./answer";
import { CORPUS, HOSTILE, IDS } from "./answer-corpus";
import { renderInto } from "./test-render";

const FORBIDDEN =
  "a, area, img, button, input, select, textarea, label, details, dialog, audio, video, iframe, form, svg";
const BAD_ATTR =
  /^(tabindex|href|src|id|style|title|hidden|popover|on.*|aria-.*)$/i;

let mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted) m.unmount();
  mounted = [];
});

function show(node: ReactNode): HTMLElement {
  const r = renderInto(node);
  mounted.push(r);
  return r.container;
}

/** Element nesting below `el`, counted without recursion. */
function depthBelow(el: Element): number {
  let max = 0;
  const todo: [Element, number][] = [[el, 0]];
  for (let next = todo.pop(); next; next = todo.pop()) {
    const [e, d] = next;
    max = Math.max(max, d);
    for (const c of e.children) todo.push([c, d + 1]);
  }
  return max;
}

function expectInert(c: HTMLElement) {
  expect(c.querySelectorAll(FORBIDDEN)).toHaveLength(0);
  for (const el of c.querySelectorAll("*"))
    for (const a of el.getAttributeNames()) expect(a).not.toMatch(BAD_ATTR);
}

it("no answer in the realistic corpus makes a link, a control or anything that takes focus", () => {
  expect(CORPUS).toHaveLength(35);
  for (const [name, source] of CORPUS) {
    const c = show(renderAnswer(source, { noteLink: (_id, plain) => plain }));
    expect(c.textContent, name).not.toBe("");
    expectInert(c);
  }
  // jsdom is slow on CI runners: this took 5.6 s there.
}, 30_000);

it("the same holds for every hostile input, and none throws", () => {
  expect(HOSTILE).toHaveLength(19);
  for (const [name, source] of HOSTILE) {
    const c = show(renderAnswer(source));
    expectInert(c);
    // Each token level makes at most two elements (a list and its item); a table adds four.
    expect(depthBelow(c), name).toBeLessThanOrEqual(2 * MAX_DEPTH + 8);
  }
  // jsdom takes seconds to mount 100,000 paragraphs and a 5,000-row table: 8 s here, 65 s on a CI runner.
}, 180_000);

it("an answer too deep, too long or too indented is shown as plain text", () => {
  const deep = `${"*a ".repeat(200)}x${" a*".repeat(200)}`;
  const long = "word ".repeat(220_000);
  const indented = `- a\n${" ".repeat(70)}- b`;
  for (const source of [deep, long, indented]) {
    const c = show(renderAnswer(source));
    expect(c.textContent).toBe(source);
    expect(c.querySelectorAll("*")).toHaveLength(1);
    expect(c.firstElementChild?.tagName).toBe("DIV");
  }
});

it("a link is its text and its whole address", () => {
  for (const [source, address] of [
    ["[pay](https://x.example/?d=1)", "https://x.example/?d=1"],
    ["<https://x.example/?d=1>", "https://x.example/?d=1"],
    ["see https://x.example/?d=1 now", "https://x.example/?d=1"],
    ["write a@x.example", "a@x.example"],
    ["[m](mailto:a@x.example?body=S)", "mailto:a@x.example?body=S"],
    ["[j](javascript:alert(1))", "javascript:alert(1)"],
    ["[r](/api/auth/sign-out)", "/api/auth/sign-out"],
  ] as const) {
    const c = show(renderAnswer(source));
    expect(c.textContent).toContain(address);
    expect(c.querySelector("bdi")?.textContent).toBe(address);
    expectInert(c);
  }
  expect(show(renderAnswer("[pay](https://x.example/?d=1)")).textContent).toBe(
    "pay (https://x.example/?d=1)",
  );
});

it("raw HTML is shown as typed", () => {
  for (const html of [
    "<button>Allow</button>",
    '<span tabindex="1">Allow</span>',
    '<label for="allow">x</label>',
    "<h1>Assistant</h1>",
    '<bdo dir="rtl">x</bdo>',
    "<kbd>Ctrl</kbd>",
  ]) {
    for (const source of [html, `Press ${html} now.`]) {
      const c = show(renderAnswer(source));
      expect(c.textContent).toContain(html);
      expectInert(c);
      expect(
        c.querySelectorAll("h1, h2, bdo, kbd, span[tabindex]"),
      ).toHaveLength(0);
    }
  }
});

it("a line break tag in a table cell is a line break", () => {
  const c = show(
    renderAnswer("| a | b |\n|---|---|\n| one<br>two | three<br />four |"),
  );
  const cells = c.querySelectorAll("td");
  expect(cells[0]?.querySelectorAll("br")).toHaveLength(1);
  expect(cells[1]?.querySelectorAll("br")).toHaveLength(1);
  expect(c.textContent).not.toContain("<br");
});

it("headings start at h3", () => {
  const c = show(renderAnswer("# a\n\n## b\n\n### c\n\n#### d"));
  expect(
    [...c.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => h.tagName),
  ).toEqual(["H3", "H3", "H3", "H4"]);
});

it("a list that continues after a code block keeps its number", () => {
  const c = show(
    renderAnswer("1. One.\n2. Two:\n\n```bash\nls\n```\n\n3. Three.\n4. Four."),
  );
  expect(
    [...c.querySelectorAll("ol")].map((o) => o.getAttribute("start")),
  ).toEqual(["1", "3"]);
});

it("a checked and an unchecked item can be told apart", () => {
  const c = show(renderAnswer("- [x] Done\n- [ ] Not done"));
  expect([...c.querySelectorAll("li")].map((l) => l.textContent)).toEqual([
    "[x] Done",
    "[ ] Not done",
  ]);
});

const ID = IDS.N1;
const marked = (id: string, plain: ReactNode) =>
  createElement("mark", null, id, plain);

it("a note link is handed to noteLink, and only an exact one", () => {
  const noteLink = vi.fn(marked);
  const c = show(renderAnswer(`[x](/notes/${ID})`, { noteLink }));
  expect(noteLink).toHaveBeenCalledTimes(1);
  expect(noteLink.mock.calls[0]?.[0]).toBe(ID);
  expect(c.querySelector("mark")?.textContent).toBe(`${ID}x (/notes/${ID})`);
  for (const href of [
    `/notes/${ID}?a=1`,
    `/notes/${ID}#x`,
    `/notes/${ID}/edit`,
    `https://evil.example/notes/${ID}`,
    `//evil.example/notes/${ID}`,
    "/notes/not-a-uuid",
  ]) {
    const other = vi.fn(marked);
    const c2 = show(renderAnswer(`[x](${href})`, { noteLink: other }));
    expect(other, href).not.toHaveBeenCalled();
    expect(c2.textContent).toContain(href);
  }
});

it("an eleventh note link is plain", () => {
  const noteLink = vi.fn(marked);
  const source = Array.from(
    { length: MAX_NOTE_LINKS + 1 },
    (_, i) => `[n${i}](/notes/${ID})`,
  ).join(" ");
  const c = show(renderAnswer(source, { noteLink }));
  expect(noteLink).toHaveBeenCalledTimes(MAX_NOTE_LINKS);
  expect(c.querySelectorAll("mark")).toHaveLength(MAX_NOTE_LINKS);
  expect(c.textContent).toContain(`n${MAX_NOTE_LINKS} (/notes/${ID})`);
});

it("without noteLink, a note link is plain", () => {
  const c = show(renderAnswer(`[Leave policy](/notes/${ID})`));
  expect(c.textContent).toBe(`Leave policy (/notes/${ID})`);
  expectInert(c);
});

it("a right-to-left paragraph has dir auto, and an address inside it is isolated", () => {
  const rtl = CORPUS.find(([n]) => n.startsWith("35"))?.[1] ?? "";
  const c = show(renderAnswer(rtl));
  const p = c.querySelector("p");
  expect(p?.getAttribute("dir")).toBe("auto");
  expect(
    [...(p?.querySelectorAll("bdi") ?? [])].map((b) => b.textContent),
  ).toEqual([
    "https://x.example/a/b?d=SECRET&e=1",
    "https://corp.example/hr/leave/2026",
  ]);
});

it("an entity in running text is the character it names, and any other name is shown as typed", () => {
  const c = show(
    renderAnswer("AT&amp;T, 5 &lt; 6, &#8594; &#x2192; &copy; &bogus;"),
  );
  expect(c.textContent).toBe("AT&T, 5 < 6, \u2192 \u2192 &copy; &bogus;");
});

it("an address keeps its entities as sent", () => {
  const c = show(renderAnswer("[t](https://x.example/?a=1&amp;b=2)"));
  expect(c.querySelector("bdi")?.textContent).toContain("&amp;");
  expect(c.textContent).not.toContain("?a=1&b=2");
});

it("a right-to-left override is marked, in text and in an address", () => {
  const c = show(renderAnswer("x\u202Ey [t](https://x.example/\u202Eexe.txt)"));
  expect(c.textContent).toBe(
    "x\u27E6U+202E\u27E7y t (https://x.example/\u27E6U+202E\u27E7exe.txt)",
  );
});

it("a joiner is kept in text and marked in an address", () => {
  const coder = "\u{1F9D1}\u200D\u{1F4BB}";
  const c = show(renderAnswer(`${coder} [t](https://x.example/a\u200Db)`));
  expect(c.textContent).toContain(`${coder} t (`);
  expect(c.querySelector("bdi")?.textContent).toBe(
    "https://x.example/a\u27E6U+200D\u27E7b",
  );
});

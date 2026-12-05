import DOMPurify from "dompurify";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { renderMarkdown, renderSnippet } from "./render";

describe("renderSnippet", () => {
  test("marks each match and renders the rest as text", () => {
    const html = renderToStaticMarkup(
      createElement(
        "p",
        null,
        renderSnippet(
          "one \u0002two\u0003 <script>x</script> \u0002three\u0003 \u0003four",
        ),
      ),
    );
    expect(html).toBe(
      "<p>one <mark>two</mark> &lt;script&gt;x&lt;/script&gt; <mark>three</mark> four</p>",
    );
  });
});

const out = (source: string) => renderMarkdown(source).toLowerCase();

function dom(source: string) {
  const box = document.createElement("div");
  box.innerHTML = renderMarkdown(source);
  return box;
}

describe("renderMarkdown", () => {
  test.each([
    ["<script>window.__x=1</script>", "script"],
    ['<img src=x onerror="window.__x=1">', "onerror"],
    ["[a](javascript:window.__x=1)", "javascript:"],
    ['<svg onload="window.__x=1">', "onload"],
    ['<iframe src="https://evil.example">', "iframe"],
    ["![t](https://evil.example/p.png?d=secret)", "evil.example"],
    // marked reads this as text and inline HTML, not an image; the next case is a data: image it does read.
    ["![t](data:image/svg+xml,<svg onload=alert(1)>)", "onload"],
    ["![t](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+)", "data:"],
    ['<p style="background:url(https://evil.example/x)">', "evil.example"],
    [
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      "meta",
    ],
    ['<form action="https://evil.example"><input name=q></form>', "form"],
  ])("%s loses %s", (source, banned) => {
    expect(out(source)).not.toContain(banned);
  });

  test("no attribute keeps a data: address", () => {
    const box = document.createElement("div");
    box.innerHTML = renderMarkdown(
      "![t](data:image/svg+xml,<svg onload=alert(1)>)",
    );
    const values = [...box.querySelectorAll("*")].flatMap((e) =>
      [...e.attributes].map((a) => a.value.toLowerCase()),
    );
    expect(values.filter((v) => v.includes("data:"))).toEqual([]);
  });

  test("an image becomes its alt text", () => {
    expect(renderMarkdown("![a cat](https://example.com/cat.png)")).toBe(
      '<p dir="auto">a cat</p>\n',
    );
  });

  test.each([
    "[](https://example.com/a)",
    "[ ](https://example.com/a)",
    "[![](p.png)](https://example.com/a)",
  ])("a link with no text, %s, shows its address", (source) => {
    expect(dom(source).querySelector("a")?.textContent).toBe(
      "https://example.com/a",
    );
  });

  test("a normal link keeps its href and gains rel", () => {
    const html = renderMarkdown("[site](https://example.com/a)");
    expect(html).toContain('href="https://example.com/a"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test.each([
    "http://example.com",
    "//evil.example/x",
    "/\\evil.example/x",
    "vbscript:x",
  ])("a link to %s loses its href", (href) => {
    // Raw HTML, since marked would percent-encode the backslash.
    expect(out(`<a href="${href}">a</a>`)).not.toContain("href");
  });

  test.each(["mailto:a@example.com", "/org", "other.md", "#part"])(
    "a link to %s keeps its href",
    (href) => {
      expect(renderMarkdown(`[a](${href})`)).toContain(`href="${href}"`);
    },
  );

  test("nothing in the output loads a resource", () => {
    const html = out(
      '<video src="https://evil.example/v" poster="https://evil.example/p"></video><table background="https://evil.example/b"><tr><td>x</td></tr></table><img srcset="https://evil.example/s 2x" alt="s">',
    );
    expect(html).not.toContain("evil.example");
  });

  test("a body the browser parses to no body element renders empty", () => {
    expect(renderMarkdown("<frameset>")).toBe("");
    expect(renderMarkdown("<!-- c --><frameset>")).toBe("");
  });

  test("an id cannot name a global or one of the page's own elements", () => {
    expect(renderMarkdown('<a id="__x">x</a>')).not.toContain('id="__x"');
  });

  test("class, role and download are dropped, so a note cannot dress as the app", () => {
    const html = renderMarkdown(
      '<div class="alert" role="alert">x</div><a href="https://a.example/f" download>f</a>',
    );
    expect(html).not.toMatch(/class=|role=|download/);
  });

  test("a note's headings start one level below the page title", () => {
    const html = renderMarkdown("# One\n\n###### Six");
    expect(html).not.toContain("<h1");
    expect(html).toContain("<h2");
    expect(html).toContain("<h6");
  });

  test("a note cannot draw a control on another member's screen", () => {
    const box = dom(
      [
        "<button>Delete this note</button>",
        "<select><option>a</option></select><textarea>t</textarea>",
        "<dialog open>Your session has expired</dialog>",
        '<input type="password" placeholder="Password"><input type="submit" value="Allow">',
        '<label for="allow">L</label><span tabindex="1">Allow</span>',
        '<div popover>P</div><a popovertarget="x" popovertargetaction="show">T</a><p inert>I</p><output form="f">O</output>',
        "<audio controls></audio><video controls></video>",
        "[still a link](https://example.com/a)",
      ].join("\n\n"),
    );
    expect(
      box.querySelectorAll(
        "button, select, textarea, dialog, audio, video, label[for], [tabindex], [popover], [popovertarget], [popovertargetaction], [inert], [form], input:not([type=checkbox])",
      ),
    ).toHaveLength(0);
    expect(box.textContent).toContain("Delete this note");
    expect(box.textContent).toContain("Your session has expired");
    expect(box.querySelector("a[href]")?.getAttribute("href")).toBe(
      "https://example.com/a",
    );
  });

  test("a task box shows done or not done and cannot be pressed", () => {
    const box = dom('- [x] b\n- [ ] c\n\n<input type="checkbox" name="q">');
    const boxes = [...box.querySelectorAll("input")];
    expect(
      boxes.map((b) => [b.checked, b.disabled, b.getAttribute("aria-label")]),
    ).toEqual([
      [true, true, "Done"],
      [false, true, "Not done"],
      [false, true, "Not done"],
    ]);
    expect(boxes[2]?.hasAttribute("name")).toBe(false);
  });

  test("nothing is hidden, or said differently to a screen reader", () => {
    const html = renderMarkdown(
      '<p hidden>h</p><p aria-hidden="true">a</p><p aria-label="Allow">b</p><abbr title="Allow">c</abbr>',
    );
    expect(html).not.toMatch(/hidden|aria-|title=/);
    expect(html).toMatch(/h.*a.*b.*c/s);
  });

  test("a raw h1 sits below the page title like any other heading", () => {
    const html = renderMarkdown("<h1>Allow</h1>");
    expect(html).not.toContain("<h1");
    expect(html).toContain("<h2");
    expect(html).toContain("Allow");
  });

  test.each([
    [">".repeat(5000), " x <b>y</b>"],
    [" ".repeat(70), "- x <b>y</b>"],
    ["\t".repeat(17), "- x <b>y</b>"],
    [`a\r${" ".repeat(70)}`, "- x <b>y</b>"],
    ["- ".repeat(5000), "x <b>y</b>"],
  ])(
    "deep nesting shows the note as plain text instead of failing",
    (deep, tail) => {
      const box = dom(deep + tail);
      const p = box.querySelector("p.plain");
      expect(p?.textContent).toContain("x <b>y</b>");
      expect(p?.getAttribute("dir")).toBe("auto");
      expect(box.querySelector("b")).toBeNull();
    },
  );

  test("an error that is not a stack overflow reaches the error page", () => {
    const spy = vi.spyOn(DOMPurify, "sanitize").mockImplementation(() => {
      throw new TypeError("broken");
    });
    try {
      expect(() => renderMarkdown("x")).toThrow(TypeError);
    } finally {
      spy.mockRestore();
    }
  });

  test("a line that only looks like a fence does not hide deep nesting", () => {
    // Indented four spaces, marked reads this as code, not a fence.
    const box = dom(`    \`\`\`\n\n${" ".repeat(70)}- x`);
    expect(box.querySelector("p.plain")).not.toBeNull();
  });

  test("each block takes its direction from its own text", () => {
    const box = dom(
      "مرحبا\n\n# عنوان\n\n## a\n\n### b\n\n#### c\n\n##### d\n\n- item\n\n> q\n\n| a |\n| - |\n| b |",
    );
    for (const tag of [
      "p",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "li",
      "blockquote",
      "th",
      "td",
    ])
      expect(box.querySelector(tag)?.getAttribute("dir"), tag).toBe("auto");
  });
});

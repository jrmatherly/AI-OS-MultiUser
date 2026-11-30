import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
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
      "<p>a cat</p>\n",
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
});

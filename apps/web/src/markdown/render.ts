import DOMPurify from "dompurify";
import { marked } from "marked";
import { createElement, type ReactNode } from "react";

// https:, mailto: and relative addresses only. Two leading slashes, either way round, name another host.
const ALLOWED_URI = /^(?:https:|mailto:|(?![a-z][a-z\d+.-]*:)(?![\\/]{2}))/i;

/**
 * A note's Markdown as HTML that runs nothing and loads nothing: every
 * resource attribute is dropped, so an image becomes its alt text, and only
 * a link's href survives, with rel set.
 */
export function renderMarkdown(source: string): string {
  const html = marked.parse(source, {
    async: false,
    // The page's own title is the h1.
    walkTokens: (t) => {
      if (t.type === "heading") t.depth = Math.min(6, t.depth + 1);
    },
  });
  const body = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "style",
      "iframe",
      "form",
      "object",
      "embed",
      "meta",
      "base",
      "link",
    ],
    // class and role would let a note dress as the app's own alerts and buttons.
    FORBID_ATTR: [
      "style",
      "src",
      "srcset",
      "poster",
      "background",
      "class",
      "role",
      "download",
    ],
    // Prefixes id and name, so a note cannot shadow a global or an element the page labels by id.
    SANITIZE_NAMED_PROPS: true,
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    RETURN_DOM: true,
  });
  // DOMPurify answers null when the parse has no body element, as with a leading <frameset>.
  if (!body) return "";
  // The sanitized tree lives in DOMPurify's inert document, so nothing here fetches.
  for (const img of body.querySelectorAll("img")) {
    img.replaceWith(img.getAttribute("alt") ?? "");
  }
  for (const box of body.querySelectorAll("input")) {
    box.setAttribute("aria-label", box.checked ? "Done" : "Not done");
  }
  for (const a of body.querySelectorAll("a")) {
    a.setAttribute("rel", "noopener noreferrer");
  }
  return body.innerHTML;
}

/** A search snippet as text, with each span between U+0002 and U+0003 in a `<mark>`. */
export function renderSnippet(text: string): ReactNode {
  return text.split("\u0002").map((part, i) => {
    if (i === 0) return part.replaceAll("\u0003", "");
    const [hit = "", ...rest] = part.split("\u0003");
    return [createElement("mark", { key: i }, hit), rest.join("")];
  });
}

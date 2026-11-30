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
  const body = DOMPurify.sanitize(marked.parse(source, { async: false }), {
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
    FORBID_ATTR: ["style", "src", "srcset", "poster", "background"],
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    RETURN_DOM: true,
  });
  // The sanitized tree lives in DOMPurify's inert document, so nothing here fetches.
  for (const img of body.querySelectorAll("img")) {
    img.replaceWith(img.getAttribute("alt") ?? "");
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

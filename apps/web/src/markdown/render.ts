import DOMPurify from "dompurify";
import { marked } from "marked";
import { createElement, type ReactNode } from "react";

// https:, mailto: and relative addresses only. Two leading slashes, either way round, name another host.
const ALLOWED_URI = /^(?:https:|mailto:|(?![a-z][a-z\d+.-]*:)(?![\\/]{2}))/i;

// Leading columns of spaces, tabs and quote marks past which marked's lexer overflows its stack (quotes) or turns quadratic (lists).
const MAX_INDENT = 64;

/** Whether a line outside a fence nests past MAX_INDENT. Linear in the source. */
function tooDeep(source: string): boolean {
  // The open fence's character: a ``` line inside a ~~~ fence is code, not a close.
  let fence = "";
  for (const line of source.split("\n")) {
    const mark = /^\s*(`{3}|~{3})/.exec(line)?.[1]?.[0];
    if (mark && (fence === "" || fence === mark))
      fence = fence === "" ? mark : "";
    else if (
      fence === "" &&
      (/^[ \t>]*/.exec(line)?.[0] ?? "").replaceAll("\t", "    ").length >
        MAX_INDENT
    )
      return true;
  }
  return false;
}

/** The source as one paragraph of text, kept as typed. */
function plain(source: string): string {
  const p = document.createElement("p");
  p.className = "plain";
  p.dir = "auto";
  p.textContent = source;
  return p.outerHTML;
}

/**
 * A note's Markdown as HTML that runs nothing, loads nothing and draws no
 * control: every resource attribute is dropped, so an image becomes its alt
 * text, a link keeps only its href, with rel set, and a task box cannot be
 * pressed. A source nested too deep to parse shows as plain text.
 */
export function renderMarkdown(source: string): string {
  try {
    if (!tooDeep(source)) return render(source);
  } catch {
    // marked overflows the stack on nesting the pre-scan cannot see, such as lists nested on one line.
  }
  return plain(source);
}

function render(source: string): string {
  const html = marked.parse(source, {
    async: false,
    // The page's own title is the h1.
    walkTokens: (t) => {
      if (t.type === "heading") t.depth = Math.min(6, t.depth + 1);
    },
  });
  const body = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    // A note shown to another member must not draw controls that look like the app's own.
    FORBID_TAGS: [
      "style",
      "iframe",
      "form",
      "object",
      "embed",
      "meta",
      "base",
      "link",
      "button",
      "select",
      "textarea",
      "dialog",
      "audio",
      "video",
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
      // These take focus, bind to the page's own elements, or hide text from the screen or from a screen reader.
      "tabindex",
      "for",
      "form",
      "popover",
      "popovertarget",
      "popovertargetaction",
      "hidden",
      "inert",
      "title",
    ],
    ALLOW_ARIA_ATTR: false,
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
    if (box.type !== "checkbox") {
      box.remove();
      continue;
    }
    for (const { name } of [...box.attributes])
      if (name !== "type" && name !== "checked") box.removeAttribute(name);
    box.disabled = true;
    box.setAttribute("aria-label", box.checked ? "Done" : "Not done");
  }
  for (const h1 of body.querySelectorAll("h1")) {
    const h2 = body.ownerDocument.createElement("h2");
    h2.append(...h1.childNodes);
    h1.replaceWith(h2);
  }
  for (const block of body.querySelectorAll(
    "p, li, h2, h3, h4, h5, h6, blockquote, th, td",
  )) {
    block.setAttribute("dir", "auto");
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

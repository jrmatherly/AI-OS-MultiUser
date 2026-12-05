// An answer is model output, and a planted note can steer it. It is drawn as React elements built
// from marked's tokens: no HTML is parsed into the page, no address can be clicked, and the only
// attributes are fixed values this file writes.
import { marked, type Token, type Tokens } from "marked";
import { Fragment, createElement as h, type ReactNode } from "react";

export const MAX_CHARS = 1_048_576;
export const MAX_DEPTH = 32;
export const MAX_INDENT = 64;
export const MAX_NOTE_LINKS = 10;

type Options = { noteLink?: (id: string, plain: ReactNode) => ReactNode };
type Walk = { noteLink?: Options["noteLink"]; noteLinks: number };

class TooDeep extends Error {}

/**
 * True when a line's leading run of spaces, tabs and `>` passes MAX_INDENT columns. Linear, and run
 * before the lexer, which is quadratic in time and memory on an indented list and does not throw.
 */
function overIndented(source: string): boolean {
  let run = 0;
  let atStart = true;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c === 10) {
      run = 0;
      atStart = true;
    } else if (atStart && (c === 32 || c === 9 || c === 62)) {
      run += c === 9 ? 4 : 1;
      if (run > MAX_INDENT) return true;
    } else atStart = false;
  }
  return false;
}

// Bidirectional controls and invisible characters, shown as marks so text cannot be reordered or hidden.
const HIDDEN = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const showHidden = (s: string) =>
  s.replace(
    HIDDEN,
    (c) =>
      `\u27E6U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}\u27E7`,
  );

// Entities in running text only; an address keeps its entities as sent. A textarea's content is
// text-only (RCDATA), and the pattern admits nothing but one entity, so no element can be made.
const ENTITY = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi;
let area: HTMLTextAreaElement | undefined;
const decode = (s: string) =>
  s.includes("&")
    ? s.replace(ENTITY, (m) => {
        area ??= document.createElement("textarea");
        area.innerHTML = m;
        return area.value;
      })
    : s;
const text = (s: string) => showHidden(decode(s));

const ALIGN = { left: "left", center: "center", right: "right" } as const;
const cls = (c: Tokens.TableCell) =>
  c.align ? { className: ALIGN[c.align] } : {};
const NOTE =
  /^\/notes\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/;

/** The text, then the whole address in brackets, or the address once when the text already is it. */
function plainLink(
  t: Tokens.Link | Tokens.Image,
  inner: ReactNode,
  what: string,
): ReactNode {
  // bdi keeps an address reading left to right inside right-to-left text.
  if (
    t.text === t.href ||
    `mailto:${t.text}` === t.href ||
    `http://${t.text}` === t.href
  )
    return h("bdi", null, showHidden(t.text));
  return [inner, " (", what, h("bdi", { key: "a" }, showHidden(t.href)), ")"];
}

function link(t: Tokens.Link, inner: ReactNode, w: Walk): ReactNode {
  const plain = plainLink(t, inner, "");
  const id = NOTE.exec(t.href)?.[1];
  if (
    id === undefined ||
    w.noteLink === undefined ||
    w.noteLinks >= MAX_NOTE_LINKS
  )
    return plain;
  w.noteLinks++;
  return w.noteLink(id, plain);
}

function walk(
  tokens: Token[] | undefined,
  depth: number,
  w: Walk,
): ReactNode[] {
  return (tokens ?? []).map((t, i) =>
    h(Fragment, { key: i }, node(t, depth, w)),
  );
}

function node(t: Token, depth: number, w: Walk): ReactNode {
  // A React tree a few thousand deep crashes the tab, which no error boundary catches.
  if (depth > MAX_DEPTH) throw new TooDeep();
  const b = { dir: "auto" as const };
  const kids = (ts: Token[] | undefined) => walk(ts, depth + 1, w);
  switch (t.type) {
    case "space":
      return null;
    case "paragraph":
      return h("p", b, kids(t.tokens));
    // The page has the h1, and each turn and the approval an h2, so an answer starts at h3.
    case "heading":
      return h(`h${Math.max(3, t.depth)}`, b, kids(t.tokens));
    case "text":
      return t.tokens ? kids(t.tokens) : text(t.text);
    case "escape":
      return t.text;
    case "strong":
      return h("strong", null, kids(t.tokens));
    case "em":
      return h("em", null, kids(t.tokens));
    case "del":
      return h("del", null, kids(t.tokens));
    case "codespan":
      return h("code", null, showHidden(t.text));
    case "code": {
      const lang = /^[\w+#.-]{1,20}/.exec(t.lang ?? "")?.[0];
      return h(
        "pre",
        null,
        lang ? h("span", { className: "lang" }, `${lang}\n`) : null,
        h("code", null, showHidden(t.text)),
      );
    }
    case "blockquote":
      return h("blockquote", b, kids(t.tokens));
    case "hr":
      return h("hr");
    case "br":
      return h("br");
    case "list": {
      const items = t.items.map((it: Tokens.ListItem, j: number) =>
        h("li", { key: j, ...b }, kids(it.tokens)),
      );
      // start is the number the lexer read, so a list that resumes after a code block keeps it.
      return t.ordered
        ? h("ol", { start: typeof t.start === "number" ? t.start : 1 }, items)
        : h("ul", null, items);
    }
    case "checkbox":
      return t.checked ? "[x] " : "[ ] ";
    case "table":
      return h(
        "table",
        null,
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            t.header.map((c: Tokens.TableCell, j: number) =>
              h(
                "th",
                { key: j, scope: "col", ...b, ...cls(c) },
                kids(c.tokens),
              ),
            ),
          ),
        ),
        h(
          "tbody",
          null,
          t.rows.map((r: Tokens.TableCell[], j: number) =>
            h(
              "tr",
              { key: j },
              r.map((c, m) =>
                h("td", { key: m, ...b, ...cls(c) }, kids(c.tokens)),
              ),
            ),
          ),
        ),
      );
    case "link":
      return link(t as Tokens.Link, kids(t.tokens), w);
    case "image":
      return plainLink(t as Tokens.Image, showHidden(t.text), "image: ");
    // A model writes this one tag all the time, in table cells above all.
    case "html":
      return /^<br\s*\/?>$/i.test(t.text.trim()) ? h("br") : showHidden(t.text);
    // A link definition, and any token a later marked adds, is shown as written, never dropped.
    default:
      return "raw" in t
        ? h("p", b, showHidden((t as { raw: string }).raw.trim()))
        : null;
  }
}

const plainText = (source: string) =>
  h("div", { className: "markdown plain" }, showHidden(source));

/** One answer as React elements. Too long, too indented, too deep or unparseable: the text as sent. Never throws. */
export function renderAnswer(source: string, opts: Options = {}): ReactNode {
  if (source.length > MAX_CHARS || overIndented(source))
    return plainText(source);
  try {
    const w: Walk = { noteLink: opts.noteLink, noteLinks: 0 };
    return h(
      "div",
      { className: "markdown" },
      walk(marked.lexer(source), 0, w),
    );
  } catch {
    // marked's lexer overflows the stack on deeply nested quotes, lists, emphasis and strikethrough.
    return plainText(source);
  }
}

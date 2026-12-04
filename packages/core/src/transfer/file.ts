import { strToU8 } from "fflate";

// The note routes' cap on a title.
const MAX_TITLE = 1000;

/** The lines between a leading `---` and the next `---`, and the text after. */
function splitFrontMatter(body: string): { block?: string[]; rest: string } {
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return { rest: body };
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (end < 0) return { rest: body };
  return { block: lines.slice(1, end), rest: lines.slice(end + 1).join("\n") };
}

/**
 * `title` from a `title: scalar` line. Every other line is skipped, and so is
 * a title whose value starts an anchor, alias, tag, block scalar or flow
 * collection, opens a quote it does not close, or continues on the next
 * indented line past any blank ones. A flow collection a line leaves open
 * voids the block. Matching outer quotes are dropped; nothing is unescaped.
 */
function frontMatterTitle(block: string[]): string | undefined {
  let title: string | undefined;
  // The last title line's value, until the next line that is not blank shows it does not continue.
  let pending: string | undefined;
  for (const line of block) {
    if (/^[ \t]*$/.test(line)) continue;
    // An open flow runs on to later lines, so a `title:` among them is not a key.
    if (
      /^(?:[^:#]*:|[ \t]*-)[ \t]+[[{]/.test(line) &&
      !/[\]}]$/.test(line.trimEnd())
    ) {
      return undefined;
    }
    if (/^[ \t]/.test(line)) {
      pending = undefined;
      continue;
    }
    title = pending ?? title;
    pending = undefined;
    const v = /^title:[ \t]+(\S(?:.*\S)?)[ \t]*$/.exec(line)?.[1];
    if (v === undefined || /^[&*!|>[{]/.test(v)) continue;
    const quoted = /^(".*"|'.*')$/.test(v);
    if (/^["']/.test(v) && !quoted) continue;
    pending = quoted ? v.slice(1, -1) : v;
  }
  return pending ?? title;
}

// A UTF-16 cut that does not split a surrogate pair.
const truncate = (s: string) =>
  s.length <= MAX_TITLE
    ? s
    : s.slice(
        0,
        (s.codePointAt(MAX_TITLE - 1) ?? 0) > 0xffff
          ? MAX_TITLE - 1
          : MAX_TITLE,
      );

/**
 * The title an import gives `body` at `path`: the front matter title, else the
 * first `#` heading, else the file name without `.md`. A heading or file name
 * past 1,000 characters is truncated; a front matter title past it is
 * undefined, and the file is refused.
 */
export function titleOf(path: string, body: string): string | undefined {
  const { block, rest } = splitFrontMatter(body);
  const explicit = block && frontMatterTitle(block);
  if (explicit !== undefined) {
    return explicit.length > MAX_TITLE ? undefined : explicit;
  }
  // No lazy capture and no trailing-space pattern: either backtracks quadratically on a long line.
  const heading = /^#[ \t]+(\S.*)$/m.exec(rest)?.[1]?.trimEnd();
  return truncate(heading ?? (path.split("/").pop() as string).slice(0, -3));
}

/**
 * The file an import reads back as `title` and `body` at `path`. A title the
 * import would not derive goes first as front matter, which then stays in the
 * imported body. Front matter holds one line, so a title with a line break
 * goes without it and comes back as derived.
 */
export function fileOf(path: string, title: string, body: string): Uint8Array {
  const plain = titleOf(path, body) === title || /[\r\n]/.test(title);
  return strToU8(plain ? body : `---\ntitle: "${title}"\n---\n${body}`);
}

import { useMemo } from "react";
import { renderMarkdown } from "./render";

/** The one place the UI injects HTML, and only `renderMarkdown`'s. */
export function Markdown({ source }: { source: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  return (
    // biome-ignore lint/security/noDangerouslySetInnerHtml: renderMarkdown's output is sanitized.
    <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

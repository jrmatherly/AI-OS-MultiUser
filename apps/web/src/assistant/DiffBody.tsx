import { Fragment, type JSX, type ReactNode } from "react";
import type { DiffLine } from "./diff";
import { pieces } from "./whitespace";

const GLYPH = { spaces: "·", tabs: "→", break: "⏎" } as const;
const SIGN: Record<DiffLine["kind"], string> = {
  same: " ",
  added: "+",
  removed: "-",
};

/** A value someone else wrote: text only, left to right, its whitespace kept. */
export const V = ({ children }: { children: ReactNode }): JSX.Element => (
  <span className="value" dir="ltr">
    {children}
  </span>
);

// The glyphs come from CSS on an aria-hidden element, so the text holds only the characters sent.
export const marked = (text: string): ReactNode =>
  pieces(text).map((p, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: entries repeat, and the list never reorders.
    <Fragment key={i}>
      {p.kind === "text" ? (
        p.text
      ) : (
        <span className="ws">
          <span
            aria-hidden="true"
            data-mark={
              GLYPH[p.kind].repeat(p.count) +
              (p.kind === "break" ? "" : p.count)
            }
          />
          {p.text}
        </span>
      )}
    </Fragment>
  ));

/** The lines of a diff, the added ones with their whitespace marked. */
export function DiffBody(props: { lines: DiffLine[] }): JSX.Element {
  return (
    <ol className="diff">
      {props.lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: entries repeat, and the list never reorders.
        <li key={i} className={l.kind}>
          <span className="sign">{SIGN[l.kind]}</span>
          <V>{l.kind === "added" ? marked(l.text) : l.text}</V>
        </li>
      ))}
    </ol>
  );
}

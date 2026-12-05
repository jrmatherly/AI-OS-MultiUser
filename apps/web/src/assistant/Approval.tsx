import {
  Fragment,
  type JSX,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ALLOW,
  APPROVAL_ADDRESSES,
  APPROVAL_CREATE,
  APPROVAL_MARKUP,
  APPROVAL_NOT_CLICKABLE,
  APPROVAL_NOT_COMPARED,
  APPROVAL_ORG,
  APPROVAL_OTHER_TEAM,
  APPROVAL_PERSONAL,
  APPROVAL_READ_PERSONAL,
  APPROVAL_SETTLED,
  APPROVAL_UPDATE,
  approvalLineBreaks,
  approvalNumber,
  approvalTeam,
  approvalTime,
  approvalWhitespace,
  DONT_ALLOW,
  MORE_TIME,
} from "../copy";
import type { ApprovalEvent } from "./api";
import { type DiffLine, diffLines } from "./diff";
import { pieces, tally } from "./whitespace";

const GLYPH = { spaces: "·", tabs: "→", break: "⏎" } as const;
const SIGN: Record<DiffLine["kind"], string> = {
  same: " ",
  added: "+",
  removed: "-",
};

/** A value from the event: text only, left to right, its whitespace kept. */
const V = ({ children }: { children: ReactNode }) => (
  <span className="value" dir="ltr">
    {children}
  </span>
);

// The glyphs come from CSS on an aria-hidden element, so the text holds only the characters sent.
const marked = (text: string) =>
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

/** One line for an unchanged value, or the old and the new. */
const field = (old: string | null, now: string) =>
  old !== null && old !== now ? (
    <>
      <p>
        <span className="sign">-</span>
        <V>{old}</V>
      </p>
      <p>
        <span className="sign">+</span>
        <V>{marked(now)}</V>
      </p>
    </>
  ) : (
    <p>
      <V>{marked(now)}</V>
    </p>
  );

const isMarkup = (link: string) => link.trim().startsWith("<");

function LinkList(props: { heading: string; links: string[] }) {
  if (props.links.length === 0) return null;
  return (
    <>
      <h4>{props.heading}</h4>
      <ul>
        {props.links.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries repeat, and the list never reorders.
          <li key={i}>
            <V>{l}</V>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Seconds left, counted down from `seconds` once a minute. */
function useSecondsLeft(seconds: number, running: boolean) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    setLeft(seconds);
    if (!running) return;
    const end = Date.now() + seconds * 1000;
    const t = setInterval(
      () => setLeft(Math.max(0, (end - Date.now()) / 1000)),
      60_000,
    );
    return () => clearInterval(t);
  }, [seconds, running]);
  return left;
}

/** A change the assistant wants to make to a note, shown before it is written. */
export function Approval(props: {
  event: ApprovalEvent;
  index: number;
  live: boolean;
  onAnswer: (allow: boolean) => Promise<void>;
  onMoreTime: () => Promise<void>;
}): JSX.Element {
  const { event } = props;
  const heading =
    event.tool === "create_note" ? APPROVAL_CREATE : APPROVAL_UPDATE;
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (props.live) ref.current?.focus();
  }, [props.live]);
  const left = useSecondsLeft(event.seconds, event.settled === undefined);

  if (event.settled !== undefined) {
    return (
      <p className="approval">
        {heading} <V>{event.path}</V> <V>{event.title}</V>{" "}
        {APPROVAL_SETTLED[event.settled]}
      </p>
    );
  }

  const where =
    event.scope === "org"
      ? APPROVAL_ORG
      : event.scope === "personal"
        ? APPROVAL_PERSONAL
        : event.teamName === undefined
          ? APPROVAL_OTHER_TEAM
          : approvalTeam(event.teamName);
  const { lines, compared } = diffLines(event.before, event.after);
  const n = tally([
    ...lines.filter((l) => l.kind === "added").map((l) => l.text),
    event.title,
    event.path,
  ]);

  return (
    <section className="approval">
      <h3 ref={ref} tabIndex={-1}>
        {heading}
      </h3>
      <p>
        <V>{where}</V>
      </p>
      <p>{approvalNumber(props.index)}</p>
      {field(event.beforePath, event.path)}
      {field(event.beforeTitle, event.title)}
      {n.tabs + n.runs > 0 && <p>{approvalWhitespace(n.tabs, n.runs)}</p>}
      {n.breaks > 0 && <p>{approvalLineBreaks(n.breaks)}</p>}
      {!compared && <p>{APPROVAL_NOT_COMPARED}</p>}
      <ol className="diff">
        {lines.map((l, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries repeat, and the list never reorders.
          <li key={i} className={l.kind}>
            <span className="sign">{SIGN[l.kind]}</span>
            <V>{l.kind === "added" ? marked(l.text) : l.text}</V>
          </li>
        ))}
      </ol>
      <LinkList
        heading={APPROVAL_ADDRESSES}
        links={event.links.filter((l) => !isMarkup(l))}
      />
      <LinkList
        heading={APPROVAL_MARKUP}
        links={event.links.filter(isMarkup)}
      />
      {event.links.length > 0 && <p>{APPROVAL_NOT_CLICKABLE}</p>}
      {event.personal && <p>{APPROVAL_READ_PERSONAL}</p>}
      <p>{approvalTime(left)}</p>
      <div className="buttons">
        {!event.extended && (
          <button
            type="button"
            className="secondary"
            onClick={() => void props.onMoreTime()}
          >
            {MORE_TIME}
          </button>
        )}
        <button
          type="button"
          className="secondary"
          onClick={() => void props.onAnswer(false)}
        >
          {DONT_ALLOW}
        </button>
        <button type="button" onClick={() => void props.onAnswer(true)}>
          {ALLOW}
        </button>
      </div>
    </section>
  );
}

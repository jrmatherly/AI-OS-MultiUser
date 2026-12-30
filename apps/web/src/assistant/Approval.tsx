import { type JSX, useEffect, useMemo, useRef, useState } from "react";
import {
  ALLOW,
  APPROVAL_ADDRESSES,
  APPROVAL_AUTOMATION,
  APPROVAL_CREATE,
  APPROVAL_MARKUP,
  APPROVAL_NOT_CLICKABLE,
  APPROVAL_NOT_COMPARED,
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
  words,
} from "../copy";
import type { ApprovalEvent } from "./api";
import { DiffBody, marked, V } from "./DiffBody";
import { diffLines } from "./diff";
import { tally } from "./whitespace";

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

/** Seconds left, counted down from `seconds`, read again just past each whole minute. `restart` changing starts it again. */
function useSecondsLeft(seconds: number, running: boolean, restart: unknown) {
  const [left, setLeft] = useState(seconds);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an extension sends the same seconds again, so `restart` is what restarts it.
  useEffect(() => {
    setLeft(seconds);
    if (!running) return;
    const end = Date.now() + seconds * 1000;
    // 1 ms past the boundary, so 60 s left reads as under a minute, as the rounded-up sentence changes there.
    const wait = (ms: number) => (ms % 60_000) + 1;
    let t = setTimeout(
      function tick() {
        const ms = end - Date.now();
        setLeft(Math.max(0, ms / 1000));
        if (ms > 0) t = setTimeout(tick, wait(ms));
      },
      wait(seconds * 1000),
    );
    return () => clearTimeout(t);
  }, [seconds, running, restart]);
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
  const left = useSecondsLeft(
    event.seconds,
    event.settled === undefined,
    event.extended,
  );
  const { lines, compared } = useMemo(
    () => diffLines(event.before, event.after),
    [event.before, event.after],
  );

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
      ? words().APPROVAL_ORG
      : event.scope === "personal"
        ? APPROVAL_PERSONAL
        : event.teamName === undefined
          ? APPROVAL_OTHER_TEAM
          : approvalTeam(event.teamName);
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
      <p dir="ltr">{where}</p>
      {event.automation && <p>{APPROVAL_AUTOMATION}</p>}
      <p>{approvalNumber(props.index)}</p>
      {n.tabs + n.runs > 0 && <p>{approvalWhitespace(n.tabs, n.runs)}</p>}
      {n.breaks > 0 && <p>{approvalLineBreaks(n.breaks)}</p>}
      {!compared && <p>{APPROVAL_NOT_COMPARED}</p>}
      {field(event.beforePath, event.path)}
      {field(event.beforeTitle, event.title)}
      <DiffBody lines={lines} />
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

import { type JSX, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { DiffBody, marked, V } from "../assistant/DiffBody";
import { diffLines } from "../assistant/diff";
import { tally } from "../assistant/whitespace";
import {
  APPROVAL_NOT_COMPARED,
  approvalWhitespace,
  ONLY_OWNER,
  SKILL_CAME_WITH_SERVER,
  SKILL_CHANGE_ENDS,
  SKILL_EVERYONE,
  SKILL_IN_USE_NOW,
  SKILL_NOT_PERSONAL,
  SKILL_ORG_WRITERS,
  SKILL_PERSONAL,
  SKILL_STOP_ENDS,
  SKILL_THIS_VERSION,
  STOP_SKILL,
  skillSentBy,
  skillVersionHeading,
  TURN_DOWN,
  turnDownMeans,
  USE_SHIPPED,
  words,
} from "../copy";
import { isStandalone } from "../desktop";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";

export type Audience = "everyone" | "org-writers";
type Uses = { personal: boolean; audience: Audience };

/** `GET /api/skills/:name/versions/:version`. */
export type Review = {
  name: string;
  version: number;
  description: string;
  body: string;
  personal: boolean;
  audience: Audience;
  authorId: string | null;
  authorName: string | null;
  createdAt: string | null;
  shown: {
    before: string | null;
    after: string;
    beforeDescription: string | null;
    description: string;
  };
  uses: { before: Uses | null; after: Uses };
  waiting: boolean;
  inUse: number | null;
  shipped: boolean;
  mayApprove: boolean;
};

export type Decision = keyof ReturnType<typeof words>["skillDecided"];

/** The refusal's own sentence for a 400 SKILL_INVALID, or the usual message. */
export function skillRefusal(e: unknown): string {
  const field =
    e instanceof ApiError && e.code === "SKILL_INVALID"
      ? (e.body as { error?: { field?: string } } | null)?.error?.field
      : undefined;
  const { SKILL_REFUSED } = words();
  return field !== undefined && Object.hasOwn(SKILL_REFUSED, field)
    ? SKILL_REFUSED[field as keyof typeof SKILL_REFUSED]
    : errorMessage(e);
}

const usesLines = (u: Uses) => [
  u.personal ? SKILL_PERSONAL : SKILL_NOT_PERSONAL,
  // Alone, both audiences are the one person.
  ...(isStandalone()
    ? []
    : [u.audience === "everyone" ? SKILL_EVERYONE : SKILL_ORG_WRITERS]),
];

/** One list of what a version uses. A line that differs from `against` is drawn as an added line is. */
function UsesList(props: {
  heading: string;
  uses: Uses;
  against: Uses | null;
}) {
  const old = props.against === null ? null : usesLines(props.against);
  return (
    <>
      <h2>{props.heading}</h2>
      <ul className="diff">
        {usesLines(props.uses).map((line, i) => {
          const added = old !== null && old[i] !== line;
          return (
            <li key={line} className={added ? "added" : "same"}>
              <span className="sign">{added ? "+" : " "}</span>
              <span>{line}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** One version of a skill, against the version in use, with an owner's buttons. */
export function SkillReview(props: {
  review: Review;
  onDecide: (d: Decision) => Promise<void>;
}): JSX.Element {
  const r = props.review;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { lines, compared } = useMemo(
    () => diffLines(r.shown.before, r.shown.after),
    [r.shown.before, r.shown.after],
  );
  const n = tally(lines.filter((l) => l.kind === "added").map((l) => l.text));

  async function decide(d: Decision) {
    setBusy(true);
    setDone(null);
    setError(null);
    try {
      await props.onDecide(d);
      setDone(words().skillDecided[d](r.version, r.name));
    } catch (e) {
      setError(skillRefusal(e));
    } finally {
      setBusy(false);
    }
  }

  const decision = (d: Decision, label: string, why?: string) => (
    <div className="decision">
      <button
        type="button"
        className={d === "approve" ? undefined : "secondary"}
        disabled={busy}
        onClick={() => void decide(d)}
      >
        {label}
      </button>
      {why !== undefined && <p>{why}</p>}
    </div>
  );
  const ends = r.inUse === null ? undefined : SKILL_CHANGE_ENDS;
  const { beforeDescription: oldDescription, description } = r.shown;

  return (
    <>
      <h1 tabIndex={-1} ref={focusOnMount}>
        {skillVersionHeading(r.version, r.name)}
      </h1>
      <p>
        {r.version === 0 || r.createdAt === null
          ? SKILL_CAME_WITH_SERVER
          : skillSentBy(
              r.authorName,
              new Date(r.createdAt).toLocaleDateString(),
            )}
      </p>
      <p>{words().SKILL_APPROVE_MEANS}</p>
      {oldDescription !== null && oldDescription !== description ? (
        <>
          <p className="removed">
            <span className="sign">-</span>
            <V>{oldDescription}</V>
          </p>
          <p className="added">
            <span className="sign">+</span>
            <V>{marked(description)}</V>
          </p>
        </>
      ) : (
        <p>
          <V>{marked(description)}</V>
        </p>
      )}
      {r.uses.before !== null && (
        <UsesList
          heading={SKILL_IN_USE_NOW}
          uses={r.uses.before}
          against={null}
        />
      )}
      <UsesList
        heading={SKILL_THIS_VERSION}
        uses={r.uses.after}
        against={r.uses.before}
      />
      {n.tabs + n.runs > 0 && <p>{approvalWhitespace(n.tabs, n.runs)}</p>}
      {!compared && <p>{APPROVAL_NOT_COMPARED}</p>}
      <DiffBody lines={lines} />
      {done !== null && <p role="status">{done}</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {r.mayApprove ? (
        <div className="buttons">
          {r.version !== r.inUse &&
            decision("approve", words().APPROVE_SKILL, ends)}
          {r.waiting && decision("refuse", TURN_DOWN, turnDownMeans(r.name))}
          {r.inUse !== null &&
            decision("withdraw", STOP_SKILL, SKILL_STOP_ENDS)}
          {/* On version 0 itself, Approve is this button. */}
          {r.shipped &&
            r.inUse !== 0 &&
            r.version !== 0 &&
            decision("shipped", USE_SHIPPED, ends)}
        </div>
      ) : (
        <p>{ONLY_OWNER}</p>
      )}
    </>
  );
}

const skillPath = (name: string) => `/api/skills/${encodeURIComponent(name)}`;

const DECIDE: Record<Decision, (r: Review) => Promise<unknown>> = {
  approve: (r) => post(`${skillPath(r.name)}/approve`, { version: r.version }),
  shipped: (r) => post(`${skillPath(r.name)}/approve`, { version: 0 }),
  refuse: (r) => post(`${skillPath(r.name)}/versions/${r.version}/refuse`, {}),
  withdraw: (r) => post(`${skillPath(r.name)}/withdraw`, {}),
};

/** `/skills/:name/:version`. */
export function SkillVersion() {
  const { name = "", version = "" } = useParams();
  const [review, setReview] = useState<Review | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api<Review>(`${skillPath(name)}/versions/${encodeURIComponent(version)}`);

  // biome-ignore lint/correctness/useExhaustiveDependencies: load reads only name and version.
  useEffect(() => {
    load().then(setReview, (e) =>
      e instanceof ApiError && e.status === 404
        ? setMissing(true)
        : setError(errorMessage(e)),
    );
  }, [name, version]);

  if (missing) return <NotFound />;
  return (
    <main className="wide approval">
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {review !== null && (
        <SkillReview
          review={review}
          onDecide={async (d) => {
            await DECIDE[d](review);
            setReview(await load());
          }}
        />
      )}
    </main>
  );
}

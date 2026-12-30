import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import { AnswerBoundary } from "../assistant/AnswerBoundary";
import { renderAnswer } from "../assistant/answer";
import { noteLink } from "../assistant/NoteLink";
import {
  ANSWER_HIDDEN,
  ANSWER_LOCKED,
  ANSWER_LOCKED_OWN,
  answersKept,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
  SPEAKER_ASSISTANT,
  scheduled,
} from "../copy";
import type { Status } from "../personal";
import { FinishAnswer } from "./FinishAnswer";
import { Alerts } from "./Members";
import { NoteViewLoading } from "./NoteView";
import { NotFound } from "./NotFound";
import { focusOnMount, PersonalUnlock } from "./PersonalUnlock";
import { dueLine, useListing } from "./Schedules";

/** `/scheduled/answers/:run`: one answer. Reading it marks it as opened. */
export function ScheduleAnswer() {
  const { run } = useParams();
  // By its run, so that going from one answer to another reads the list afresh.
  return <Answer key={run} id={run} />;
}

function Answer({ id }: { id?: string }) {
  const {
    listing,
    missing,
    error: loadError,
    reload,
  } = useListing({ poll: true });
  const [answer, setAnswer] = useState<string | null>(null);
  /** The personal space's, while the unlock page stands here: for an answer that opens only then, or to finish one. */
  const [locked, setLocked] = useState<Status | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Whether the run went while the page was open: then its end is said too. */
  const [watched, setWatched] = useState(false);

  const run = listing?.runs.find((r) => r.id === id);
  const schedule = listing?.schedules.find((s) => s.id === run?.scheduleId);
  if (run?.outcome === null && !watched) setWatched(true);
  const readable = run?.outcome === "done" && !run.hidden;
  const read = useCallback(async () => {
    try {
      const r = await api<{ answer: string }>(`/api/schedules/runs/${id}`);
      setAnswer(r.answer);
      setLocked(null);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGone(true);
      else if (e instanceof ApiError && e.status === 423)
        await api<Status>("/api/personal/status").then(setLocked, (err) =>
          setError(errorMessage(err)),
        );
      else setError(errorMessage(e));
    }
  }, [id]);
  useEffect(() => {
    if (readable) void read();
  }, [read, readable]);

  /** Shows the unlock page while the space is locked, and else reads the page again. Rejects when the status cannot be read. */
  async function unlock() {
    const status = await api<Status>("/api/personal/status");
    if (!status.unlocked) return setLocked(status);
    await reload();
    if (answer === null) return read();
    setLocked(null);
    setError(null);
  }

  if (missing || gone) return <NotFound />;
  if (listing === null) return <NoteViewLoading error={loadError} />;
  if (run === undefined || schedule === undefined) return <NotFound />;
  if (locked !== null)
    return (
      <>
        {answer === null && (
          <aside className="notice unseen">
            <p role="alert">
              {run.kind === "finish" ? ANSWER_LOCKED_OWN : ANSWER_LOCKED}
            </p>
          </aside>
        )}
        <Alerts errors={[error]} />
        <PersonalUnlock
          status={locked}
          reload={() => {
            unlock().catch((e) => setError(errorMessage(e)));
          }}
        />
      </>
    );
  return (
    <main className="wide">
      <p className="crumb">
        <Link to="/scheduled">{scheduled(0)}</Link>
      </p>
      <h1 tabIndex={-1} ref={focusOnMount}>
        {schedule.name}
      </h1>
      <p className="meta">{dueLine(run, schedule.zone)}</p>
      <Alerts errors={[loadError, error]} />
      {run.hidden && <p>{ANSWER_HIDDEN}</p>}
      {(run.outcome !== "done" || watched) && (
        <p role="status">
          {run.outcome === null ? RUN_RUNNING : RUN_OUTCOME[run.outcome]}
          {run.reason !== null && ` · ${RUN_REASON[run.reason]}`}
        </p>
      )}
      {readable && answer !== null && (
        <>
          <h2>{SPEAKER_ASSISTANT}</h2>
          <AnswerBoundary>{renderAnswer(answer, { noteLink })}</AnswerBoundary>
          <FinishAnswer
            run={run}
            space={listing.space}
            going={listing.runs.some((r) => r.outcome === null)}
            unlock={unlock}
            reload={() => reload(true)}
          />
          <p>{answersKept(listing.keepDays)}</p>
        </>
      )}
    </main>
  );
}

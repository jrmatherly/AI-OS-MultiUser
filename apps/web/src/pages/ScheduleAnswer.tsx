import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import { AnswerBoundary } from "../assistant/AnswerBoundary";
import { renderAnswer } from "../assistant/answer";
import { noteLink } from "../assistant/NoteLink";
import {
  ANSWER_HIDDEN,
  ANSWER_LOCKED,
  answersKept,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
  SPEAKER_ASSISTANT,
  scheduled,
} from "../copy";
import type { Status } from "../personal";
import { Alerts } from "./Members";
import { NoteViewLoading } from "./NoteView";
import { NotFound } from "./NotFound";
import { focusOnMount, PersonalUnlock } from "./PersonalUnlock";
import { dueLine, useListing } from "./Schedules";

/** `/scheduled/answers/:run`: one answer. Reading it marks it as opened. */
export function ScheduleAnswer() {
  const { run: id } = useParams();
  const { listing, missing, error: loadError } = useListing();
  const [answer, setAnswer] = useState<string | null>(null);
  /** The personal space's, when the answer opens only once that is unlocked. */
  const [locked, setLocked] = useState<Status | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = listing?.runs.find((r) => r.id === id);
  const schedule = listing?.schedules.find((s) => s.id === run?.scheduleId);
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

  if (missing || gone) return <NotFound />;
  if (listing === null) return <NoteViewLoading error={loadError} />;
  if (run === undefined || schedule === undefined) return <NotFound />;
  if (locked !== null)
    return (
      <>
        <aside className="notice unseen">
          <p role="alert">{ANSWER_LOCKED}</p>
        </aside>
        <Alerts errors={[error]} />
        <PersonalUnlock status={locked} reload={read} />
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
      <Alerts errors={[error]} />
      {run.hidden && <p>{ANSWER_HIDDEN}</p>}
      {run.outcome !== "done" && (
        <p>
          {run.outcome === null ? RUN_RUNNING : RUN_OUTCOME[run.outcome]}
          {run.reason !== null && ` · ${RUN_REASON[run.reason]}`}
        </p>
      )}
      {answer !== null && (
        <>
          <h2>{SPEAKER_ASSISTANT}</h2>
          <AnswerBoundary>{renderAnswer(answer, { noteLink })}</AnswerBoundary>
          <p>{answersKept(listing.keepDays)}</p>
        </>
      )}
    </main>
  );
}

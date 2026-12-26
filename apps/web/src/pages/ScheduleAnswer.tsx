import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import { AnswerBoundary } from "../assistant/AnswerBoundary";
import { renderAnswer } from "../assistant/answer";
import { noteLink } from "../assistant/NoteLink";
import {
  ANSWER_HIDDEN,
  answersKept,
  RUN_OUTCOME,
  RUN_REASON,
  RUN_RUNNING,
  SPEAKER_ASSISTANT,
  scheduled,
} from "../copy";
import { Alerts } from "./Members";
import { NoteViewLoading } from "./NoteView";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { inZone, useListing } from "./Schedules";

/** `/scheduled/answers/:run`: one answer, which reading it marks as opened. */
export function ScheduleAnswer() {
  const { run: id } = useParams();
  const { listing, missing, error: loadError } = useListing();
  const [answer, setAnswer] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = listing?.runs.find((r) => r.id === id);
  const schedule = listing?.schedules.find((s) => s.id === run?.scheduleId);
  const readable = run?.outcome === "done" && !run.hidden;
  useEffect(() => {
    if (!readable) return;
    api<{ answer: string }>(`/api/schedules/runs/${id}`).then(
      (r) => setAnswer(r.answer),
      (e) =>
        e instanceof ApiError && e.status === 404
          ? setGone(true)
          : setError(errorMessage(e)),
    );
  }, [id, readable]);

  if (missing || gone) return <NotFound />;
  if (listing === null) return <NoteViewLoading error={loadError} />;
  if (run === undefined || schedule === undefined) return <NotFound />;
  return (
    <main className="wide">
      <p className="crumb">
        <Link to="/scheduled">{scheduled(0)}</Link>
      </p>
      <h1 tabIndex={-1} ref={focusOnMount}>
        {schedule.name}
      </h1>
      <p className="meta">{inZone(run.dueAt, schedule.zone)}</p>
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

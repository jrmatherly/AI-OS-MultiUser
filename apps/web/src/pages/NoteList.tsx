import { useContext, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import { GO_TO_SCHEDULED, NOTES_ANSWER_WAITS, vaultLine } from "../copy";
import {
  canWrite,
  type NoteSummary,
  notePath,
  scopeName,
  scopePath,
  scopeQuery,
  useScope,
} from "../notes";
import { Relock } from "../personal";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import type { Listing } from "./Schedules";
import { useMe } from "./Shell";
import { TeamActivity } from "./Teams";

/** The notes `GET /api/notes` answers for `query`. `missing`: there is no such space. */
export function useNotes(query: string) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const relock = useContext(Relock);

  useEffect(() => {
    setNotes(null);
    setError(null);
    setMissing(false);
    api<{ notes: NoteSummary[] }>(`/api/notes?${query}`).then(
      (r) => setNotes(r.notes),
      (e) =>
        e instanceof ApiError && e.status === 404
          ? setMissing(true)
          : e instanceof ApiError && e.status === 423
            ? relock()
            : setError(errorMessage(e)),
    );
  }, [query, relock]);
  return { notes, error, missing };
}

export function Notes({ notes }: { notes: NoteSummary[] }) {
  return (
    <ul className="notes" aria-label="Notes">
      {notes.map((n) => (
        <li key={n.id}>
          <Link to={notePath(n)}>{n.title}</Link>
          <span className="path">{n.path}</span>
        </li>
      ))}
    </ul>
  );
}

/** The notes of the space the route names. Those of the Automation folder are on its own page. */
export function NoteList() {
  const me = useMe();
  const scope = useScope();
  const { notes: all, error, missing } = useNotes(scopeQuery(scope));
  const notes = all?.filter((n) => !n.automation) ?? null;

  // Only the personal list is a screen the unlock page gives way to.
  const personal = scope.scope === "personal";
  const runsOn = me.newAnswers !== null;
  const [vault, setVault] = useState<string | null>(null);
  const [waits, setWaits] = useState(false);
  useEffect(() => {
    setVault(null);
    setWaits(false);
    if (!personal) return;
    // A failed read of either shows nothing: the list does not wait on it.
    if (runsOn) {
      api<Listing>("/api/schedules").then(
        ({ runs }) => setWaits(runs.some((r) => r.waits)),
        () => {},
      );
    }
    api<{ enabled: boolean; notes: number }>("/api/vault").then(
      (v) => {
        if (v.notes > 0) {
          setVault(vaultLine(v.notes, v.enabled, location.protocol === "app:"));
        }
      },
      () => {},
    );
  }, [personal, runsOn]);

  const name = scopeName(scope, me);
  if (missing || name === undefined) return <NotFound />;
  const base = scopePath(scope);
  return (
    <main className="wide">
      <h1
        tabIndex={personal ? -1 : undefined}
        ref={personal ? focusOnMount : undefined}
      >
        {name}
      </h1>
      <p className="actions">
        {canWrite(me, scope) && (
          <Link className="button" to={`${base}/new`}>
            New note
          </Link>
        )}
        <Link to={`${base}/transfer`}>Import or export</Link>
      </p>
      {waits && (
        <p>
          {NOTES_ANSWER_WAITS} <Link to="/scheduled">{GO_TO_SCHEDULED}</Link>
        </p>
      )}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notes !== null && notes.length === 0 && <p>No notes yet.</p>}
      {notes !== null && notes.length > 0 && <Notes notes={notes} />}
      {vault !== null && <p>{vault}</p>}
      {scope.scope === "team" && <TeamActivity teamId={scope.teamId} />}
    </main>
  );
}

import { useContext, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import { Markdown } from "../markdown/Markdown";
import {
  canWrite,
  type Note,
  notePath,
  noteScope,
  type Revision,
  scopeName,
  scopePath,
  useScope,
} from "../notes";
import { lockedOut, Relock } from "../personal";
import { describeClient } from "./consent-details";
import { NotFound } from "./NotFound";
import { useMe } from "./Shell";

/** A note's id from the route, and the note, or "missing" for one the server answers 404 to. */
export function useNote(): [Note | null | "missing", string | null] {
  const { id = "" } = useParams();
  const [note, setNote] = useState<Note | null | "missing">(null);
  const [error, setError] = useState<string | null>(null);
  const relock = useContext(Relock);
  const personal = useScope().scope === "personal";
  useEffect(() => {
    setNote(null);
    setError(null);
    api<Note>(`/api/notes/${encodeURIComponent(id)}`).then(
      setNote,
      async (e) =>
        (await lockedOut(e, personal))
          ? relock()
          : e instanceof ApiError && e.status === 404
            ? setNote("missing")
            : setError(errorMessage(e)),
    );
  }, [id, relock, personal]);
  return [note, error];
}

/** Blank while the note loads, or the reason it did not. */
export function NoteViewLoading({ error }: { error: string | null }) {
  return (
    <main className="wide">
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </main>
  );
}

export function NoteView() {
  const me = useMe();
  const [note, error] = useNote();
  if (note === "missing") return <NotFound />;
  if (note === null) return <NoteViewLoading error={error} />;
  const scope = noteScope(note);
  return (
    <main className="wide">
      <p className="crumb">
        <Link to={scopePath(scope)}>{scopeName(scope, me) ?? "Back"}</Link>
      </p>
      <h1>{note.title}</h1>
      <p className="meta">
        <span className="path">{note.path}</span> · revision {note.revision},{" "}
        {new Date(note.updatedAt).toLocaleString()}
      </p>
      {canWrite(me, note) && (
        <p className="actions">
          <Link className="button" to={`${notePath(note)}/edit`}>
            Edit
          </Link>
        </p>
      )}
      <Markdown source={note.body} />
      <Revisions id={note.id} />
    </main>
  );
}

function Revisions({ id }: { id: string }) {
  const me = useMe();
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    api<{ revisions: Revision[] }>(
      `/api/notes/${encodeURIComponent(id)}/revisions`,
    ).then(
      (r) => setRevisions(r.revisions),
      (e) => setError(errorMessage(e)),
    );
  }, [id]);
  return (
    <section aria-labelledby="revisions">
      <h2 id="revisions">Revisions</h2>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <ul className="activity" aria-label="Revisions">
        {revisions.map((r) => (
          <li key={r.revision}>
            Revision {r.revision}, {new Date(r.createdAt).toLocaleString()}
            {r.authorId === me.user.id && ", by you"}
            {r.client !== undefined &&
              ` via ${describeClient(r.client, "").identifiesAs}`}
          </li>
        ))}
      </ul>
    </section>
  );
}

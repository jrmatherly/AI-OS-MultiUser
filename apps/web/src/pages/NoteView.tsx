import { useContext, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, errorMessage } from "../api/client";
import { Markdown } from "../markdown/Markdown";
import {
  canWrite,
  type Note,
  notePath,
  noteScope,
  scopeName,
  scopePath,
  useScope,
} from "../notes";
import { lockedOut, Relock } from "../personal";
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
    </main>
  );
}

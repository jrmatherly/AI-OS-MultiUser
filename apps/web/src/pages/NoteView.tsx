import { useContext, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import {
  MOVE,
  MOVE_IN,
  MOVE_OUT,
  MOVING_IN,
  MOVING_OUT,
  moveInQuestion,
  moveOutQuestion,
} from "../copy";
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
import { FolderContext, lockedOut, Relock } from "../personal";
import { Ask, FolderMark, folderClosed } from "./AutomationFolder";
import { describeClient } from "./consent-details";
import { Alerts } from "./Members";
import { NotFound } from "./NotFound";
import { useMe } from "./Shell";

/**
 * The note the route names, or "missing" for one the server answers 404 to,
 * and why it could not be read. A personal note that an address outside the
 * personal area names opens inside it, where its folder is known.
 */
export function useNote(): [
  Note | null | "missing",
  string | null,
  (note: Note) => void,
] {
  const { id = "" } = useParams();
  const [note, setNote] = useState<Note | null | "missing">(null);
  const [error, setError] = useState<string | null>(null);
  const relock = useContext(Relock);
  const personal = useScope().scope === "personal";
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    let left = false;
    setNote(null);
    setError(null);
    api<Note>(`/api/notes/${encodeURIComponent(id)}`).then(
      (n) => {
        if (n.scope !== "personal" || personal) setNote(n);
        else if (!left) navigate(`/personal${pathname}`, { replace: true });
      },
      async (e) =>
        (await lockedOut(e, personal))
          ? relock()
          : e instanceof ApiError && e.status === 404
            ? setNote("missing")
            : setError(errorMessage(e)),
    );
    return () => {
      left = true;
    };
  }, [id, relock, personal, pathname, navigate]);
  // A move may answer once another note is on the page.
  const moved = (n: Note) =>
    setNote((now) =>
      now !== null && now !== "missing" && now.id === n.id ? n : now,
    );
  return [note, error, moved];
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
  const [note, error, setNote] = useNote();
  if (note === "missing") return <NotFound />;
  if (note === null) return <NoteViewLoading error={error} />;
  const scope = noteScope(note);
  return (
    <main className="wide">
      <p className="crumb">
        <Link to={scopePath(scope)}>{scopeName(scope, me) ?? "Back"}</Link>
      </p>
      <h1 tabIndex={-1}>{note.title}</h1>
      <p className="meta">
        <span className="path">{note.path}</span> · revision {note.revision},{" "}
        {new Date(note.updatedAt).toLocaleString()}
      </p>
      {note.automation && <FolderMark />}
      {canWrite(me, note) && (
        <div className="actions">
          <Link className="button" to={`${notePath(note)}/edit`}>
            Edit
          </Link>
          {note.scope === "personal" && (
            <MoveNote note={note} onMoved={setNote} />
          )}
        </div>
      )}
      <Markdown source={note.body} />
      <Revisions id={note.id} />
    </main>
  );
}

/** Into the Automation folder while it is on, and out of it always. */
function MoveNote(props: { note: Note; onMoved(note: Note): void }) {
  const { id, title, automation } = props.note;
  const { folder, reload } = useContext(FolderContext);
  const relock = useContext(Relock);
  const [error, setError] = useState<string | null>(null);

  async function move() {
    setError(null);
    try {
      props.onMoved(
        await post<Note>(`/api/notes/${id}/move`, {
          to: automation ? "standard" : "automation",
        }),
      );
      await reload();
    } catch (e) {
      if (await lockedOut(e, true)) return relock();
      const now = await reload();
      // The server may have moved it and the answer been lost.
      const note = await api<Note>(`/api/notes/${id}`).catch(() => null);
      if (note !== null) props.onMoved(note);
      if (note !== null && note.automation !== automation) return;
      setError(
        (e instanceof ApiError &&
          e.code === "FOLDER_OFF" &&
          folderClosed(now)) ||
          errorMessage(e),
      );
    }
  }

  return (
    <>
      <Alerts errors={[error]} />
      {automation ? (
        <Ask
          key="out"
          button={MOVE_OUT}
          question={moveOutQuestion(title)}
          yes={MOVE}
          onYes={move}
        >
          <p>{MOVING_OUT}</p>
        </Ask>
      ) : (
        folder.state === "on" && (
          <Ask
            key="in"
            button={MOVE_IN}
            question={moveInQuestion(title)}
            yes={MOVE}
            onYes={move}
          >
            <p>{MOVING_IN}</p>
          </Ask>
        )
      )}
    </>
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

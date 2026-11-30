import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { Markdown } from "../markdown/Markdown";
import { canWrite, type Note, type Scope, useScope } from "../notes";
import { NoteViewLoading, useNote } from "./NoteView";
import { NotFound } from "./NotFound";
import { useMe } from "./Shell";

/** `/org/new` and `/teams/:teamId/new`. */
export function NoteNew() {
  const me = useMe();
  const scope = useScope();
  if (!canWrite(me, scope)) return <NotFound />;
  return <Editor scope={scope} />;
}

/** `/notes/:id/edit`. */
export function NoteEdit() {
  const me = useMe();
  const [note, error] = useNote();
  if (note === "missing") return <NotFound />;
  if (note === null) return <NoteViewLoading error={error} />;
  if (!canWrite(me, note)) return <NotFound />;
  return <Editor note={note} />;
}

/**
 * A text area with a preview. A save that loses to another one keeps the
 * text here and offers the newer version and an overwrite on top of it.
 */
function Editor(props: { scope: Scope } | { note: Note }) {
  const note = "note" in props ? props.note : undefined;
  const navigate = useNavigate();
  const [path, setPath] = useState(note?.path ?? "");
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [newer, setNewer] = useState<Note | null>(null);
  const [showNewer, setShowNewer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(baseRevision?: number) {
    setBusy(true);
    setError(null);
    try {
      const saved =
        "scope" in props
          ? await post<Note>("/api/notes", {
              ...props.scope,
              path,
              title,
              body,
            })
          : await api<Note>(`/api/notes/${props.note.id}`, {
              method: "PUT",
              body: JSON.stringify({ baseRevision, path, title, body }),
            });
      navigate(`/notes/${saved.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_REVISION") {
        setNewer((e.body as { current: Note }).current);
        setShowNewer(false);
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void save(note?.revision);
  }

  return (
    <main className="wide">
      <h1>{note === undefined ? "New note" : `Edit ${note.title}`}</h1>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {newer !== null && (
        <div role="alert" className="notice">
          <p>
            This note changed while you were editing. Your text is still here.
          </p>
          <p className="actions">
            <button
              type="button"
              className="secondary"
              aria-expanded={showNewer}
              onClick={() => setShowNewer((v) => !v)}
            >
              View current
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => save(newer.revision)}
            >
              Overwrite
            </button>
          </p>
        </div>
      )}
      {newer !== null && showNewer && (
        <section aria-labelledby="newer-heading" className="panel">
          <h2 id="newer-heading">Current version</h2>
          <p className="meta">
            {newer.title} · revision {newer.revision}
          </p>
          <Markdown source={newer.body} />
        </section>
      )}
      <div className="editor">
        <form onSubmit={onSubmit}>
          <label>
            Path
            <input
              name="path"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              aria-describedby="path-rule"
              required
            />
          </label>
          <p id="path-rule" className="hint">
            Folders and a file name ending in .md, such as guides/setup.md.
          </p>
          <label>
            Title
            <input
              name="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={1000}
              required
            />
          </label>
          <label>
            Body
            <textarea
              name="body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={18}
            />
          </label>
          <p>
            <button type="submit" disabled={busy}>
              Save
            </button>
          </p>
        </form>
        <section aria-labelledby="preview-heading" className="panel">
          <h2 id="preview-heading">Preview</h2>
          <Markdown source={body} />
        </section>
      </div>
    </main>
  );
}

import { type FormEvent, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { Markdown } from "../markdown/Markdown";
import { canWrite, type Note, notePath, type Scope, useScope } from "../notes";
import { useOpen } from "../open";
import { lockedOut, unlock } from "../personal";
import {
  findUnsaved,
  forgetUnsaved,
  keepUnsaved,
  type Unsaved,
} from "../unsaved";
import { NoteViewLoading, useNote } from "./NoteView";
import { NotFound } from "./NotFound";
import { focusOnMount, KeyForm, PassphraseField } from "./PersonalUnlock";
import { useMe } from "./Shell";

/** The unsaved text this visit was opened with. A save forgets it, so it is held here for the visit. */
function useReturned(): Unsaved | undefined {
  const me = useMe();
  const { key, state } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a visit is its key; its state does not change.
  return useMemo(
    () =>
      typeof state?.unsaved === "string"
        ? findUnsaved(state.unsaved, me.user.id)
        : undefined,
    [key],
  );
}

/** `/org/new` and `/teams/:teamId/new`. */
export function NoteNew() {
  const me = useMe();
  const scope = useScope();
  const returned = useReturned();
  if (returned)
    return <Editor key={returned.id} {...returned.of} returned={returned} />;
  if (!canWrite(me, scope)) return <NotFound />;
  return <Editor scope={scope} />;
}

/** `/notes/:id/edit`. */
export function NoteEdit() {
  const me = useMe();
  const [note, error] = useNote();
  const returned = useReturned();
  // Before the note is looked at: it may be gone, and the text is not.
  if (returned)
    return <Editor key={returned.id} {...returned.of} returned={returned} />;
  if (note === "missing") return <NotFound />;
  if (note === null) return <NoteViewLoading error={error} />;
  if (!canWrite(me, note)) return <NotFound />;
  return <Editor note={note} />;
}

/**
 * A text area with a preview. A save that loses to another one keeps the
 * text here and offers the newer version and an overwrite on top of it. A
 * personal save refused as locked keeps it too, asks for the passphrase, and
 * then sends the same save once more. A save that fails after the person left
 * keeps the text for them to return to, and `returned` is that text.
 */
function Editor(
  props: ({ scope: Scope } | { note: Note }) & { returned?: Unsaved },
) {
  const { returned } = props;
  const note = "note" in props ? props.note : undefined;
  const me = useMe();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [path, setPath] = useState(returned?.path ?? note?.path ?? "");
  const [title, setTitle] = useState(returned?.title ?? note?.title ?? "");
  const [body, setBody] = useState(returned?.body ?? note?.body ?? "");
  const [newer, setNewer] = useState<Note | null>(returned?.newer ?? null);
  const [showNewer, setShowNewer] = useState(false);
  const [error, setError] = useState<string | null>(returned?.error ?? null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const lastBase = useRef<number | undefined>(undefined);
  const open = useOpen();
  // What was typed last, after Save too.
  const typed = useRef({ path, title, body });
  typed.current = { path, title, body };

  const keep = (why: { newer?: Note; error?: string }) =>
    keepUnsaved({
      userId: me.user.id,
      at: pathname,
      of: "note" in props ? { note: props.note } : { scope: props.scope },
      ...typed.current,
      newer: why.newer ?? null,
      error: why.error ?? null,
    });

  async function save(baseRevision?: number) {
    lastBase.current = baseRevision;
    // This editor holds the text now, and keeps it again if this save fails after the person left.
    if (returned) forgetUnsaved(returned.id);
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
      // A person who left while it was saving stays where they went.
      if (open.current) navigate(notePath(saved));
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_REVISION") {
        const { current } = e.body as { current: Note };
        if (!open.current) return keep({ newer: current });
        setNewer(current);
        setShowNewer(false);
      } else if (await lockedOut(e, note?.scope === "personal")) {
        // The personal area asks for the passphrase before the editor opens again.
        if (!open.current) return keep({});
        setLocked(true);
      } else if (open.current) {
        setError(errorMessage(e));
      } else {
        // Signed out: by the time the editor opens again they have signed in.
        const signedOut = e instanceof ApiError && e.code === "UNAUTHENTICATED";
        keep(signedOut ? {} : { error: errorMessage(e) });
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
      {locked && (
        <div className="notice">
          <h2 tabIndex={-1} ref={focusOnMount}>
            Unlock to save
          </h2>
          <p role="alert">
            Your personal space locked, perhaps because the server restarted or
            you were away. Your text is still here. Enter your passphrase to
            save it.
          </p>
          <KeyForm
            submit="Unlock and save"
            wait="Opening your personal space. This takes a moment."
            onSubmit={async (form) => {
              try {
                await unlock(String(form.get("passphrase")));
              } catch (e) {
                if (!open.current) keep({});
                throw e;
              }
              setLocked(false);
              void save(lastBase.current);
            }}
          >
            <PassphraseField />
          </KeyForm>
        </div>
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

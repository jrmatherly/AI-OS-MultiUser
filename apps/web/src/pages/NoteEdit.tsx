import {
  type FormEvent,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { CARD_DRAFT } from "../copy";
import { Markdown } from "../markdown/Markdown";
import { canWrite, type Note, notePath, type Scope, useScope } from "../notes";
import { useOpen } from "../open";
import {
  FolderContext,
  lockedOut,
  Relock,
  type Status,
  unlock,
} from "../personal";
import {
  findUnsaved,
  forgetUnsaved,
  keepUnsaved,
  retypeUnsaved,
  type Unsaved,
} from "../unsaved";
import {
  AutomationFolder,
  FolderMark,
  folderClosed,
  TurnOn,
} from "./AutomationFolder";
import { NoteViewLoading, useNote } from "./NoteView";
import { NotFound } from "./NotFound";
import { focusOnMount, KeyForm, PassphraseField } from "./PersonalUnlock";
import { type Me, useMe } from "./Shell";

/** The unsaved text this visit was opened with, while its author is signed in. A save forgets it, so it is held here for the visit. */
function useReturned(): Unsaved | undefined {
  const me = useMe();
  const { key, state } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a visit is its key, and its state does not change.
  return useMemo(
    () =>
      typeof state?.unsaved === "string"
        ? findUnsaved(state.unsaved, me.user.id)
        : undefined,
    [key, me.user.id],
  );
}

/**
 * The editor with a text a late save lost. It shows once the server says its author is still the one signed in, since
 * another tab may have changed that, and a personal one once its space is unlocked too.
 */
function Returned({ returned }: { returned: Unsaved }) {
  const relock = useContext(Relock);
  const { scope } =
    "note" in returned.of ? returned.of.note : returned.of.scope;
  const { userId } = returned;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (ready) return;
    void (async () => {
      try {
        // Someone else: the frame hears it too, and takes this away.
        if ((await api<Me>("/api/me")).user.id !== userId) return;
        if (
          scope === "personal" &&
          !(await api<Status>("/api/personal/status")).unlocked
        )
          return relock();
        setReady(true);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
  }, [ready, relock, scope, userId]);
  if (!ready) return <NoteViewLoading error={error} />;
  return <Editor {...returned.of} returned={returned} />;
}

/** `/org/new` and `/teams/:teamId/new`. */
export function NoteNew() {
  const me = useMe();
  const scope = useScope();
  const returned = useReturned();
  if (returned) return <Returned key={returned.id} returned={returned} />;
  if (!canWrite(me, scope)) return <NotFound />;
  return <Editor scope={scope} />;
}

/** `/personal/automation/new`. Until the folder is on, its own page stands here. */
export function FolderNoteNew() {
  const { folder } = useContext(FolderContext);
  const [params] = useSearchParams();
  const returned = useReturned();
  // Once open the editor stays, since it holds what was typed.
  const [open, setOpen] = useState(folder.state === "on");
  if (!open && folder.state === "on") setOpen(true);
  if (returned) return <Returned key={returned.id} returned={returned} />;
  if (!open) return <AutomationFolder />;
  return (
    <Editor
      scope={{ scope: "personal", automation: true }}
      draft={params.get("draft") === "card" ? CARD_DRAFT : undefined}
    />
  );
}

/** `/notes/:id/edit`. */
export function NoteEdit() {
  const me = useMe();
  const [note, error] = useNote();
  const returned = useReturned();
  // Before the note is looked at: it may be gone, and the text is not.
  if (returned) return <Returned key={returned.id} returned={returned} />;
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
 * keeps the text for them to return to, and `returned` is that text. It is
 * kept until a save of it succeeds. A new note for the Automation folder shows
 * how to open it when it has closed.
 */
function Editor(
  props: ({ scope: Scope } | { note: Note }) & {
    returned?: Unsaved;
    /** What a new note starts with. */
    draft?: Pick<Note, "path" | "title" | "body">;
  },
) {
  const { returned, draft } = props;
  const note = "note" in props ? props.note : undefined;
  const { folder, reload } = useContext(FolderContext);
  const intoFolder = "scope" in props && "automation" in props.scope;
  const closed = intoFolder ? folderClosed(folder) : null;
  const me = useMe();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [path, setPath] = useState(
    returned?.path ?? note?.path ?? draft?.path ?? "",
  );
  const [title, setTitle] = useState(
    returned?.title ?? note?.title ?? draft?.title ?? "",
  );
  const [body, setBody] = useState(
    returned?.body ?? note?.body ?? draft?.body ?? "",
  );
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

  const returnedId = returned?.id;
  useEffect(() => {
    if (returnedId !== undefined)
      return () => retypeUnsaved(returnedId, typed.current);
  }, [returnedId]);

  /** Keeps the text when nobody is here to see it, and a returned one always, since its author may leave again. */
  const keep = (why: { newer?: Note; error?: string }) => {
    if (open.current && !returned) return;
    if (returned) forgetUnsaved(returned.id);
    keepUnsaved(
      {
        userId: me.user.id,
        // A personal note opens under the area that unlocks it.
        at: note === undefined ? pathname : `${notePath(note)}/edit`,
        of: "note" in props ? { note: props.note } : { scope: props.scope },
        ...typed.current,
        newer: why.newer ?? null,
        error: why.error ?? null,
      },
      // A new id once they left: the notice stays hidden on the page whose history entry names the old one.
      open.current ? returned?.id : undefined,
    );
  };

  async function save(baseRevision?: number) {
    lastBase.current = baseRevision;
    // Kept again if this save fails.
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
        keep({ newer: current });
        setNewer(current);
        setShowNewer(false);
      } else if (await lockedOut(e, note?.scope === "personal")) {
        // The personal area asks for the passphrase before the editor opens again.
        keep({});
        setLocked(true);
      } else if (e instanceof ApiError && e.code === "FOLDER_OFF") {
        // `closed` says it, and stops once the folder is open.
        keep({});
        if (folderClosed(await reload()) === null) setError(errorMessage(e));
      } else {
        // Signed out: by the time the editor opens again they have signed in.
        const signedOut = e instanceof ApiError && e.code === "UNAUTHENTICATED";
        keep(signedOut ? {} : { error: errorMessage(e) });
        // It may be a folder that is not there any more.
        if (intoFolder) void reload();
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
      {/* By `closed`, so the focus is here when the button that opened the folder has gone. */}
      <h1
        key={closed}
        tabIndex={returned || intoFolder ? -1 : undefined}
        ref={returned || intoFolder ? focusOnMount : undefined}
      >
        {note === undefined ? "New note" : `Edit ${note.title}`}
      </h1>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {(note?.automation || (intoFolder && folder.state === "on")) && (
        <FolderMark />
      )}
      {closed !== null && (
        <>
          <p role="alert" className="error">
            {closed}
          </p>
          <TurnOn onLocked={() => setLocked(true)} />
        </>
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
                keep({});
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

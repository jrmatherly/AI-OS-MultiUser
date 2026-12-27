import { type ReactNode, useContext, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";
import { ApiError, errorMessage, post, send } from "../api/client";
import { Notice } from "../assistant/Notice";
import {
  AUTOMATION_FOLDER,
  CANCEL,
  FOLDER_AGREE,
  FOLDER_EMPTY,
  FOLDER_INTRO,
  FOLDER_NOTE_READ,
  FOLDER_NOTE_UNREAD,
  FOLDER_OFF,
  FOLDER_REFUSED,
  FOLDER_STARTS_EMPTY,
  FOLDER_TURN_OFF,
  FOLDER_TURN_ON,
  FOLDER_TURNING_OFF,
  FOLDER_UNAVAILABLE,
} from "../copy";
import { type Folder, FolderContext, lockedOut, Relock } from "../personal";
import { Alerts } from "./Members";
import { Notes, useNotes } from "./NoteList";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";

/** Decorative: it always stands beside its words. */
function FolderIcon() {
  return (
    <svg
      className="folder"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path fill="currentColor" d="M1.5 3h5l1.5 2h6.5v8.5h-13z" />
    </svg>
  );
}

/** What stands on a folder note, on its editor and at the top of the folder. */
function FolderBox({ children }: { children: ReactNode }) {
  return (
    <div className="notice">
      <p>
        <FolderIcon /> {children}
      </p>
    </div>
  );
}

export function FolderMark() {
  const { state } = useContext(FolderContext).folder;
  return (
    <FolderBox>
      {state === "on" ? FOLDER_NOTE_READ : FOLDER_NOTE_UNREAD}
    </FolderBox>
  );
}

/** Why no note goes in now, when the person can change that. The server's refusal is one for both states. */
export const folderClosed = (folder: Folder | null) =>
  folder?.state === "off"
    ? FOLDER_REFUSED
    : folder?.state === "agree"
      ? FOLDER_AGREE
      : null;

/**
 * A button that asks in its place before it acts. The question's heading takes
 * the focus. After that it goes back to the button, or to the page's heading
 * when the button is gone, unless something else has taken it.
 */
export function Ask(props: {
  button: string;
  question: string;
  children: ReactNode;
  yes: string;
  /** Never rejects: it says itself what failed. */
  onYes(): Promise<void>;
}) {
  const heading = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState(false);
  const busy = useRef(false);

  function close() {
    // The button is back before the focus goes to it.
    flushSync(() => setAsked(false));
    if (document.activeElement === document.body)
      (button.current ?? document.querySelector("h1"))?.focus();
  }

  if (!asked) {
    return (
      <button
        ref={button}
        type="button"
        className="secondary"
        onClick={() => setAsked(true)}
      >
        {props.button}
      </button>
    );
  }
  return (
    <section aria-labelledby={heading}>
      <h2 id={heading} tabIndex={-1} ref={focusOnMount}>
        {props.question}
      </h2>
      {props.children}
      <p className="actions">
        <button
          type="button"
          onClick={async () => {
            if (busy.current) return;
            busy.current = true;
            await props.onYes();
            busy.current = false;
            close();
          }}
        >
          {props.yes}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            // Too late to take back what was sent.
            if (!busy.current) close();
          }}
        >
          {CANCEL}
        </button>
      </p>
    </section>
  );
}

/** Turns the folder off, which needs no passphrase. `reload` reads what the page shows again. */
export function TurnOff(props: { empty: boolean; reload(): Promise<unknown> }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Alerts errors={[error]} />
      <Ask
        button={FOLDER_TURN_OFF}
        question={FOLDER_TURN_OFF}
        yes={FOLDER_TURN_OFF}
        onYes={async () => {
          setError(null);
          try {
            await send("/api/personal/automation", { method: "DELETE" });
            await props.reload();
          } catch (e) {
            setError(errorMessage(e));
          }
        }}
      >
        {!props.empty && <p>{FOLDER_TURNING_OFF}</p>}
      </Ask>
    </>
  );
}

/** The notice of where personal notes go. Agreeing to it turns the folder on, or opens it again. */
export function TurnOn({ onLocked }: { onLocked?: () => void }) {
  const { folder, reload } = useContext(FolderContext);
  const relock = useContext(Relock);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (folder.notice === null) return null;

  async function agree(version: string) {
    setError(null);
    setChanged(false);
    try {
      await post("/api/personal/automation", { version });
    } catch (e) {
      if (await lockedOut(e, true)) return (onLocked ?? relock)();
      if (e instanceof ApiError && e.code === "NOTICE_CHANGED")
        setChanged(true);
      else setError(errorMessage(e));
    }
    await reload();
  }

  return (
    <>
      <Alerts errors={[error]} />
      <Notice
        notice={folder.notice}
        changed={changed}
        agree={folder.state === "off" ? FOLDER_TURN_ON : undefined}
        onAgree={agree}
      />
    </>
  );
}

/** `/personal/automation`: the notes that scheduled runs may read, and turning that on and off. */
export function AutomationFolder() {
  const { folder, reload } = useContext(FolderContext);
  const { state, empty } = folder;
  const { notes, error } = useNotes("scope=personal");
  if (state === "unavailable" && empty) return <NotFound />;
  const unread =
    state === "agree"
      ? FOLDER_AGREE
      : empty || state === "on"
        ? null
        : state === "off"
          ? FOLDER_OFF
          : FOLDER_UNAVAILABLE;
  return (
    <main className="wide">
      {/* By its state, so the focus is here when the button that changed it has gone. */}
      <h1 key={state} tabIndex={-1} ref={focusOnMount}>
        {AUTOMATION_FOLDER}
      </h1>
      <FolderBox>{FOLDER_INTRO}</FolderBox>
      {unread !== null && <p>{unread}</p>}
      <Alerts errors={[error]} />
      {(state === "off" || state === "agree") && <TurnOn />}
      {state === "on" && (
        <p className="actions">
          <Link className="button" to="/personal/automation/new">
            New note
          </Link>
        </p>
      )}
      {empty ? (
        <p>{state === "off" ? FOLDER_STARTS_EMPTY : FOLDER_EMPTY}</p>
      ) : (
        <Notes notes={(notes ?? []).filter((n) => n.automation)} />
      )}
      {folder.key && <TurnOff empty={empty} reload={reload} />}
    </main>
  );
}

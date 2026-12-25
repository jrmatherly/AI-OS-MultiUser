import {
  type FormEvent,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router";
import { ApiError, api, errorMessage, SIGNED_OUT } from "../api/client";
import {
  ANSWER_ENDED,
  APPROVAL_REGION,
  ASK_LABEL,
  ASSISTANT,
  BUSY_ELSEWHERE,
  CONNECTION_LOST,
  CONVERSATION,
  CONVERSATIONS,
  END_CONVERSATION,
  FORGOTTEN,
  forgetting,
  LIMIT_REACHED,
  limitReached,
  MAYBE_NOT_SENT,
  moreTimeGiven,
  NEW_CONVERSATION,
  NOTICE_READ_AGAIN,
  OTHER_FAILURE,
  POOL_FULL,
  SAVE_ANSWER,
  SEND,
  SPEAKER_ASSISTANT,
  SPEAKER_YOU,
  STOP,
  savedAs,
  TOO_LONG,
  TRY_AGAIN,
  UNLOCK_TO_SAVE,
  UNLOCK_TO_USE,
  USE_PERSONAL,
  usageLine,
  WAITING,
  WAITING_LONG,
} from "../copy";
import { useOpen } from "../open";
import { NotFound } from "../pages/NotFound";
import { focusOnMount } from "../pages/PersonalUnlock";
import type { Status } from "../personal";
import { AnswerBoundary } from "./AnswerBoundary";
import { Approval } from "./Approval";
import { renderAnswer } from "./answer";
import {
  type ApprovalEvent,
  agreeToNotice,
  answerApproval,
  type ChatEvent,
  type ChatSummary,
  endChat,
  followChat,
  listChats,
  moreTime,
  startTurn,
  stopRun,
} from "./api";
import { NoteLink } from "./NoteLink";
import { Notice } from "./Notice";
import { saveAnswer } from "./save";
import { nextDelay } from "./stream";
import { skillHints, skillLine, toolLine } from "./tools";
import { useAssistant } from "./useAssistant";

const MAX_PROMPT_BYTES = 32_768;
/** A press this soon after the waiting approvals move was aimed at what was there before: a double click, or one that lands on the next approval. */
const STILL_MS = 500;

const REFUSED: Record<string, string> = {
  ASSISTANT_BUSY: BUSY_ELSEWHERE,
  CONVERSATION_FULL: TOO_LONG,
  ASSISTANT_FULL: POOL_FULL,
  ASSISTANT_SANDBOX: ANSWER_ENDED.SANDBOX,
};

// A server newer than this page may end an answer with a code it does not know.
const ENDED: Partial<Record<string, string>> = ANSWER_ENDED;

/** One entry of the log as shown. `live` when it came after the stream caught up; `at` when it, or its extension, came. */
type Item = { seq: number; event: ChatEvent; live: boolean; at: number };
type Placed = { item: Item; index: number };

const isGone = (e: unknown) => e instanceof ApiError && e.status === 410;
const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;
const none = async () => {};
/** What a failed call shows: the signed-out sentence when the session ended, else OTHER_FAILURE. */
const failure = (e: unknown) =>
  e instanceof ApiError && e.code === "UNAUTHENTICATED"
    ? errorMessage(e)
    : OTHER_FAILURE;

const noteLink = (id: string, plain: ReactNode) => (
  <NoteLink id={id} plain={plain} />
);

const Answer = memo(function Answer(props: { text: string }) {
  return renderAnswer(props.text, { noteLink });
});

/** The newest waiting approval with `id`, changed by `change`. Anything else leaves the list as it is. */
function changeWaiting(
  items: Item[],
  id: string,
  change: (item: Item, event: ApprovalEvent) => Item,
): Item[] {
  const i = items.findLastIndex(
    ({ event: e }) =>
      e.type === "approval" && e.id === id && e.settled === undefined,
  );
  if (i < 0) return items;
  const item = items[i] as Item;
  const next = items.slice();
  next[i] = change(item, item.event as ApprovalEvent);
  return next;
}

/** Adds one entry. A settled or extended entry changes its approval and adds nothing of its own. */
function fold(items: Item[], add: Item): Item[] {
  const e = add.event;
  if (e.type === "settled")
    return changeWaiting(items, e.id, (item, a) => ({
      ...item,
      event: { ...a, settled: e.outcome },
    }));
  // A replayed approval that was extended already carries its time left; the extended entry after it carries the full time.
  if (e.type === "extended")
    return changeWaiting(items, e.id, (item, a) =>
      a.extended
        ? item
        : {
            ...item,
            at: add.at,
            event: { ...a, seconds: e.seconds, extended: true },
          },
    );
  return [...items, add];
}

/** Whether the last turn has not ended. */
function isRunning(items: Item[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const t = items[i]?.event.type;
    if (t === "done" || t === "error") return false;
    if (t === "prompt") return true;
  }
  return false;
}

/** The transcript's turns, and the approvals still waiting. An approval's index counts from its turn's prompt. */
function arrange(items: Item[]) {
  const turns: { prompt?: Item; rest: Placed[] }[] = [];
  const waiting: Placed[] = [];
  let index = 0;
  for (const item of items) {
    const e = item.event;
    if (e.type === "prompt" || turns.length === 0) {
      turns.push({ prompt: e.type === "prompt" ? item : undefined, rest: [] });
      index = 0;
    }
    if (e.type === "prompt" || e.type === "done") continue;
    const placed = { item, index: e.type === "approval" ? ++index : 0 };
    if (e.type === "approval" && e.settled === undefined) waiting.push(placed);
    else turns.at(-1)?.rest.push(placed);
  }
  return { turns, waiting };
}

function Entry({
  item,
  index,
  onSave,
  saved,
}: Placed & { onSave?: () => Promise<void>; saved?: string }) {
  const [saving, setSaving] = useState(false);
  const e = item.event;
  switch (e.type) {
    case "text":
      return (
        <>
          <AnswerBoundary>
            <Answer text={e.text} />
          </AnswerBoundary>
          {onSave && (
            <p className="save">
              <button
                type="button"
                className="secondary"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  await onSave();
                  setSaving(false);
                }}
              >
                {SAVE_ANSWER}
              </button>{" "}
              {saved !== undefined && <span role="status">{saved}</span>}
            </p>
          )}
        </>
      );
    case "tool":
      return <p className="tool">{toolLine(e.name, e.ok)}</p>;
    case "skill":
      return <p className="tool">{skillLine(e.name, e.ok)}</p>;
    case "error":
      return (
        <p role="alert" className="error">
          {ENDED[e.code] ?? ANSWER_ENDED.MODEL}
        </p>
      );
    case "approval":
      return (
        <Approval
          event={e}
          index={index}
          live={false}
          onAnswer={none}
          onMoreTime={none}
        />
      );
    default:
      return null;
  }
}

/** The assistant: a person's conversations, one of them open, and the box to ask in. */
export function Chat() {
  const { info, failed, reload } = useAssistant();
  const [status, setStatus] = useState<Status | null>();
  const [personal, setPersonal] = useState(false);
  const [notice, setNotice] = useState<"ask" | "read" | null>(null);
  const [changed, setChanged] = useState(false);
  const [saved, setSaved] = useState<Record<number, string>>({});
  const { chat } = useParams();
  const navigate = useNavigate();
  const regionHeading = useId();
  const listHeading = useId();
  const [items, setItems] = useState<Item[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);
  const [given, setGiven] = useState<{ id: string; text: string } | null>(null);
  const [lost, setLost] = useState(false);
  const [slow, setSlow] = useState(false);
  // Bumped to follow the open chat again: after a turn is posted to it, or Try again.
  const [following, setFollowing] = useState(0);
  const shown = useRef<string | undefined>(undefined);
  const lastSeq = useRef(0);
  const caughtUp = useRef(false);
  // The person's own send: what follows it is live, even before the stream catches up.
  const sent = useRef(false);
  const running = useRef(true);
  const forgot = useRef(false);
  const movedAt = useRef(0);
  const open = useOpen();
  // Counts the chats opened, since every new conversation has the same address.
  const visit = useRef(0);
  /** For a request that begins now: whether the person is still in its chat, asked once it is answered. */
  const staying = () => {
    const began = visit.current;
    return () =>
      open.current &&
      shown.current === chat &&
      (chat !== undefined || visit.current === began);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `following` changing is what follows the chat again.
  useEffect(() => {
    if (shown.current !== chat) {
      shown.current = chat;
      visit.current += 1;
      setItems([]);
      lastSeq.current = 0;
      caughtUp.current = sent.current;
      sent.current = false;
      // Until the log says otherwise, a chat may be running, so a failed first read is tried again.
      running.current = true;
      setAlert(forgot.current ? FORGOTTEN : null);
      forgot.current = false;
      setGiven(null);
      setSaved({});
      setLost(false);
    }
    if (chat === undefined) return;
    const stop = new AbortController();
    const forget = () => {
      forgot.current = true;
      navigate("/assistant", { replace: true });
    };
    void (async () => {
      for (let attempt = 0; ; ) {
        try {
          for await (const { id, event } of followChat(
            chat,
            lastSeq.current,
            stop.signal,
          )) {
            if (stop.signal.aborted) return;
            if (event.type === "ready") {
              caughtUp.current = true;
              continue;
            }
            if (id <= lastSeq.current) continue;
            lastSeq.current = id;
            attempt = 0;
            if (event.type === "prompt") running.current = true;
            if (event.type === "done" || event.type === "error") {
              running.current = false;
              if (caughtUp.current) reload();
            }
            if (event.type === "extended" && caughtUp.current)
              setGiven({
                id: event.id,
                text: moreTimeGiven(Math.ceil(event.seconds / 60)),
              });
            const add = {
              seq: id,
              event,
              live: caughtUp.current,
              at: Date.now(),
            };
            setItems((now) => fold(now, add));
          }
        } catch (e) {
          if (stop.signal.aborted) return;
          if (isGone(e)) return forget();
          // A refusal will not change on its own; a dropped connection or a server error may.
          if (e instanceof ApiError && e.status < 500)
            return setAlert(failure(e));
        }
        if (stop.signal.aborted || !running.current) return;
        const wait = nextDelay(attempt++);
        if (wait === null) return setLost(true);
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (stop.signal.aborted) return;
      }
    })();
    return () => stop.abort();
  }, [chat, following, navigate, reload]);

  const relist = useCallback(
    () => listChats().then((r) => setChats(r.chats)),
    [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new chat or turn is what changes the list.
  useEffect(() => {
    relist().catch((e) => setAlert(failure(e)));
  }, [chat, following, relist]);

  const personalNotes = info?.personalNotes === true;
  useEffect(() => {
    if (!personalNotes) return;
    api<Status>("/api/personal/status").then(setStatus, () => setStatus(null));
  }, [personalNotes]);

  const busy = isRunning(items);
  const waitingFirst = busy && items.at(-1)?.event.type === "prompt";
  useEffect(() => {
    setSlow(false);
    if (!waitingFirst) return;
    const t = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(t);
  }, [waitingFirst]);

  const { turns, waiting } = arrange(items);
  const layout = waiting
    .map(({ item }) => {
      const e = item.event as ApprovalEvent;
      return `${e.id}${e.extended ? "+" : ""}`;
    })
    .join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the layout changing is the event recorded.
  useEffect(() => {
    movedAt.current = Date.now();
  }, [layout]);
  const still = () => Date.now() - movedAt.current >= STILL_MS;

  if (info === null) return <NotFound />;
  const locked = !status?.configured || !status.unlocked;

  const canSend =
    draft.trim() !== "" &&
    new TextEncoder().encode(draft).length <= MAX_PROMPT_BYTES &&
    !busy &&
    !sending;

  async function onSend(e: FormEvent) {
    e.preventDefault();
    if (!canSend) return;
    const stillHere = staying();
    setSending(true);
    setAlert(null);
    try {
      const r = await startTurn({
        prompt: draft,
        chat,
        personal: personal && !locked,
      });
      // What was typed since is not what was sent.
      setDraft((now) => (now === draft ? "" : now));
      // The person asked for no list here, so its failure is not told.
      if (!stillHere()) return void relist().catch(none);
      running.current = true;
      caughtUp.current = true;
      if (r.chat === chat) setFollowing((n) => n + 1);
      else {
        sent.current = true;
        navigate(`/assistant/${r.chat}`);
      }
    } catch (err) {
      const here = stillHere();
      if (isGone(err) && here) {
        forgot.current = true;
        navigate("/assistant");
      } else if (err instanceof ApiError && err.code === "ASSISTANT_LIMIT") {
        setAlert(info ? limitReached(info.budget.resetsAt) : LIMIT_REACHED);
        reload();
      } else {
        const code = err instanceof ApiError ? err.code : "";
        // Elsewhere, the other sentences would be about the wrong conversation.
        setAlert(
          here || code === "UNAUTHENTICATED"
            ? (REFUSED[code] ?? failure(err))
            : MAYBE_NOT_SENT,
        );
      }
    } finally {
      setSending(false);
    }
  }

  async function onAgree(version: string) {
    try {
      await agreeToNotice(version);
      reload();
      setNotice(null);
      setChanged(false);
      setPersonal(true);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "NOTICE_CHANGED"))
        return setAlert(failure(e));
      setChanged(true);
      reload();
    }
  }

  async function onSave(seq: number, text: string) {
    const title = chats.find((c) => c.id === chat)?.title ?? ASSISTANT;
    const r = await saveAnswer(title, text);
    const said =
      r === "locked"
        ? UNLOCK_TO_SAVE
        : r === "signedOut"
          ? SIGNED_OUT
          : r === "failed"
            ? OTHER_FAILURE
            : savedAs(r.path);
    setSaved((now) => ({ ...now, [seq]: said }));
  }

  async function onEnd() {
    if (chat === undefined) return;
    const stillHere = staying();
    try {
      await endChat(chat);
    } catch (e) {
      if (!isNotFound(e)) {
        // Elsewhere, "Try again" would point at the End of another chat.
        if (stillHere()) setAlert(failure(e));
        return;
      }
    }
    if (stillHere()) navigate("/assistant");
    else void relist().catch(none);
  }

  async function onAnswer(id: string, allow: boolean) {
    if (!still()) return;
    try {
      await answerApproval(id, allow);
    } catch (e) {
      // A 404 is an approval already settled: its settled entry is on its way.
      if (!isNotFound(e)) setAlert(failure(e));
    }
  }

  async function onMoreTime(id: string) {
    if (!still()) return;
    try {
      await moreTime(id);
    } catch (e) {
      if (!isNotFound(e)) return setAlert(failure(e));
      // 404: already extended or settled on the server, so mark it extended here with the time it has left (Approval restarts its count from seconds when extended changes).
      const at = Date.now();
      setItems((now) =>
        changeWaiting(now, id, (item, a) => ({
          ...item,
          at,
          event: {
            ...a,
            extended: true,
            seconds: Math.max(0, a.seconds - (at - item.at) / 1000),
          },
        })),
      );
    }
  }

  return (
    <main className="wide chat">
      <h1 tabIndex={-1} ref={focusOnMount}>
        {ASSISTANT}
      </h1>
      <nav className="chats" aria-labelledby={listHeading}>
        <h2 id={listHeading}>{CONVERSATIONS}</h2>
        <Link to="/assistant">{NEW_CONVERSATION}</Link>
        <ul>
          {chats.map((c) => (
            <li key={c.id}>
              <NavLink to={`/assistant/${c.id}`}>{c.title}</NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="conversation">
        <div
          role="log"
          aria-live="polite"
          aria-label={CONVERSATION}
          aria-busy={busy}
          className="transcript"
        >
          {turns.map((t, i) => (
            <div key={t.prompt?.seq ?? `start-${i}`} className="turn">
              {t.prompt?.event.type === "prompt" && (
                <>
                  <h2>{SPEAKER_YOU}</h2>
                  <p className="prompt" dir="auto">
                    {t.prompt.event.text}
                  </p>
                </>
              )}
              {t.rest.length > 0 && <h2>{SPEAKER_ASSISTANT}</h2>}
              {t.rest.map((p) => {
                const e = p.item.event;
                const done = i < turns.length - 1 || !busy;
                return (
                  <Entry
                    key={p.item.seq}
                    {...p}
                    onSave={
                      e.type === "text" && done
                        ? () => onSave(p.item.seq, e.text)
                        : undefined
                    }
                    saved={saved[p.item.seq]}
                  />
                );
              })}
            </div>
          ))}
        </div>
        {waiting.length > 0 && (
          <section className="waiting" aria-labelledby={regionHeading}>
            <h2 id={regionHeading}>{APPROVAL_REGION}</h2>
            {waiting.map(({ item, index }) => {
              const e = item.event as ApprovalEvent;
              return (
                <Fragment key={e.id}>
                  <Approval
                    event={e}
                    index={index}
                    live={item.live}
                    onAnswer={(allow) => onAnswer(e.id, allow)}
                    onMoreTime={() => onMoreTime(e.id)}
                  />
                  {given?.id === e.id && <p role="status">{given.text}</p>}
                </Fragment>
              );
            })}
          </section>
        )}
        {/* A failed re-read keeps the old line, so only a first read's failure shows. */}
        {failed !== undefined && info === undefined && (
          <p role="alert" className="error">
            {errorMessage(failed)}
          </p>
        )}
        {alert !== null && (
          <p role="alert" className="error">
            {alert}
          </p>
        )}
        {lost && (
          <p role="alert" className="error">
            {CONNECTION_LOST}{" "}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setLost(false);
                setFollowing((n) => n + 1);
              }}
            >
              {TRY_AGAIN}
            </button>
          </p>
        )}
        <form onSubmit={onSend}>
          {personalNotes && info?.notice && (
            <div className="personal-switch">
              <label>
                <input
                  type="checkbox"
                  checked={personal}
                  disabled={locked}
                  onChange={(e) => {
                    if (!e.target.checked) return setPersonal(false);
                    if (info.told) return setPersonal(true);
                    setNotice("ask");
                  }}
                />{" "}
                {USE_PERSONAL}
              </label>
              {info.told && (
                <button
                  type="button"
                  className="secondary"
                  aria-expanded={notice === "read"}
                  onClick={() => setNotice(notice === "read" ? null : "read")}
                >
                  {NOTICE_READ_AGAIN}
                </button>
              )}
              {status !== undefined && locked && (
                <p>
                  <Link to="/personal">{UNLOCK_TO_USE}</Link>
                </p>
              )}
            </div>
          )}
          {notice !== null && info?.notice && (
            <Notice
              notice={info.notice}
              changed={changed}
              onAgree={notice === "ask" ? onAgree : undefined}
              onNotNow={() => {
                setNotice(null);
                setChanged(false);
              }}
            />
          )}
          <label>
            {ASK_LABEL}
            <textarea
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={!canSend}>
              {SEND}
            </button>
            {busy && (
              <button
                type="button"
                className="secondary"
                onClick={() => stopRun().catch((e) => setAlert(failure(e)))}
              >
                {STOP}
              </button>
            )}
            {chat !== undefined && (
              <button type="button" className="secondary" onClick={onEnd}>
                {END_CONVERSATION}
              </button>
            )}
          </div>
        </form>
        {waitingFirst && (
          <p role="status">
            {WAITING}
            {slow && ` ${WAITING_LONG}`}
          </p>
        )}
        {info !== undefined && (
          <>
            {skillHints(info.skills, personal && !locked).map((h) => (
              <p key={h} className="hint">
                {h}
              </p>
            ))}
            <p className="hint">{forgetting(info.idleSeconds)}</p>
            <p className="hint">
              {info.budget.limit !== null &&
              info.budget.spent >= info.budget.limit
                ? limitReached(info.budget.resetsAt)
                : usageLine(info.budget)}
            </p>
          </>
        )}
      </div>
    </main>
  );
}

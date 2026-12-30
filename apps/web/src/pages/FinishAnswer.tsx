import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { ApiError, post } from "../api/client";
import {
  type AssistantInfo,
  agreeToNotice,
  assistantInfo,
} from "../assistant/api";
import { Notice } from "../assistant/Notice";
import {
  FINISH,
  FINISH_HINT,
  FINISH_LOCKED,
  SCHEDULE_REFUSALS,
  UNLOCK,
} from "../copy";
import { useOpen } from "../open";
import { lockedOut } from "../personal";
import { Alerts } from "./Members";
import { type Listing, type Run, scheduleRefusal } from "./Schedules";

const isChanged = (e: unknown) =>
  e instanceof ApiError && e.code === "NOTICE_CHANGED";

/**
 * Under an answer that waits: starts its second part and goes to it, once the
 * space is unlocked and the notice agreed to. It stays when the answer waits no
 * longer, or the sentence that says so would go with the button.
 */
export function FinishAnswer(props: {
  run: Run;
  space: Listing["space"];
  /** Shows the unlock page, or reads the page again when the space is open. */
  unlock(): Promise<void>;
  /** Reads the list again. Never rejects. */
  reload(): Promise<void>;
}) {
  const { run, unlock } = props;
  const navigate = useNavigate();
  const open = useOpen();
  const button = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  const [notice, setNotice] = useState<AssistantInfo["notice"]>(null);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** One press at a time. A refusal is said, and the list is read again so that the page agrees with it. */
  async function press(act: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      await act();
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 404
          ? SCHEDULE_REFUSALS.NOT_WAITING
          : scheduleRefusal(e),
      );
      await props.reload();
    }
    busy.current = false;
  }

  const readNotice = async () => setNotice((await assistantInfo()).notice);

  async function finish() {
    try {
      const { run: id } = await post<{ run: string }>(
        `/api/schedules/runs/${run.id}/finish`,
        {},
      );
      // A person who left meanwhile stays where they went.
      if (open.current) navigate(`/scheduled/answers/${id}`);
    } catch (e) {
      if (isChanged(e)) return readNotice();
      if (await lockedOut(e, false)) return unlock();
      throw e;
    }
  }

  async function agree(version: string) {
    setChanged(false);
    try {
      await agreeToNotice(version);
    } catch (e) {
      if (!isChanged(e)) throw e;
      setChanged(true);
      return readNotice();
    }
    setNotice(null);
    await finish();
  }

  return (
    <>
      <Alerts errors={[error]} />
      {!run.waits ? null : props.space !== "unlocked" ? (
        <>
          <p>{FINISH_LOCKED}</p>
          <p>
            <button type="button" onClick={() => press(unlock)}>
              {UNLOCK}
            </button>
          </p>
        </>
      ) : notice !== null ? (
        <Notice
          notice={notice}
          focus
          changed={changed}
          onAgree={(version) => press(() => agree(version))}
          onNotNow={() => {
            // Too late to take back what was sent.
            if (busy.current) return;
            // The button is back before the focus goes to it.
            flushSync(() => setNotice(null));
            button.current?.focus();
          }}
        />
      ) : (
        <>
          <p>
            <button
              ref={button}
              type="button"
              aria-describedby="finish-hint"
              onClick={() => press(finish)}
            >
              {FINISH}
            </button>
          </p>
          <p id="finish-hint" className="hint">
            {FINISH_HINT}
          </p>
        </>
      )}
    </>
  );
}

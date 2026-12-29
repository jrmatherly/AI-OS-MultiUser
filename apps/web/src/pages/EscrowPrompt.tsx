import { useState } from "react";
import { ApiError } from "../api/client";
import { CHOICE_SEEN, escrowParagraph } from "../copy";
import type { Bytes } from "../crypto/keys";
import {
  type EscrowView,
  getEscrow,
  join,
  refuse,
  shareHolders,
} from "../escrow";
import { personalError } from "../personal";
import { focusOnMount } from "./PersonalUnlock";
import { useMe } from "./Shell";

/** After the passphrase opens the key and before the session unlocks: an escrow the person is not current under, and has not refused. */
export const asksToJoin = (view: EscrowView) =>
  view.active && !view.me.current && view.me.decision !== "refused";

/**
 * Join, refuse or put off escrow, or for a person who joined, make new shares.
 * Every way out ends in `unlock`, which sends `dek`.
 */
export function EscrowPrompt(props: {
  view: EscrowView;
  dek: Bytes;
  unlock(): Promise<void>;
}) {
  const me = useMe();
  const [view, setView] = useState(props.view);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Why the last Join or Continue saved nothing.
  const [refused, setRefused] = useState<"changed" | "inactive" | null>(null);

  /** Runs `step`, then unlocks, unless it answers "again": the prompt shows itself again. */
  async function act(step: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      if ((await step()) === "again") return;
      await props.unlock();
    } catch (e) {
      setError(personalError(e));
    } finally {
      setBusy(false);
    }
  }

  const joinNow = () =>
    act(async () => {
      setRefused(null);
      try {
        await join(props.dek, me.user.id, view);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        if (e.code === "ESCROW_LIST_CHANGED") {
          const next = await getEscrow();
          if (next.active) {
            setView(next);
            setRefused("changed");
            return "again";
          }
        } else if (e.code !== "ESCROW_NOT_ACTIVE") {
          throw e;
        }
        setRefused("inactive");
        return "again";
      }
    });

  const accepted = view.me.decision === "accepted";
  const heading = (
    <h1 key={view.listHash} tabIndex={-1} ref={focusOnMount}>
      {accepted
        ? "The custodians have changed, or a custodian has seen one share of your key"
        : "Recovery through custodians"}
    </h1>
  );
  const status = (
    <>
      {busy && <p role="status">Opening your personal space.</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
  // The pressed button is gone, so the words are an alert.
  if (refused === "inactive") {
    return (
      <main className="narrow">
        {heading}
        <p role="alert">
          {accepted
            ? "Recovery through custodians is not active for you right now, so no new shares were made. You will be asked again when it is active."
            : "Recovery through custodians is not active for you right now, so you have not joined. If you forget your passphrase, only your recovery codes let you back in. You will be asked again when it is active."}
        </p>
        <p className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => act(async () => {})}
          >
            Continue
          </button>
        </p>
        {status}
      </main>
    );
  }
  return (
    <main className="narrow">
      {heading}
      {/* An alert, not a status: the heading takes focus in the same render. */}
      {refused === "changed" && (
        <p role="alert">
          {accepted
            ? "The custodians changed, so no new shares were made. Read who they are now, then continue."
            : "The custodians changed, so you have not joined. Read who they are now, then join."}
        </p>
      )}
      {accepted ? (
        <>
          <ul className="people" aria-label="Custodians">
            {shareHolders(view).map((c) => (
              <li key={c.userId}>
                <span className="name">{c.name}</span>
                <span className="meta">{c.email}</span>
              </li>
            ))}
          </ul>
          <p>
            Continue makes new shares for these custodians and deletes the old
            ones.
          </p>
        </>
      ) : (
        <>
          <p>{escrowParagraph(view)}</p>
          <p>{CHOICE_SEEN}</p>
        </>
      )}
      <p className="actions">
        <button type="button" disabled={busy} onClick={joinNow}>
          {accepted ? "Continue" : "Join"}
        </button>
        {!accepted && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => act(() => refuse(props.dek))}
          >
            Refuse
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => act(async () => {})}
        >
          Not now
        </button>
      </p>
      {!accepted && (
        <p>
          Not now opens your notes as before. You can export them first and
          decide later.
        </p>
      )}
      {status}
    </main>
  );
}

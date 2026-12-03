import { type FormEvent, useState } from "react";
import { ApiError } from "../api/client";
import {
  ESCROW_INACTIVE,
  escrowParagraph,
  loseBothSentence,
  privacySentence,
} from "../copy";
import { canonicalCode } from "../crypto/keys";
import { type EscrowView, useEscrow } from "../escrow";
import { chosenPassphrase, codesSeen, setUp } from "../personal";
import { Alerts } from "./Members";
import { focusOnMount, KeyForm, NewPassphraseFields } from "./PersonalUnlock";
import { useMe } from "./Shell";

/** The 8 codes, numbered, until the user types one of them back. The desktop app's backup key, when given, shows beneath them. */
export function RecoveryCodes(props: {
  codes: string[];
  backupKey?: string;
  onConfirmed(): void;
}) {
  const me = useMe();
  const [error, setError] = useState<string | null>(null);

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = canonicalCode(
      String(new FormData(e.currentTarget).get("code")),
    );
    if (props.codes.some((c) => canonicalCode(c) === typed)) {
      codesSeen(me.user.id);
      props.onConfirmed();
    } else {
      setError("That is not one of the codes above.");
    }
  }

  return (
    <>
      <p>
        Each code opens your personal space once if you forget your passphrase.
        Write them down or print this page, and keep them away from this
        computer. They are shown only now.
      </p>
      <ol className="codes" aria-label="Recovery codes">
        {props.codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      {props.backupKey !== undefined && (
        <>
          <h2>Backup key</h2>
          <p className="secret">
            <code>{props.backupKey}</code>
          </p>
          <p>
            A backup of this computer's notes can only be opened with this key.
            Keep it with your recovery codes. It is shown once.
          </p>
        </>
      )}
      <form onSubmit={onSubmit}>
        <label>
          Type one of the codes
          <input name="code" autoComplete="off" spellCheck={false} required />
        </label>
        {error !== null && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p>
          <button type="submit">Continue</button>
        </p>
      </form>
    </>
  );
}

/** The answers to a set-up whose custodians are no longer the ones the page showed. */
const CHANGED = new Set([
  "ESCROW_REQUIRED",
  "ESCROW_NOT_ACTIVE",
  "ESCROW_LIST_CHANGED",
]);

/** `view` as it will be once set-up has split the key to its custodians. */
const joined = (view: EscrowView): EscrowView =>
  view.active
    ? {
        ...view,
        me: {
          ...view.me,
          shares: view.keys.length,
          usable: view.keys.length,
          threshold: view.threshold,
        },
      }
    : view;

/** First use: a passphrase, then the recovery codes, shown once. */
export function PersonalSetup(props: { onDone(): void }) {
  const me = useMe();
  const { view, error, reload } = useEscrow();
  const [changed, setChanged] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [backupKey, setBackupKey] = useState<string | null>(null);

  if (codes !== null) {
    return (
      <main className="narrow">
        <h1 key="codes" tabIndex={-1} ref={focusOnMount}>
          Save your recovery codes
        </h1>
        <RecoveryCodes
          codes={codes}
          backupKey={backupKey ?? undefined}
          onConfirmed={async () => {
            if (backupKey !== null)
              await window.aiosDesktop?.backupKeySeen().catch(() => {});
            props.onDone();
          }}
        />
      </main>
    );
  }
  return (
    <main className="narrow">
      <h1 key="setup" tabIndex={-1} ref={focusOnMount}>
        Set up your personal space
      </h1>
      <Alerts
        errors={[
          error,
          changed
            ? "The custodians changed while you were setting up. Read who they are now, then set up again."
            : null,
        ]}
      />
      {view !== null && (
        <>
          <p>{privacySentence(joined(view))}</p>
          <p>{loseBothSentence(joined(view))}</p>
          {view.mode === "escrow" && !view.active && <p>{ESCROW_INACTIVE}</p>}
          {/* Keyed by the list, so a changed list shows its box unticked. */}
          <KeyForm
            key={view.listHash ?? "inactive"}
            submit="Set up"
            wait="Setting up your personal space. This takes a few seconds."
            onSubmit={async (form) => {
              setChanged(false);
              let made: string[];
              try {
                // The view the page shows: no share goes to a custodian the person was not shown.
                made = await setUp(
                  chosenPassphrase(form, me.user.email),
                  me.user.id,
                  view,
                );
              } catch (e) {
                if (!(e instanceof ApiError && CHANGED.has(e.code))) throw e;
                await reload();
                // Not active: the reloaded view shows the not-active paragraph and no list.
                setChanged(e.code !== "ESCROW_NOT_ACTIVE");
                return;
              }
              // The space is set up by now, so a failed call must not hide the codes.
              setBackupKey(
                (await window.aiosDesktop?.takeBackupKey().catch(() => null)) ??
                  null,
              );
              setCodes(made);
            }}
          >
            {view.active && (
              <>
                <p>{escrowParagraph(view)}</p>
                <label className="check">
                  <input type="checkbox" name="custodians-read" required />I
                  have read who the custodians are
                </label>
              </>
            )}
            <NewPassphraseFields />
          </KeyForm>
        </>
      )}
    </main>
  );
}

import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useBlocker } from "react-router";
import { noWayBack, privacySentence } from "../copy";
import type { Bytes } from "../crypto/keys";
import {
  carriesShares,
  type EscrowView,
  getEscrow,
  holdsShares,
  useEscrow,
} from "../escrow";
import {
  chosenPassphrase,
  type NewKek,
  newKek,
  openWithCode,
  openWithPassphrase,
  PassphraseLostError,
  personalError,
  type Status,
  sendKey,
  setPassphrase,
} from "../personal";
import {
  AskCustodians,
  CustodiansFinish,
  ReplaceKeyScreen,
  type Replacing,
  replaceKey,
} from "./AskCustodians";
import { asksToJoin, EscrowPrompt } from "./EscrowPrompt";
import { Alerts } from "./Members";
import { useMe } from "./Shell";

/**
 * The ref of a personal screen's heading, with `tabIndex={-1}`: focuses it
 * when the screen appears, so a screen reader starts there. Screens that
 * replace each other in one place key their headings apart, or React keeps
 * the old element and this never runs.
 */
export const focusOnMount = (heading: HTMLElement | null) => {
  heading?.focus();
};

/** Decorative: it always stands beside its words. */
export function LockIcon() {
  return (
    <svg
      className="lock"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M5 7V5a3 3 0 0 1 6 0v2h1.5v8h-9V7zm1.5 0h3V5a1.5 1.5 0 0 0-3 0z"
      />
    </svg>
  );
}

/**
 * Empties `form`'s inputs through each one's value setter. React's value
 * tracker wraps that setter and keeps the last value it saw, which `reset()`
 * goes around, so a typed passphrase would stay reachable.
 */
function clearInputs(form: HTMLFormElement) {
  for (const input of form.querySelectorAll("input")) input.value = "";
}

/**
 * A form whose submit uses a passphrase or a code. It shows `wait` while that
 * runs and why it failed, and empties its fields on submit, so no passphrase
 * stays in the page or in React state.
 */
export function KeyForm(props: {
  submit: string;
  wait: string;
  /** The words for a passphrase that does not open the key. */
  wrong?: string;
  onSubmit(form: FormData): Promise<void>;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    clearInputs(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await props.onSubmit(form);
    } catch (err) {
      setError(personalError(err, props.wrong));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit}>
      {props.children}
      <p>
        <button type="submit" disabled={busy}>
          {props.submit}
        </button>
      </p>
      {busy && <p role="status">{props.wait}</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </form>
  );
}

export function PassphraseField({ label = "Passphrase", name = "passphrase" }) {
  return (
    <label>
      {label}
      <input
        name={name}
        type="password"
        autoComplete="current-password"
        required
      />
    </label>
  );
}

/** Read with `chosenPassphrase`. */
export function NewPassphraseFields() {
  const rule = useId();
  return (
    <>
      <label>
        New passphrase
        <input
          name="passphrase"
          type="password"
          autoComplete="new-password"
          aria-describedby={rule}
          required
        />
      </label>
      <p id={rule} className="hint">
        At least 14 characters, with at least 6 different ones. It stays in this
        browser.
      </p>
      <label>
        Type it again
        <input
          name="again"
          type="password"
          autoComplete="new-password"
          required
        />
      </label>
    </>
  );
}

/**
 * The passphrase, or a recovery code with a new passphrase. The code's key
 * stores the new passphrase before it unlocks, so no note shows first and a
 * reload after that finds the new passphrase working.
 */
export function PersonalUnlock(props: {
  status: Status;
  /** Reads the status again: after an unlock, or a take that may have spent a code. */
  reload(): void;
}) {
  const me = useMe();
  const heading = useId();
  const escrow = useEscrow();
  // The key a spent recovery code opened, kept until the session is unlocked.
  const recovered = useRef<Bytes | null>(null);
  // The key the passphrase opened, kept while the escrow prompt asks.
  const opened = useRef<Bytes | null>(null);
  const [prompt, setPrompt] = useState<EscrowView | null>(null);
  // After a completed recovery the key the passphrase opened is replaced before anything else.
  const [replacing, setReplacing] = useState<Replacing | null>(null);
  // The passphrase just typed, kept until the replacement runs.
  const typed = useRef<string | null>(null);
  // The key the custodians' answers rebuilt, kept until the session is unlocked.
  const rebuilt = useRef<Bytes | null>(null);
  const [finishing, setFinishing] = useState<string | null>(null);
  const [answersFailed, setAnswersFailed] = useState(false);
  // Whether this screen is gone, so a key that arrives later is zero-filled, not kept.
  const left = useRef(false);
  // Set when a step after the take failed: what failed, and whether the new passphrase is stored.
  const [unfinished, setUnfinished] = useState<{
    saved: boolean;
    error: string;
  } | null>(null);
  // A taken code's key with no new passphrase stored: leaving now spends the code for nothing.
  const [unsaved, setUnsaved] = useState(false);
  const blocker = useBlocker(unsaved);
  const onRebuilt = useCallback((dek: Bytes, requestId: string) => {
    rebuilt.current?.fill(0);
    rebuilt.current = dek;
    setAnswersFailed(false);
    setFinishing(requestId);
  }, []);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [unsaved]);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      recovered.current?.fill(0);
      opened.current?.fill(0);
      rebuilt.current?.fill(0);
      typed.current = null;
    };
  }, []);

  /** Saves `next` unless it is null (saved already), then unlocks. A failure keeps the key for another try. */
  async function finish(next: NewKek | null) {
    const dek = recovered.current as Bytes;
    let saved = next === null;
    try {
      if (next !== null) {
        await setPassphrase(next, dek);
        saved = true;
        setUnsaved(false);
      }
      await sendKey(dek);
    } catch (e) {
      if (left.current) {
        dek.fill(0);
        return;
      }
      // Said to someone who may have forgotten their current passphrase.
      const error =
        e instanceof PassphraseLostError
          ? e.unchanged
            ? "Your new passphrase is not saved."
            : "Your new passphrase may not be saved."
          : personalError(e);
      setUnfinished({ saved, error });
      return;
    }
    dek.fill(0);
    recovered.current = null;
    props.reload();
  }

  const guard = blocker.state === "blocked" && (
    <div className="notice">
      <p role="alert">
        Your recovery code is already used. Save a new passphrase before you
        leave, or you will need your old passphrase or another code to open your
        personal space.
      </p>
      <p className="actions">
        <button type="button" onClick={() => blocker.reset()}>
          Stay on this page
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => blocker.proceed()}
        >
          Leave anyway
        </button>
      </p>
    </div>
  );

  if (unfinished !== null) {
    return (
      <main className="narrow">
        {/* Keyed by `saved` too, so focus returns when the passphrase becomes saved. */}
        <h1
          key={unfinished.saved ? "finish-saved" : "finish"}
          tabIndex={-1}
          ref={focusOnMount}
        >
          Finish with your recovery code
        </h1>
        <p>
          Your recovery code is used and cannot be used again. Stay on this page
          to finish.{" "}
          {unfinished.saved
            ? "Your new passphrase is saved, and opens your personal space from now on."
            : "Enter your new passphrase again to save it."}
        </p>
        {/* One alert at a time: the guard's, or why the last try failed. */}
        {guard || (
          <p role="alert" className="error">
            {unfinished.error}
          </p>
        )}
        <KeyForm
          submit={unfinished.saved ? "Try again" : "Save passphrase"}
          wait="Saving your new passphrase and opening your personal space."
          onSubmit={async (form) => {
            if (unfinished.saved) return finish(null);
            let next: NewKek;
            try {
              next = await newKek(chosenPassphrase(form, me.user.email));
            } catch (e) {
              setUnfinished({ saved: false, error: personalError(e) });
              return;
            }
            await finish(next);
          }}
        >
          {!unfinished.saved && <NewPassphraseFields />}
        </KeyForm>
      </main>
    );
  }

  /** Sends the key the passphrase opened, then forgets it. A failure keeps it for another try. */
  async function sendOpened() {
    const dek = opened.current as Bytes;
    await sendKey(dek);
    // This unlock may have completed an answered request: the key is replaced now, not at the next unlock.
    const after = await getEscrow().catch(() => null);
    if (after?.me.rotationDue) return replaceDue(after);
    dek.fill(0);
    opened.current = null;
    typed.current = null;
    props.reload();
  }

  /** Rotates with the passphrase just typed; if that fails, opens the space with the old key. */
  const replace = (view: EscrowView) =>
    replaceKey(
      typed.current as string,
      me.user.id,
      view,
      setReplacing,
      async () => {
        const dek = opened.current as Bytes;
        await sendKey(dek);
        dek.fill(0);
        opened.current = null;
      },
    );

  // New shares go only to custodians the person is shown first.
  const replaceDue = async (view: EscrowView) => {
    if (carriesShares(view)) setReplacing({ kind: "confirm", view });
    else await replace(view);
  };

  if (replacing !== null) {
    return (
      <ReplaceKeyScreen
        due
        step={replacing}
        again={(view) => void replace(view)}
        done={() => {
          typed.current = null;
          opened.current?.fill(0);
          opened.current = null;
          // Still locked after a failure: the unlock form shows again.
          setReplacing(null);
          props.reload();
        }}
      />
    );
  }

  if (finishing !== null && rebuilt.current !== null) {
    const forget = () => {
      rebuilt.current?.fill(0);
      rebuilt.current = null;
      setFinishing(null);
    };
    return (
      <CustodiansFinish
        dek={rebuilt.current}
        requestId={finishing}
        view={escrow.view as EscrowView}
        failed={() => {
          forget();
          setAnswersFailed(true);
        }}
        done={() => {
          forget();
          props.reload();
        }}
      />
    );
  }

  if (prompt !== null) {
    return (
      <EscrowPrompt
        view={prompt}
        dek={opened.current as Bytes}
        unlock={sendOpened}
      />
    );
  }

  const codesLeft = props.status.recoveryCodesLeft;
  const view = escrow.view;
  const title = (
    <h1 key="unlock" tabIndex={-1} ref={focusOnMount}>
      Unlock your personal space
    </h1>
  );
  // No form before the view: its sentences and the prompt depend on it.
  if (view === null) {
    return (
      <main className="narrow">
        {title}
        {guard}
        <Alerts errors={[escrow.error]} />
        {escrow.error !== null && (
          <p>
            <button type="button" onClick={() => void escrow.reload()}>
              Try again
            </button>
          </p>
        )}
      </main>
    );
  }
  return (
    <main className="narrow">
      {title}
      {guard}
      <p>{privacySentence(view)}</p>
      <KeyForm
        submit="Unlock"
        wait="Opening your personal space. This takes a moment."
        wrong={codesLeft === 0 ? (noWayBack(view) ?? undefined) : undefined}
        onSubmit={async (form) => {
          const passphrase = String(form.get("passphrase"));
          const dek = await openWithPassphrase(passphrase);
          if (left.current) {
            dek.fill(0);
            return;
          }
          opened.current?.fill(0);
          opened.current = dek;
          // Read now, not at load: the prompt names the custodians as they are.
          const now = await getEscrow().catch((e: unknown) => {
            dek.fill(0);
            opened.current = null;
            throw e;
          });
          typed.current = passphrase;
          if (now.me.rotationDue) return replaceDue(now);
          // A release already made the person not current: escrow_release clears their list hash.
          if (asksToJoin(now)) setPrompt(now);
          else await sendOpened();
        }}
      >
        <PassphraseField />
      </KeyForm>
      <section aria-labelledby={heading}>
        <h2 id={heading}>Forgot your passphrase?</h2>
        {codesLeft === 0 ? (
          <p>You have no recovery codes left.</p>
        ) : (
          <>
            <p>
              {codesLeft === 1
                ? "1 recovery code is"
                : `${codesLeft} recovery codes are`}{" "}
              left. Each works once, and you choose a new passphrase with it.
            </p>
            <KeyForm
              submit="Unlock with a recovery code"
              wait="Checking the code and saving your new passphrase. This takes a few seconds."
              onSubmit={async (form) => {
                // Checked, and its slow derivation done, before the code is
                // sent, since sending it spends it.
                const next = await newKek(
                  chosenPassphrase(form, me.user.email),
                );
                // Guarded from before the take: leaving while it runs would spend the code too.
                setUnsaved(true);
                let dek: Bytes;
                try {
                  dek = await openWithCode(
                    String(form.get("code")),
                    me.user.id,
                  );
                } catch (e) {
                  setUnsaved(false);
                  // The take may have spent the code, so the count shown may be stale.
                  props.reload();
                  throw e;
                }
                if (left.current) {
                  dek.fill(0);
                  return;
                }
                recovered.current = dek;
                await finish(next);
              }}
            >
              <label>
                Recovery code
                <input
                  name="code"
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </label>
              <NewPassphraseFields />
            </KeyForm>
          </>
        )}
        {holdsShares(view) && (
          <AskCustodians
            view={view}
            failed={answersFailed}
            rebuilt={onRebuilt}
          />
        )}
      </section>
    </main>
  );
}

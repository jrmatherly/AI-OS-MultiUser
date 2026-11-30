import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { PRIVACY_SENTENCE } from "../copy";
import type { Bytes } from "../crypto/keys";
import {
  chosenPassphrase,
  openWithCode,
  personalError,
  type Status,
  sendKey,
  setPassphrase,
  unlock,
} from "../personal";
import { useMe } from "./Shell";

export const NO_WAY_BACK =
  "Without your passphrase or a recovery code, these notes cannot be recovered. Nothing has been deleted.";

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
    e.currentTarget.reset();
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
export function PersonalUnlock(props: { status: Status; onUnlocked(): void }) {
  const me = useMe();
  const heading = useId();
  // The key a spent recovery code opened, kept until the session is unlocked.
  const recovered = useRef<Bytes | null>(null);
  // Set when a step after the take failed: what failed, and whether the new passphrase is stored.
  const [unfinished, setUnfinished] = useState<{
    saved: boolean;
    error: string;
  } | null>(null);
  useEffect(
    () => () => {
      recovered.current?.fill(0);
    },
    [],
  );

  /** Saves `passphrase` unless it is null (saved already), then unlocks. A failure keeps the key for another try. */
  async function finish(passphrase: string | null) {
    const dek = recovered.current as Bytes;
    let saved = passphrase === null;
    try {
      if (passphrase !== null) {
        await setPassphrase(passphrase, dek);
        saved = true;
      }
      await sendKey(dek);
    } catch (e) {
      setUnfinished({ saved, error: personalError(e) });
      return;
    }
    dek.fill(0);
    recovered.current = null;
    props.onUnlocked();
  }

  if (unfinished !== null) {
    return (
      <main className="narrow">
        <h1 key="finish" tabIndex={-1} ref={focusOnMount}>
          Finish with your recovery code
        </h1>
        <p>
          Your recovery code is used and cannot be used again. Stay on this page
          to finish.{" "}
          {unfinished.saved
            ? "Your new passphrase is saved, and opens your personal space from now on."
            : "Enter your new passphrase again to save it."}
        </p>
        <p role="alert" className="error">
          {unfinished.error}
        </p>
        <KeyForm
          submit={unfinished.saved ? "Try again" : "Save passphrase"}
          wait="Saving your new passphrase and opening your personal space."
          onSubmit={(form) =>
            finish(
              unfinished.saved ? null : chosenPassphrase(form, me.user.email),
            )
          }
        >
          {!unfinished.saved && <NewPassphraseFields />}
        </KeyForm>
      </main>
    );
  }

  const left = props.status.recoveryCodesLeft;
  return (
    <main className="narrow">
      <h1 key="unlock" tabIndex={-1} ref={focusOnMount}>
        Unlock your personal space
      </h1>
      <p>{PRIVACY_SENTENCE}</p>
      <KeyForm
        submit="Unlock"
        wait="Opening your personal space. This takes a moment."
        wrong={left === 0 ? NO_WAY_BACK : undefined}
        onSubmit={async (form) => {
          await unlock(String(form.get("passphrase")));
          props.onUnlocked();
        }}
      >
        <PassphraseField />
      </KeyForm>
      <section aria-labelledby={heading}>
        <h2 id={heading}>Forgot your passphrase?</h2>
        {left === 0 ? (
          <p>You have no recovery codes left.</p>
        ) : (
          <>
            <p>
              {left === 1 ? "1 recovery code is" : `${left} recovery codes are`}{" "}
              left. Each works once, and you choose a new passphrase with it.
            </p>
            <KeyForm
              submit="Unlock with a recovery code"
              wait="Checking the code and saving your new passphrase. This takes a few seconds."
              onSubmit={async (form) => {
                // Checked before the code is sent, since sending it spends it.
                const next = chosenPassphrase(form, me.user.email);
                recovered.current = await openWithCode(
                  String(form.get("code")),
                  me.user.id,
                );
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
      </section>
    </main>
  );
}

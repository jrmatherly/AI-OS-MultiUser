import { type FormEvent, useState } from "react";
import { PRIVACY_SENTENCE } from "../copy";
import { canonicalCode } from "../crypto/keys";
import { chosenPassphrase, codesSeen, setUp } from "../personal";
import { focusOnMount, KeyForm, NewPassphraseFields } from "./PersonalUnlock";
import { useMe } from "./Shell";

/** The 8 codes, numbered, until the user types one of them back. */
export function RecoveryCodes(props: { codes: string[]; onConfirmed(): void }) {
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

/** First use: a passphrase, then the recovery codes, shown once. */
export function PersonalSetup(props: { onDone(): void }) {
  const me = useMe();
  const [codes, setCodes] = useState<string[] | null>(null);

  if (codes !== null) {
    return (
      <main className="narrow">
        <h1 key="codes" tabIndex={-1} ref={focusOnMount}>
          Save your recovery codes
        </h1>
        <RecoveryCodes codes={codes} onConfirmed={props.onDone} />
      </main>
    );
  }
  return (
    <main className="narrow">
      <h1 key="setup" tabIndex={-1} ref={focusOnMount}>
        Set up your personal space
      </h1>
      <p>{PRIVACY_SENTENCE}</p>
      <p>
        Choose a passphrase to protect it. If you lose both the passphrase and
        your recovery codes, nobody can open these notes, not even an
        administrator.
      </p>
      <KeyForm
        submit="Set up"
        wait="Setting up your personal space. This takes a few seconds."
        onSubmit={async (form) =>
          setCodes(
            await setUp(chosenPassphrase(form, me.user.email), me.user.id),
          )
        }
      >
        <NewPassphraseFields />
      </KeyForm>
    </main>
  );
}

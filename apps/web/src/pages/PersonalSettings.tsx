import { type ReactNode, useId, useRef, useState } from "react";
import { Link } from "react-router";
import {
  changePassphrase,
  chosenPassphrase,
  replaceCodes,
  rotate,
} from "../personal";
import { RecoveryCodes } from "./PersonalSetup";
import {
  focusOnMount,
  KeyForm,
  NewPassphraseFields,
  PassphraseField,
} from "./PersonalUnlock";
import { useMe } from "./Shell";

/** A section that asks for the passphrase, makes codes with it, and shows them until one is typed back. */
function CodesSection(props: {
  title: string;
  submit: string;
  wait: string;
  done: string;
  make(passphrase: string): Promise<string[]>;
  children: ReactNode;
}) {
  const heading = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <section aria-labelledby={heading}>
      <h2 id={heading} tabIndex={-1} ref={title}>
        {props.title}
      </h2>
      {props.children}
      {codes === null ? (
        <KeyForm
          submit={props.submit}
          wait={props.wait}
          onSubmit={async (form) => {
            setSaved(false);
            setCodes(await props.make(String(form.get("passphrase"))));
          }}
        >
          <PassphraseField />
        </KeyForm>
      ) : (
        <>
          <h3 tabIndex={-1} ref={focusOnMount}>
            Save your new codes
          </h3>
          <RecoveryCodes
            codes={codes}
            onConfirmed={() => {
              setCodes(null);
              setSaved(true);
              // The codes and the field that had focus go, and the section stays.
              title.current?.focus();
            }}
          />
        </>
      )}
      {saved && <p role="status">{props.done}</p>}
    </section>
  );
}

/** Each change asks for the passphrase again: the page keeps no key. */
export function PersonalSettings() {
  const me = useMe();
  const change = useId();
  const transfer = useId();
  const [changed, setChanged] = useState(false);

  return (
    <main className="wide">
      <h1 tabIndex={-1} ref={focusOnMount}>
        Personal settings
      </h1>

      <section aria-labelledby={change}>
        <h2 id={change}>Change your passphrase</h2>
        <KeyForm
          submit="Change passphrase"
          wait="Changing your passphrase. This takes a few seconds."
          onSubmit={async (form) => {
            setChanged(false);
            const next = chosenPassphrase(form, me.user.email);
            await changePassphrase(String(form.get("current")), next);
            setChanged(true);
          }}
        >
          <PassphraseField label="Current passphrase" name="current" />
          <NewPassphraseFields />
        </KeyForm>
        {changed && <p role="status">Your passphrase is changed.</p>}
      </section>

      <CodesSection
        title="Make new recovery codes"
        submit="Make new codes"
        wait="Making new codes."
        done="Your new codes are saved."
        make={(p) => replaceCodes(p, me.user.id)}
      >
        <p>Your old codes stop working, used or not.</p>
      </CodesSection>

      <CodesSection
        title="Replace your key"
        submit="Replace key"
        wait="Re-encrypting your notes. Keep this page open."
        done="Your key is replaced and your new codes are saved."
        make={(p) => rotate(p, me.user.id)}
      >
        <p>
          Re-encrypts every personal note under a new key and makes new recovery
          codes. Do this if your key or your codes may have been seen. Your
          passphrase stays the same, and your other signed-in browsers lock.
        </p>
      </CodesSection>

      <section aria-labelledby={transfer}>
        <h2 id={transfer}>Export</h2>
        <p>
          <Link to="/personal/transfer">Export your personal notes</Link>, or
          import Markdown into them.
        </p>
      </section>
    </main>
  );
}

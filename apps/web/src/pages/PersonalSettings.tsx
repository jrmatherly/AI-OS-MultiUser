import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { post } from "../api/client";
import { CHOICE_SEEN, escrowParagraph, TOO_FEW } from "../copy";
import {
  covered,
  type EscrowView,
  holdsShares,
  join,
  useEscrow,
} from "../escrow";
import {
  changePassphrase,
  chosenPassphrase,
  openWithPassphrase,
  replaceCodes,
  rotate,
} from "../personal";
import { Alerts } from "./Members";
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

const STATES: Record<EscrowView["requests"][number]["status"], string> = {
  open: "Open",
  completed: "Completed",
  cancelled: "Cancelled",
};

const when = (iso: string) => new Date(iso).toLocaleString();

/** The recovery mode, the custodians, joining, and every recovery asked for. */
function RecoverySection(props: {
  view: EscrowView;
  reload(): Promise<unknown>;
}) {
  const me = useMe();
  const activity = useId();
  const { view } = props;
  const [joined, setJoined] = useState(false);
  // Once the activity below is on screen. This page shows only while the space
  // is unlocked, which the server checks too. A failure leaves the notice up,
  // to be cleared on the next visit.
  useEffect(() => {
    post("/api/personal/escrow/seen", {}).catch(() => {});
  }, []);
  return (
    <section aria-labelledby="recovery">
      <h2 id="recovery">Recovery</h2>
      {view.mode === "codes" ? (
        <p>Only your passphrase and your recovery codes open your notes.</p>
      ) : (
        <>
          <p>This organization has turned on recovery through custodians.</p>
          {view.custodians.length === 0 ? (
            <p>No custodian is in place yet.</p>
          ) : (
            <ul className="people" aria-label="Custodians">
              {view.custodians.map((c) => (
                <li key={c.userId}>
                  <span className="name">{c.name}</span>
                  <span className="meta">
                    {c.email}, key fingerprint <code>{c.keyFingerprint}</code>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p>
            {!holdsShares(view)
              ? "The custodians hold no share of your key."
              : covered(view)
                ? "The custodians hold shares of your key."
                : TOO_FEW}
          </p>
          {view.active && view.me.decision !== "accepted" && (
            <KeyForm
              key={view.listHash}
              submit="Join"
              wait="Making shares of your key for the custodians."
              onSubmit={async (form) => {
                setJoined(false);
                const dek = await openWithPassphrase(
                  String(form.get("passphrase")),
                );
                try {
                  await join(dek, me.user.id, view);
                } finally {
                  dek.fill(0);
                  await props.reload();
                }
                setJoined(true);
              }}
            >
              <p>{escrowParagraph(view)}</p>
              <p>{CHOICE_SEEN}</p>
              <PassphraseField />
            </KeyForm>
          )}
          {joined && <p role="status">You joined.</p>}
        </>
      )}
      {view.me.ended !== null && (
        <p>
          Recovery through custodians was turned off on{" "}
          {new Date(view.me.ended).toLocaleDateString()}. The copies of your key
          that custodians could open were deleted from this server. Backups made
          before that date still hold them. Rotating your key makes those copies
          useless for anything you write from now on.
        </p>
      )}
      <h3 id={activity}>Recovery activity</h3>
      {view.requests.length === 0 ? (
        <p>No recovery has been asked for.</p>
      ) : (
        <ul aria-labelledby={activity}>
          {view.requests.map((q) => (
            <li key={q.id}>
              Asked for on {when(q.openedAt)}. {STATES[q.status]}.
              {q.releases.length > 0 && (
                <ul>
                  {q.releases.map((r) => (
                    <li key={r.custodianId}>
                      {r.name ?? "A former custodian"} released a share on{" "}
                      {when(r.releasedAt)}.
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      <p>
        <Link to="/custodian">Custodian key</Link>
      </p>
    </section>
  );
}

/** Each change asks for the passphrase again: the page keeps no key. */
export function PersonalSettings() {
  const me = useMe();
  const change = useId();
  const transfer = useId();
  const [changed, setChanged] = useState(false);
  const escrow = useEscrow();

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

      <Alerts errors={[escrow.error]} />
      {escrow.view !== null && (
        <RecoverySection view={escrow.view} reload={escrow.reload} />
      )}

      <CodesSection
        title="Replace your key"
        submit="Replace key"
        wait="Re-encrypting your notes. Keep this page open."
        done="Your key is replaced and your new codes are saved."
        make={(p) =>
          // The shares go to the custodians this page shows, and only for a person who joined.
          rotate(p, me.user.id, escrow.view ?? undefined).finally(escrow.reload)
        }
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

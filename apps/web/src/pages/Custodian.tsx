import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { api, errorMessage } from "../api/client";
import { count } from "../copy";
import { EscrowUnsupportedError } from "../crypto/escrow";
import { canonicalCode, newCode } from "../crypto/keys";
import { getEscrow, makeCustodianKey } from "../escrow";
import { Alerts } from "./Members";
import { focusOnMount } from "./PersonalUnlock";
import { useMe } from "./Shell";

/** `GET /api/custodian/key`. A fingerprint is null with no such key. */
type CustodianKey = {
  userId: string;
  keyFingerprint: string | null;
  pendingFingerprint: string | null;
  /** Named in the settings with this key: the key is in use. */
  current: boolean;
  /** Neither an owner nor an administrator. */
  eligible: boolean;
};

const UNSUPPORTED =
  "This browser cannot do this. Use a current version of Chrome, Edge, Firefox or Safari.";

/** The code, shown once, until the person types it back; then the key it gives is made. */
function CodeStep(props: { done(): void; cancel(): void }) {
  const me = useMe();
  // Shown once: it lives only in this step and goes with it.
  const [code] = useState(newCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = canonicalCode(
      String(new FormData(e.currentTarget).get("code")),
    );
    if (typed !== canonicalCode(code)) {
      setError("That is not the code above.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await makeCustodianKey(code, me.user.id);
      props.done();
    } catch (err) {
      setError(
        err instanceof EscrowUnsupportedError ? UNSUPPORTED : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2 tabIndex={-1} ref={focusOnMount}>
        Your custodian code
      </h2>
      <p className="secret">
        <code>{code}</code>
      </p>
      <p>
        Keep it somewhere only you can reach: it cannot be shown again, and
        nobody can reset it.
      </p>
      <form onSubmit={onSubmit}>
        <label>
          Type the code
          <input name="code" autoComplete="off" spellCheck={false} required />
        </label>
        {error !== null && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <p className="actions">
          <button type="submit" disabled={busy}>
            Make the key
          </button>
          <button type="button" className="secondary" onClick={props.cancel}>
            Cancel
          </button>
        </p>
        {busy && <p role="status">Making your key.</p>}
      </form>
    </>
  );
}

/** `/custodian`: a custodian's own key. */
export function Custodian() {
  const [key, setKey] = useState<CustodianKey | null>(null);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"show" | "confirm" | "code">("show");

  const load = useCallback(() => {
    Promise.all([api<CustodianKey>("/api/custodian/key"), getEscrow()]).then(
      ([k, v]) => {
        setKey(k);
        setThreshold(v.threshold);
      },
      (e: unknown) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(load, [load]);

  let body: ReactNode = null;
  if (key !== null && threshold !== null) {
    const inUse = key.current && key.keyFingerprint !== null;
    if (!key.eligible) {
      body = <p>An owner or an administrator cannot be a custodian.</p>;
    } else if (step === "code") {
      body = (
        <CodeStep
          done={() => {
            setStep("show");
            load();
          }}
          cancel={() => setStep("show")}
        />
      );
    } else {
      body = (
        <>
          {inUse && (
            <p>
              You are a custodian. Your key's fingerprint is{" "}
              <code>{key.keyFingerprint}</code>.
            </p>
          )}
          {key.pendingFingerprint !== null && (
            <p>
              Your new key is not in use yet. Give these two values to whoever
              runs this server yourself, by voice or in person, never through
              this app and never through someone else: your user id{" "}
              <code>{key.userId}</code> and your key's fingerprint{" "}
              <code>{key.pendingFingerprint}</code>.
            </p>
          )}
          {!inUse && key.pendingFingerprint === null && (
            <>
              <p>
                A custodian helps a colleague back into their personal notes
                when they have lost both their passphrase and their recovery
                codes. It always takes {count(threshold)} custodians. Make a key
                only if whoever runs this server asked you to. You will be shown
                a code. Keep it somewhere only you can reach: it cannot be shown
                again, and nobody can reset it.
              </p>
              <p>
                <button type="button" onClick={() => setStep("code")}>
                  Make a key
                </button>
              </p>
            </>
          )}
          {(inUse || key.pendingFingerprint !== null) &&
            (step === "confirm" ? (
              <div className="notice">
                <p>
                  Your present key keeps working until whoever runs this server
                  names the new one. When they do, every share you hold for
                  other people is deleted, and each person makes you a new one
                  the next time they open their notes.
                </p>
                <p className="actions">
                  <button type="button" onClick={() => setStep("code")}>
                    Make a new key
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setStep("show")}
                  >
                    Cancel
                  </button>
                </p>
              </div>
            ) : (
              <p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setStep(inUse ? "confirm" : "code")}
                >
                  Make a new key
                </button>
              </p>
            ))}
        </>
      );
    }
  }

  return (
    <main className="narrow">
      <h1 tabIndex={-1} ref={focusOnMount}>
        Custodian key
      </h1>
      <Alerts errors={[error]} />
      {body}
    </main>
  );
}

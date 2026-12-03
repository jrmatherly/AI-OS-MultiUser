import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { api, errorMessage } from "../api/client";
import { count } from "../copy";
import {
  custodianKey,
  EscrowUnsupportedError,
  keyFingerprint,
  ShareOpenError,
} from "../crypto/escrow";
import {
  canonicalCode,
  MalformedRecoveryCodeError,
  newCode,
} from "../crypto/keys";
import {
  answerRequest,
  getEscrow,
  makeCustodianKey,
  requestCode,
} from "../escrow";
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

/** `GET /api/custodian/requests`: the open requests this custodian holds a share for. */
type CustodianRequest = {
  id: string;
  userId: string;
  name: string | null;
  email: string | null;
  openedAt: string;
  expiresAt: string;
  recipientKey: string;
  context: { type: string; at: string }[];
  released: boolean;
};

const day = (iso: string) => new Date(iso).toLocaleDateString();
const when = (iso: string) => new Date(iso).toLocaleString();

/** The account events a custodian weighs before answering, as sentences. */
const EVENTS: Record<string, (on: string) => string> = {
  "admin.password-reset": (on) =>
    `An administrator reset this person's password on ${on}.`,
  "passkey.removed": (on) =>
    `An administrator removed this person's passkeys on ${on}.`,
  "directory.linked": (on) =>
    `This person's account was linked to the directory on ${on}.`,
  "directory.added": (on) => `The directory added this person on ${on}.`,
  "directory.removed": (on) => `The directory removed this person on ${on}.`,
  "personal.unlocked": (on) => `This person's notes were last opened on ${on}.`,
  "account.created": (on) => `This person's account was made on ${on}.`,
};

const BEFORE_YOU_ANSWER =
  "Before you answer, speak to the person, by voice or in person, on a number you already had. Check that the code they read you matches the one shown here. If you cannot reach them, do not answer. A password reset or a directory change shortly before a request is what an attack looks like. A sign-in through your organization's identity provider leaves no event here.";

const SHARE_DID_NOT_OPEN =
  "Your share did not open. Do not answer again, and tell whoever runs this server.";

/** One open request: who asked, the code to compare, the account's events, and the release. */
function RequestItem(props: {
  request: CustodianRequest;
  keyFingerprint: string;
  threshold: number;
}) {
  const me = useMe();
  const q = props.request;
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [sent, setSent] = useState(q.released);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void requestCode(q).then(setFingerprint);
  }, [q]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const field = e.currentTarget.elements.namedItem(
      "code",
    ) as HTMLInputElement;
    const code = field.value;
    field.value = "";
    setBusy(true);
    setError(null);
    try {
      // Checked before the release, which the person is told of.
      const { publicKey } = await custodianKey(code, me.user.id);
      if ((await keyFingerprint(publicKey)) !== props.keyFingerprint) {
        setError("That is not your custodian code.");
        return;
      }
      await answerRequest(code, me.user.id, q);
      setSent(true);
    } catch (err) {
      setError(
        err instanceof ShareOpenError
          ? SHARE_DID_NOT_OPEN
          : err instanceof MalformedRecoveryCodeError
            ? "That is not your custodian code."
            : err instanceof EscrowUnsupportedError
              ? UNSUPPORTED
              : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  const who = q.name ?? "A former member";
  return (
    <li>
      <h3>
        {who}
        {q.email !== null && <span className="meta"> {q.email}</span>}
      </h3>
      <p>
        Asked for on {when(q.openedAt)}. The code is{" "}
        <code>{fingerprint ?? "…"}</code>.
      </p>
      {q.context.length > 0 && (
        <ul>
          {q.context.map((c) => (
            <li key={c.type}>
              {(EVENTS[c.type] ?? ((on) => `${c.type} on ${on}.`))(day(c.at))}
            </li>
          ))}
        </ul>
      )}
      {sent ? (
        <p role="status">
          Your share was sent. {count(props.threshold, true)} custodians must
          answer.
        </p>
      ) : (
        <form onSubmit={onSubmit}>
          <label>
            Custodian code
            <input name="code" autoComplete="off" spellCheck={false} required />
          </label>
          <p>
            <button type="submit" disabled={busy}>
              Release my share
            </button>
          </p>
          {busy && <p role="status">Releasing your share.</p>}
          {error !== null && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </form>
      )}
    </li>
  );
}

/** `/custodian`: a custodian's own key, and the requests waiting for an answer. */
export function Custodian() {
  const [key, setKey] = useState<CustodianKey | null>(null);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [requests, setRequests] = useState<CustodianRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"show" | "confirm" | "code">("show");

  const load = useCallback(() => {
    Promise.all([
      api<CustodianKey>("/api/custodian/key"),
      getEscrow(),
      api<CustodianRequest[]>("/api/custodian/requests"),
    ]).then(
      ([k, v, r]) => {
        setKey(k);
        setThreshold(v.threshold);
        setRequests(r);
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
          {inUse && requests.length > 0 && (
            <section aria-labelledby="requests">
              <h2 id="requests">Requests</h2>
              <p>{BEFORE_YOU_ANSWER}</p>
              <ul>
                {requests.map((q) => (
                  <RequestItem
                    key={q.id}
                    request={q}
                    keyFingerprint={key.keyFingerprint as string}
                    threshold={threshold}
                  />
                ))}
              </ul>
            </section>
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

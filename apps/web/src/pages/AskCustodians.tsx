import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { count, custodianNames, custodiansNeeded } from "../copy";
import { requestFingerprint, ShareOpenError } from "../crypto/escrow";
import { type Bytes, MalformedRecoveryCodeError } from "../crypto/keys";
import { forgetRequestKey, requestPublicKey } from "../crypto/request-key";
import {
  askCustodians,
  type EscrowView,
  getEscrow,
  type OpenRequest,
  openRequest,
  RequestKeyMissingError,
  rebuildKey,
  shareHolders,
} from "../escrow";
import {
  b64,
  chosenPassphrase,
  newKek,
  personalError,
  rotate,
  sendKey,
  setPassphrase,
} from "../personal";
import { RecoveryCodes } from "./PersonalSetup";
import { focusOnMount, KeyForm, NewPassphraseFields } from "./PersonalUnlock";
import { useMe } from "./Shell";

const POLL_MS = 15_000;

const ANSWERS_FAILED =
  "The custodians' answers did not open your notes. Ask again.";
const MISMATCH =
  "This request does not match the key this browser made. Do not read any code to the custodians. Start a new request, and tell an owner.";

type Step =
  | { kind: "loading" | "idle" | "failed" | "missing" | "mismatch" }
  | {
      kind: "waiting";
      id: string;
      fingerprint: string;
      answered: number;
      /** Shown only on the screen that opened the request. */
      code?: string;
    };

/** States only a new request leaves. */
const final = (s: Step) => s.kind === "failed" || s.kind === "mismatch";

const answered = (q: OpenRequest) =>
  q.releases.filter((r) => r.resealed !== null).length;

/** Groups of four, as recovery codes are shown. */
const grouped = (code: string) => (code.match(/.{1,4}/g) as string[]).join("-");

/**
 * Under the recovery-code field, for a person who holds shares: opens a
 * request, checks for answers while open, and hands the rebuilt key to
 * `rebuilt`, which owns it from then on. The code read to the custodians comes
 * from the key this browser made, never from the server's copy of it.
 */
export function AskCustodians(props: {
  view: EscrowView;
  /** The last rebuilt key failed the server's check. */
  failed: boolean;
  rebuilt(dek: Bytes, requestId: string): void;
}) {
  const { view, rebuilt } = props;
  const [step, setStep] = useState<Step>({
    kind: props.failed ? "failed" : "loading",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A request code the person typed, once it matched the request's key.
  const typed = useRef<string | undefined>(undefined);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  /** Rebuilds the key from `q` if enough answers are in. */
  const tryRebuild = useCallback(
    async (q: OpenRequest) => {
      let dek: Bytes | null;
      try {
        dek = await rebuildKey(view, q, typed.current);
      } catch (e) {
        if (e instanceof RequestKeyMissingError) {
          setStep({ kind: "missing" });
        } else if (e instanceof ShareOpenError) {
          setStep({ kind: "failed" });
        } else {
          throw e;
        }
        return;
      }
      if (dek === null) return;
      if (left.current) {
        dek.fill(0);
        return;
      }
      rebuilt(dek, q.id);
    },
    [view, rebuilt],
  );

  /**
   * Reads the open request: none shows the button again; one whose key this
   * browser cannot find asks for the code; one whose key differs from the
   * browser's shows no code; otherwise how many answered.
   */
  const check = useCallback(async () => {
    try {
      const q = await openRequest();
      if (left.current) return;
      if (q === null) {
        setStep((s) => (final(s) ? s : { kind: "idle" }));
        return;
      }
      const mine = await requestPublicKey(q.id, typed.current);
      if (left.current) return;
      if (mine === null) {
        setStep((s) => (final(s) ? s : { kind: "missing" }));
        return;
      }
      if (b64(mine) !== q.recipientKey) {
        setStep({ kind: "mismatch" });
        return;
      }
      const fingerprint = await requestFingerprint(mine);
      setStep((s) =>
        final(s)
          ? s
          : {
              kind: "waiting",
              id: q.id,
              fingerprint,
              answered: answered(q),
              ...(s.kind === "waiting" && s.id === q.id && { code: s.code }),
            },
      );
      await tryRebuild(q);
    } catch (e) {
      if (!left.current) setError(personalError(e));
    }
  }, [tryRebuild]);

  useEffect(() => {
    if (step.kind === "loading") void check();
  }, [step.kind, check]);
  useEffect(() => {
    if (step.kind !== "waiting") return;
    const timer = setInterval(() => void check(), POLL_MS);
    return () => clearInterval(timer);
  }, [step.kind, check]);

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      const r = await askCustodians();
      if (left.current) return;
      typed.current = undefined;
      setStep({
        kind: "waiting",
        id: r.id,
        fingerprint: r.fingerprint,
        answered: 0,
        code: r.code,
      });
    } catch (e) {
      setError(personalError(e));
    } finally {
      setBusy(false);
    }
  }

  const askButton = (label: string) => (
    <p>
      <button type="button" disabled={busy} onClick={ask}>
        {label}
      </button>
    </p>
  );
  const needed = custodiansNeeded(view);

  return (
    <>
      {step.kind === "idle" && askButton("Ask the custodians")}
      {step.kind === "failed" && (
        <>
          <p role="alert">{ANSWERS_FAILED}</p>
          {askButton("Start a new request")}
        </>
      )}
      {step.kind === "mismatch" && (
        <>
          <p role="alert">{MISMATCH}</p>
          {askButton("Start a new request")}
        </>
      )}
      {step.kind === "missing" && (
        <>
          <p role="alert">{new RequestKeyMissingError().message}</p>
          {askButton("Start a new request")}
          <KeyForm
            submit="Use the code"
            wait="Opening the custodians' answers."
            onSubmit={async (form) => {
              const code = String(form.get("code"));
              const q = await openRequest();
              if (q === null) {
                setStep({ kind: "idle" });
                return;
              }
              // Throws MalformedRecoveryCodeError for a mistyped code.
              const mine = await requestPublicKey(q.id, code);
              if (mine === null || b64(mine) !== q.recipientKey) {
                throw new MalformedRecoveryCodeError();
              }
              typed.current = code;
              await check();
            }}
          >
            <p>
              If you kept the request code, type it to finish this request here.
            </p>
            <label>
              Request code
              <input
                name="code"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
          </KeyForm>
        </>
      )}
      {step.kind === "waiting" && (
        <>
          <p>
            Ask {count(needed)} of these people to help: {custodianNames(view)}.
            Speak to each of them. Read them this code, so they know they are
            answering this request and not another:{" "}
            <code>{step.fingerprint}</code>. The request lasts 7 days. Keep
            using this browser, and keep the request code below. Either one is
            enough to finish the request. Without both, it cannot be finished.
          </p>
          {step.code !== undefined && (
            <>
              <p className="secret">
                Your request code: <code>{grouped(step.code)}</code>
              </p>
              <p>
                Keep it somewhere only you can reach. It is not sent to the
                server and cannot be shown again.
              </p>
            </>
          )}
          <p role="status">
            {step.answered} of {needed} custodians have answered.
          </p>
        </>
      )}
      {busy && <p role="status">Opening a request.</p>}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}

/** Replacing the key: who the new shares go to, the rotation, the new codes, or why it failed. */
export type Replacing =
  | { kind: "confirm"; view: EscrowView }
  | { kind: "rotating" }
  | { kind: "codes"; codes: string[] }
  | { kind: "unrotated"; error: string };

/**
 * Rotates with the custodians of `view`, which the person was shown. When they
 * changed meanwhile nothing is replaced, and the new ones are shown first. On
 * any other failure `unrotated` runs, to open the space with the old key.
 */
export async function replaceKey(
  passphrase: string,
  userId: string,
  view: EscrowView,
  show: (s: Replacing) => void,
  unrotated: () => Promise<void> = async () => {},
): Promise<void> {
  show({ kind: "rotating" });
  try {
    show({ kind: "codes", codes: await rotate(passphrase, userId, view) });
  } catch (e) {
    if (e instanceof ApiError && e.code === "ESCROW_LIST_CHANGED") {
      const next = await getEscrow().catch(() => null);
      if (next !== null) return show({ kind: "confirm", view: next });
    }
    let error = personalError(e);
    await unrotated().catch((u: unknown) => {
      error = personalError(u);
    });
    show({ kind: "unrotated", error });
  }
}

/** The steps of `replaceKey`. `again` rotates with the custodians shown. `due`: at an unlock, after a completed recovery, with the passphrase unchanged. */
export function ReplaceKeyScreen(props: {
  step: Replacing;
  again(view: EscrowView): void;
  done(): void;
  due?: boolean;
}) {
  const { step } = props;
  if (step.kind === "codes") {
    return (
      <main className="narrow">
        <h1 key="codes" tabIndex={-1} ref={focusOnMount}>
          Save your new recovery codes
        </h1>
        <RecoveryCodes codes={step.codes} onConfirmed={props.done} />
      </main>
    );
  }
  return (
    <main className="narrow">
      <h1 key="replace" tabIndex={-1} ref={focusOnMount}>
        Replace your key
      </h1>
      {props.due && step.kind !== "unrotated" && (
        <p>
          A recovery of your personal space through the custodians was
          completed, and your key has not been replaced since. It is replaced
          now, before your personal space opens, so the shares the custodians
          used stop working.
        </p>
      )}
      {step.kind === "rotating" && (
        <p role="status">
          Making a new key for your notes, so the shares the custodians used
          stop working.
        </p>
      )}
      {step.kind === "confirm" && (
        <>
          <ul className="people" aria-label="Custodians">
            {shareHolders(step.view).map((c) => (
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
          <p>
            <button type="button" onClick={() => props.again(step.view)}>
              Continue
            </button>
          </p>
        </>
      )}
      {step.kind === "unrotated" && (
        <>
          <p role="alert" className="error">
            {step.error}
          </p>
          <p>
            {props.due
              ? "Your personal space is open, but your key was not replaced. You will be asked again the next time you unlock. You can also replace it in your personal settings, so the shares the custodians used stop working."
              : "Your personal space is open with your new passphrase, but your key was not replaced. Replace it in your personal settings, so the shares the custodians used stop working."}
          </p>
          <p>
            <button type="button" onClick={props.done}>
              Continue
            </button>
          </p>
        </>
      )}
    </main>
  );
}

/**
 * With the key the custodians' answers rebuilt: a new passphrase, unlock, then
 * a new key and new codes, so the shares the custodians used stop working.
 * The new shares go to the custodians of `view`, the list the person was shown.
 */
export function CustodiansFinish(props: {
  dek: Bytes;
  requestId: string;
  view: EscrowView;
  /** The server refused the rebuilt key. */
  failed(): void;
  done(): void;
}) {
  const me = useMe();
  const [step, setStep] = useState<Replacing | null>(null);
  // Kept from the form until the key is replaced, for a Continue after the custodians changed.
  const passphrase = useRef<string | null>(null);
  useEffect(
    () => () => {
      passphrase.current = null;
    },
    [],
  );
  const replace = (view: EscrowView) =>
    replaceKey(passphrase.current as string, me.user.id, view, setStep);

  if (step !== null) {
    return (
      <ReplaceKeyScreen
        step={step}
        again={(view) => void replace(view)}
        done={() => {
          passphrase.current = null;
          props.done();
        }}
      />
    );
  }
  return (
    <main className="narrow">
      <h1 key="passphrase" tabIndex={-1} ref={focusOnMount}>
        Choose a new passphrase
      </h1>
      <KeyForm
        submit="Save passphrase"
        wait="Saving your new passphrase and opening your personal space."
        onSubmit={async (form) => {
          const next = await newKek(chosenPassphrase(form, me.user.email));
          try {
            await setPassphrase(next, props.dek);
          } catch (e) {
            if (e instanceof ApiError && e.code === "WRONG_KEY") {
              props.failed();
              return;
            }
            throw e;
          }
          await sendKey(props.dek);
          props.dek.fill(0);
          // The unlock closed the request: its key opens nothing more.
          await forgetRequestKey(props.requestId).catch(() => {});
          passphrase.current = next.passphrase;
          await replace(props.view);
        }}
      >
        <p>Enough custodians have answered.</p>
        <NewPassphraseFields />
      </KeyForm>
    </main>
  );
}

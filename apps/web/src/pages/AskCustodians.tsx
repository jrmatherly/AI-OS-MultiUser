import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api/client";
import { count, custodianNames, custodiansNeeded, keepAdvice } from "../copy";
import { requestFingerprint, ShareOpenError } from "../crypto/escrow";
import { type Bytes, MalformedRecoveryCodeError } from "../crypto/keys";
import { forgetRequestKey, requestPublicKey } from "../crypto/request-key";
import {
  askCustodians,
  carriesShares,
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
  Said,
  type Status,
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
  "This request does not match this browser's copy of it, so the code you read to the custodians is not shown. Start a new request, which cancels this one. If you already spoke to the custodians, tell them not to answer the old one. Tell an owner.";
const APP_MISSING =
  "This app does not hold this request. It was started somewhere else, or the app has quit since.";
const BAD_REQUEST_CODE =
  "That request code does not match this request. Type it again.";
const ENDED =
  "This request has ended. It expired, was cancelled, or was finished in another browser. Ask again if you still need to.";
const TOO_MANY =
  "Three requests were started in the last 24 hours. You can start another 24 hours after the first of them.";

type Step =
  | { kind: "loading" | "failed" | "missing" | "mismatch" }
  | { kind: "idle"; ended?: true }
  | {
      kind: "waiting";
      id: string;
      fingerprint: string;
      answered: number;
      /** The request code was typed here, not shown. */
      typed: boolean;
      /** Shown only on the screen that opened the request. */
      code?: string;
    };

/** States only a new request leaves. */
const final = (s: Step) => s.kind === "failed" || s.kind === "mismatch";

/** The step that follows `s` when no request is open. */
const none = (s: Step): Step =>
  s.kind === "waiting" || s.kind === "missing"
    ? { kind: "idle", ended: true }
    : { kind: "idle" };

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
      setError(null);
      if (q === null) {
        setStep((s) => (final(s) ? s : none(s)));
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
              typed: typed.current !== undefined,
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
        typed: false,
        code: r.code,
      });
    } catch (e) {
      // By status: the code TOO_MANY_REQUESTS is shared with other limits.
      setError(
        e instanceof ApiError && e.status === 429 ? TOO_MANY : personalError(e),
      );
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
  // As passkey.ts tells the desktop window: its storage ends when the app quits.
  const desktop = location.protocol === "app:";

  return (
    <>
      {step.kind === "idle" && (
        <>
          {step.ended && <p role="status">{ENDED}</p>}
          {askButton("Ask the custodians")}
        </>
      )}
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
          <p role="alert">
            {desktop ? APP_MISSING : new RequestKeyMissingError().message}
          </p>
          <KeyForm
            submit="Use the request code"
            wait="Opening the custodians' answers."
            onSubmit={async (form) => {
              const code = String(form.get("code"));
              const q = await openRequest();
              if (q === null) {
                setStep({ kind: "idle", ended: true });
                return;
              }
              const mine = await requestPublicKey(q.id, code).catch(
                (e: unknown) => {
                  throw e instanceof MalformedRecoveryCodeError
                    ? new Said(BAD_REQUEST_CODE)
                    : e;
                },
              );
              if (mine === null || b64(mine) !== q.recipientKey) {
                throw new Said(BAD_REQUEST_CODE);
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
          <p>
            If you do not have the request code, start a new request. Any
            custodian who already answered will have to answer again.
          </p>
          {askButton("Start a new request")}
          <p>
            If you did not start a request, unlock with your passphrase and tell
            an owner.
          </p>
        </>
      )}
      {step.kind === "waiting" && (
        <>
          <p>
            Ask {count(needed)} of these people to help: {custodianNames(view)}.
            Speak to each of them. Read them this code, so they know they are
            answering this request and not another:{" "}
            <code>{step.fingerprint}</code>. The request lasts 7 days.{" "}
            {keepAdvice({
              code: step.code !== undefined,
              typed: step.typed,
              desktop,
            })}
          </p>
          {step.code !== undefined && (
            // Focused when it appears: the button that had focus is gone, and the code is shown once.
            // biome-ignore lint/a11y/useSemanticElements: no form here; the group only names the code for the focus move.
            <div
              role="group"
              aria-label="Request code"
              tabIndex={-1}
              ref={focusOnMount}
            >
              <p className="secret">
                Your request code: <code>{grouped(step.code)}</code>
              </p>
              <p>
                Write it down or save it somewhere only you can reach. It is not
                sent to the server and cannot be shown again.
              </p>
            </div>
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
      {step.kind === "loading" && error !== null && (
        <p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              void check();
            }}
          >
            Try again
          </button>
        </p>
      )}
    </>
  );
}

/** Replacing the key: who the new shares go to, the rotation, the new codes, or why it failed. */
export type Replacing =
  /** `changed`: shown again because the custodians changed. */
  | { kind: "confirm"; view: EscrowView; changed?: true }
  | { kind: "rotating" }
  | { kind: "codes"; codes: string[] }
  /** `open`: what the status said after the failure, null when it could not be read. */
  | { kind: "unrotated"; error: string; open: boolean | null };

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
      if (next !== null) {
        return show({
          kind: "confirm",
          view: next,
          ...(carriesShares(next) && { changed: true as const }),
        });
      }
    }
    let error = personalError(e);
    await unrotated().catch((u: unknown) => {
      error = personalError(u);
    });
    // A rotation whose answer was lost may have committed, which locks every session.
    const open = await api<Status>("/api/personal/status").then(
      (s) => s.unlocked,
      () => null,
    );
    show({ kind: "unrotated", error, open });
  }
}

const CONFIRM_CHANGED =
  "The custodians changed, so your key has not been replaced yet. Read who they are now, then continue.";
const CONFIRM_INACTIVE =
  "Recovery through custodians is not active for you right now. Continue replaces your key and deletes the shares the custodians hold. Your old recovery codes stop working.";

/** Why the key may still be the old one, by whether this was a due rotation and what the status said. */
function unrotatedSentence(due: boolean, open: boolean | null): string {
  if (open === null) {
    return "Your key may not have been replaced, and this page could not check whether your personal space is open. Continue, and unlock again if you are asked.";
  }
  if (!open) {
    return due
      ? "Your personal space is locked, and your key may not have been replaced. Unlock again. If your key was not replaced, you will be asked then."
      : "Your new passphrase is saved, but your personal space is locked and your key may not have been replaced. Unlock again. If your key was not replaced, you will be asked then.";
  }
  return due
    ? "Your personal space is open, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock with your passphrase. You can also replace it in your personal settings, so the shares the custodians used stop working."
    : "Your personal space is open with your new passphrase, but your key may not have been replaced. If it was not, you will be asked again the next time you unlock with your passphrase. You can also replace it in your personal settings, so the shares the custodians used stop working.";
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
      {/* Keyed apart on the confirm step, so focus returns each time it shows. */}
      <h1
        key={
          step.kind === "confirm" ? `confirm-${step.view.listHash}` : "replace"
        }
        tabIndex={-1}
        ref={focusOnMount}
      >
        Replace your key
      </h1>
      {props.due && step.kind !== "unrotated" && (
        <p>
          Enough custodians answered a recovery request for your personal space,
          and your key has not been replaced since. It has to be replaced now,
          so the shares the custodians used stop working.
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
          {carriesShares(step.view) ? (
            <>
              {step.changed && <p>{CONFIRM_CHANGED}</p>}
              <ul className="people" aria-label="Custodians">
                {shareHolders(step.view).map((c) => (
                  <li key={c.userId}>
                    <span className="name">{c.name}</span>
                    <span className="meta">{c.email}</span>
                  </li>
                ))}
              </ul>
              <p>
                Continue replaces your key and makes new shares for these
                custodians. The old shares and your old recovery codes stop
                working.
              </p>
            </>
          ) : (
            <p>{CONFIRM_INACTIVE}</p>
          )}
          <p>
            <button type="button" onClick={() => props.again(step.view)}>
              Continue
            </button>
          </p>
        </>
      )}
      {step.kind === "unrotated" && (
        <>
          <div role="alert">
            <p>{unrotatedSentence(props.due === true, step.open)}</p>
            <p className="error">{step.error}</p>
          </div>
          <p>
            <button type="button" onClick={props.done}>
              {step.open === false ? "Unlock" : "Continue"}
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

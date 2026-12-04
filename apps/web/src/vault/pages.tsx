import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Markdown } from "../markdown/Markdown";
import { renderSnippet } from "../markdown/render";
import {
  codeOf,
  type Deleted,
  type Hit,
  type ListItem,
  onSystemLock,
  type Payload,
  type VaultError,
  type VaultNote,
  type VaultState,
  vault,
} from "./bridge";

const ONLY_HERE =
  "Type these only in this window, opened from the menu. No other page will ask for them.";
const WAIT = "This takes a few seconds.";
const MISMATCH = "The two vault passphrases do not match. Type them again.";
const SYSTEM_LOCKED =
  "The vault locked because this computer was locked, went to sleep or switched to another user.";
const BEGIN_LOST =
  "The vault was not made, because this computer was locked first. The vault recovery key you were shown is no longer good. Throw away what you wrote down, and start again.";
const MADE_ELSEWHERE =
  "A vault was made for your account while you were setting this one up. The key you wrote down is not used. Type the vault recovery key of that vault.";
const SAVE_KEY_TEXT =
  "This is the only way back if you forget the vault passphrase or lose this computer. Write it down or save it somewhere only you can reach. Anyone who has it can read your vault notes. Copying it puts it on the clipboard, where other programs can read it. Clipboard history and clipboard sync can keep it or send it to your other devices.";
const STALE_TEXT =
  "This note was changed on another computer. Your text is below. The newer version is under it.";
const BEHIND_TEXT =
  "A newer version of this note cannot be opened with your key. Something that did not hold your key changed it. This is the last version that opens. Saving it replaces the newer one.";
const NOT_WRITABLE =
  "The vault is turned off on this server. You can still read, export and delete the vault notes you have. You cannot add or change one.";
const CONFIRM_WORDS = "delete my vault";

/** Where an error came from: some codes say it differently there. */
export type Where =
  | "confirm"
  | "unlock"
  | "save"
  | "delete"
  | "restore"
  | "other"
  | "page";

/** A failure the page finds itself, before anything is sent. */
const local = (message: string): VaultError => ({ code: "LOCAL", message });

export function errorText(
  e: unknown,
  where: Where,
  standalone: boolean,
): string {
  const code = codeOf(e);
  const add = (s: string, extra: string) => (standalone ? `${s} ${extra}` : s);
  const either = (connect: string, alone: string) =>
    standalone ? alone : connect;
  switch (code) {
    case "LOCAL":
    case "PASSPHRASE_RULE":
      return (e as VaultError).message;
    case "WRONG_PASSPHRASE":
      return "That vault passphrase does not open your vault.";
    case "RECOVERY_KEY_MALFORMED":
    case "RECOVERY_KEY_MISTYPED":
      if (where === "confirm")
        return "That vault recovery key has a typing mistake in it. Check each group against the key above and type it again.";
      return add(
        code === "RECOVERY_KEY_MALFORMED"
          ? "That is not a vault recovery key. It has 52 letters and digits and no U. Check it and type it again."
          : "That vault recovery key has a typing mistake in it. Check each group against the key you saved and type it again.",
        "Your backup key is a different key.",
      );
    case "WRONG_RECOVERY_KEY":
      return `That vault recovery key is well formed, but it is not this vault's. If you made a vault more than once, use the newest key you saved.${standalone ? " Check it is not your backup key." : ""} Do not delete the vault until you have tried every key you kept.`;
    case "NOT_FOUND":
      if (where === "restore")
        return "This note is no longer in Recently deleted, so it was not restored.";
      if (where !== "save")
        return either(
          "This note is already gone. It was deleted on another computer.",
          "This note is already gone.",
        );
      return either(
        "This note was deleted on another computer, so this was not saved. Your text is still here. Copy it into a new note to keep it.",
        "This note was deleted, so this was not saved. Your text is still here. Copy it into a new note to keep it.",
      );
    case "NOTE_EXISTS":
      return "A note with this id already exists, so this was not saved. Save again.";
    case "VAULT_MISSING":
      if (where !== "save")
        return either(
          "Your vault was deleted, on another computer or by someone using your account, so this was not done. Close this window and open it again from the menu.",
          "Your vault is no longer in this app's notes, so this was not done. Close this window and open it again from the menu.",
        );
      return either(
        "Your vault was deleted, on another computer or by someone using your account, so this was not saved. Copy your text somewhere safe before you close this window.",
        "Your vault is no longer in this app's notes, so this was not saved. Copy your text somewhere safe before you close this window.",
      );
    case "INVALID_PATH":
      return "That path cannot be used. A path ends in .md, puts / between folders, has no empty or . part, no two dots in a row and no backslash, and is at most 1,024 bytes.";
    case "KEY_NOT_THIS_VAULT":
      return either(
        "The key on this computer does not match your vault. Your vault may have been deleted and made again on another computer. Type the vault recovery key to go on.",
        "The key on this computer does not match your vault. A backup from before this vault was restored. Type the vault recovery key to go on.",
      );
    case "BUSY":
      return where === "save"
        ? "Another change to your notes had not finished, so this was not done. Your text is still here. Try again in a moment."
        : "Another change to your notes had not finished, so this was not done. Try again in a moment.";
    case "PATH_TAKEN":
      return "Another vault note already has this path. Choose another path.";
    case "TOO_LARGE":
      return "This note is too large to save, or your vault has reached 50 MiB of text. Shorten it, or delete notes you no longer need.";
    case "VAULT_FULL":
      return "Your vault is full: 5,000 notes or 64 MiB. Delete notes you no longer need.";
    case "VAULT_OFF":
      if (where === "restore")
        return "The vault is turned off on this server, so this note was not restored.";
      return where === "save"
        ? "The vault is turned off on this server, so this was not saved."
        : "The vault is turned off on this server, so this was not done.";
    case "UNREACHABLE":
      if (where === "unlock" || where === "page")
        return "The server could not be reached. The vault needs it to open. Try again when you are connected.";
      return where === "save"
        ? "The server could not be reached, so this was not saved. Your text is still here. Try again when you are connected."
        : "The server could not be reached, so this was not done. Try again when you are connected.";
    case "BAD_ANSWER":
      if (where === "unlock" || where === "page")
        return either(
          "The server sent an answer this app does not accept, so the vault did not open. Tell an owner.",
          "This app could not read its own vault notes, so the vault did not open. Quit the app and open it again. If it happens again, restore from a backup.",
        );
      return where === "save"
        ? either(
            "The server sent an answer this app does not accept, so this was not saved. Your text is still here. Tell an owner.",
            "This app could not read its own vault notes, so this was not saved. Your text is still here. Quit the app and open it again. If it happens again, restore from a backup.",
          )
        : either(
            "The server sent an answer this app does not accept, so this was not done. Tell an owner.",
            "This app could not read its own vault notes, so this was not done. Quit the app and open it again. If it happens again, restore from a backup.",
          );
    default:
      return where === "save"
        ? "Something went wrong, so this was not done. Your text is still here. Try again."
        : "Something went wrong, so this was not done. Try again.";
  }
}

/** The page's one h1. It takes focus when it appears; key it apart from the page it replaces. */
function Heading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h1 tabIndex={-1} ref={ref}>
      {children}
    </h1>
  );
}

/** An error shown where it came from. Focus moves to it each time it is set. */
type Shown = { text: string } | null;

function Alert({ id, shown }: { id: string; shown: Shown }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (shown !== null) ref.current?.focus();
  }, [shown]);
  if (shown === null) return null;
  return (
    <p id={id} role="alert" tabIndex={-1} ref={ref} className="error">
      {shown.text}
    </p>
  );
}

const describedBy = (...ids: (string | false | undefined)[]) =>
  ids.filter((i): i is string => typeof i === "string").join(" ") || undefined;

function Secret(props: {
  label: string;
  name: string;
  describedBy?: string;
  fresh?: boolean;
}) {
  return (
    <label>
      {props.label}
      <input
        name={props.name}
        type="password"
        autoComplete={props.fresh ? "new-password" : "current-password"}
        aria-describedby={props.describedBy}
        required
      />
    </label>
  );
}

function RecoveryKeyField(props: { describedBy?: string }) {
  return (
    <label>
      Type your vault recovery key
      <input
        name="key"
        autoComplete="off"
        spellCheck={false}
        aria-describedby={props.describedBy}
        required
      />
    </label>
  );
}

/** A link within the page: `useFragment` turns its fragment into a page. */
function Go(props: { to: string; children: ReactNode }) {
  return (
    <p>
      <a href={`#${props.to}`}>{props.children}</a>
    </p>
  );
}

/** Runs `fn` with each fragment a link moves to, then clears it, so the same link works twice. */
function useFragment(fn: (fragment: string) => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    // From the event, since another listener may have cleared it already.
    const on = (e: HashChangeEvent) => {
      const fragment = new URL(e.newURL).hash.slice(1);
      history.replaceState(null, "", location.pathname);
      if (fragment !== "") latest.current(fragment);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
}

const text = (f: FormData, name: string) => String(f.get(name) ?? "");

// Forms whose call is still running. "Back" waits for them: leaving would hide the answer, and look like a cancel.
let running = 0;

/**
 * A form that takes the vault passphrase or the vault recovery key. It says
 * "This takes a few seconds." while its call runs, empties its passphrase
 * fields on submit, and shows an error under its button.
 */
function KeyForm(props: {
  submit: string;
  where: Where;
  standalone: boolean;
  fields(describedBy: string | undefined): ReactNode;
  onSubmit(form: FormData): Promise<void>;
  /** True when it handled the error itself. */
  onError?(e: unknown): boolean;
  relock(): void;
}) {
  const hint = useId();
  const alertId = useId();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    for (const input of e.currentTarget.querySelectorAll(
      "input[type=password]",
    ))
      (input as HTMLInputElement).value = "";
    setBusy(true);
    setShown(null);
    running++;
    try {
      await props.onSubmit(form);
    } catch (err) {
      if (codeOf(err) === "LOCKED") props.relock();
      else if (!props.onError?.(err))
        setShown({ text: errorText(err, props.where, props.standalone) });
    } finally {
      running--;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit}>
      {props.fields(describedBy(hint, shown !== null && alertId))}
      <p id={hint} className="hint">
        {ONLY_HERE}
      </p>
      <p>
        <button type="submit" disabled={busy}>
          {props.submit}
        </button>
      </p>
      {busy && <p role="status">{WAIT}</p>}
      <Alert id={alertId} shown={shown} />
    </form>
  );
}

/** The two fields of a new vault passphrase, compared before anything is sent. */
function newPassphrase(f: FormData, name = "passphrase"): string {
  const p = text(f, name);
  if (p !== text(f, "again")) throw local(MISMATCH);
  return p;
}

type Ctx = {
  standalone: boolean;
  /** Reads the state again and shows its page. */
  relock(after?: After): void;
  go(page: Page): void;
};

type After = { system?: boolean; begunLost?: boolean };

type Page =
  | { kind: "loading" }
  | { kind: "failed"; text: string; after: After }
  | { kind: "make"; notice?: string }
  | { kind: "off" }
  | { kind: "save-key"; key: string }
  | { kind: "needs-recovery"; notice?: string }
  | { kind: "recover"; notice?: string }
  | { kind: "delete" }
  | { kind: "orphan-key" }
  | { kind: "locked"; system: boolean }
  | { kind: "unlocked"; unopened: number; writable: boolean };

function Make({ ctx, notice }: { ctx: Ctx; notice?: string }) {
  return (
    <main className="narrow">
      {notice !== undefined && <p className="warning">{notice}</p>}
      <Heading>Make your vault</Heading>
      <p>
        {ctx.standalone
          ? "Vault notes are encrypted with a key kept only on this computer. The connector and anything else that reads your notes cannot open them. Nobody can recover them for you."
          : "Vault notes are encrypted on this computer. The server stores them and cannot read them. Nobody can recover them for you: not your organization, not its custodians."}
      </p>
      <KeyForm
        submit="Continue"
        where="other"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => (
          <>
            <Secret
              label="Vault passphrase"
              name="passphrase"
              fresh
              describedBy={d}
            />
            <Secret label="Type it again" name="again" fresh describedBy={d} />
          </>
        )}
        onSubmit={async (f) => {
          const { recoveryKey } = await vault.begin(newPassphrase(f));
          ctx.go({ kind: "save-key", key: recoveryKey });
        }}
      />
    </main>
  );
}

function SaveKey({ ctx, recoveryKey }: { ctx: Ctx; recoveryKey: string }) {
  return (
    <main className="narrow">
      <Heading>Save your vault recovery key</Heading>
      <p>
        <code>{recoveryKey}</code>
      </p>
      <p>{SAVE_KEY_TEXT}</p>
      <KeyForm
        submit="Make the vault"
        where="confirm"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => <RecoveryKeyField describedBy={d} />}
        onSubmit={async (f) => {
          await vault.confirm(text(f, "key"));
          ctx.relock();
        }}
        onError={(e) => {
          if (codeOf(e) !== "VAULT_EXISTS") return false;
          ctx.go({ kind: "needs-recovery", notice: MADE_ELSEWHERE });
          return true;
        }}
      />
    </main>
  );
}

/** The vault recovery key and a new vault passphrase for this computer. */
function RecoverForm({ ctx }: { ctx: Ctx }) {
  return (
    <>
      <KeyForm
        submit="Continue"
        where="unlock"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => (
          <>
            <RecoveryKeyField describedBy={d} />
            <Secret
              label="Vault passphrase"
              name="passphrase"
              fresh
              describedBy={d}
            />
            <Secret label="Type it again" name="again" fresh describedBy={d} />
          </>
        )}
        onSubmit={async (f) => {
          await vault.recover(text(f, "key"), newPassphrase(f));
          ctx.relock();
        }}
      />
      <Go to="no-key">I do not have the recovery key</Go>
    </>
  );
}

function NeedsRecovery({ ctx, notice }: { ctx: Ctx; notice?: string }) {
  return (
    <main className="narrow">
      <Heading>Your vault needs its recovery key</Heading>
      {notice !== undefined && <p className="warning">{notice}</p>}
      <p>
        A vault already exists for your account, and this computer does not hold
        its key. Type the vault recovery key you saved when you made it, then
        choose a vault passphrase for this computer.
      </p>
      <RecoverForm ctx={ctx} />
    </main>
  );
}

function Locked(props: {
  ctx: Ctx;
  system: boolean;
  held: string | undefined;
  recovering?: { notice?: string };
}) {
  const { ctx } = props;
  if (props.recovering !== undefined)
    return (
      <main className="narrow">
        <Heading>Open your vault with its recovery key</Heading>
        {props.recovering.notice !== undefined && (
          <p role="alert" className="error">
            {props.recovering.notice}
          </p>
        )}
        <p>
          Type the vault recovery key you saved when you made your vault, then
          choose a new vault passphrase for this computer.
        </p>
        <RecoverForm ctx={ctx} />
        <Go to="back">Back</Go>
      </main>
    );
  return (
    <main className="narrow">
      <Heading>Unlock your vault</Heading>
      {props.system && <p>{SYSTEM_LOCKED}</p>}
      {props.held !== undefined && (
        <p>Your unsaved changes to {props.held} are kept. Unlock to go on.</p>
      )}
      <KeyForm
        submit="Unlock"
        where="unlock"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => (
          <Secret label="Vault passphrase" name="passphrase" describedBy={d} />
        )}
        onSubmit={async (f) => {
          await vault.unlock(text(f, "passphrase"));
          ctx.relock();
        }}
        onError={(e) => {
          if (codeOf(e) !== "KEY_NOT_THIS_VAULT") return false;
          ctx.go({
            kind: "recover",
            notice: errorText(e, "unlock", ctx.standalone),
          });
          return true;
        }}
      />
      <Go to="forgot">I forgot the vault passphrase</Go>
    </main>
  );
}

function DeleteVault({ ctx }: { ctx: Ctx }) {
  const alertId = useId();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown>(null);
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (typed !== CONFIRM_WORDS) return;
    setBusy(true);
    setShown(null);
    running++;
    try {
      await vault.deleteVault();
      ctx.relock();
    } catch (err) {
      if (codeOf(err) === "LOCKED") ctx.relock();
      else setShown({ text: errorText(err, "other", ctx.standalone) });
    } finally {
      running--;
      setBusy(false);
    }
  }
  return (
    <main className="narrow">
      <Heading>Delete this vault</Heading>
      <p>
        Without the vault recovery key, or a computer where your vault is open,
        the notes in this vault cannot be read by anyone.{" "}
        {ctx.standalone
          ? "Deleting it removes them from this app and lets you make a new vault."
          : "Deleting it removes them from the server and lets you make a new vault."}{" "}
        This cannot be undone.
      </p>
      <form onSubmit={onSubmit}>
        <label>
          Type delete my vault
          <input
            name="confirm"
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-describedby={shown === null ? undefined : alertId}
          />
        </label>
        <p>
          <button type="submit" disabled={busy || typed !== CONFIRM_WORDS}>
            Delete the vault
          </button>
        </p>
        <Alert id={alertId} shown={shown} />
      </form>
      {!busy && <Go to="back">Back</Go>}
    </main>
  );
}

function OrphanKey({ ctx }: { ctx: Ctx }) {
  const alertId = useId();
  const [shown, setShown] = useState<Shown>(null);
  return (
    <main className="narrow">
      <Heading>
        {ctx.standalone
          ? "This app holds a vault key its notes do not know"
          : "This computer holds a vault key the server does not know"}
      </Heading>
      <p>
        {ctx.standalone
          ? "This app's notes were restored from a backup made before your vault. Set the old key aside here to make a new vault."
          : "The server says your account has no vault. If you deleted your vault on another computer, set the old key aside here and you can make a new one. If you did not, stop and tell an owner."}
      </p>
      <p>
        <button
          type="button"
          aria-describedby={shown === null ? undefined : alertId}
          onClick={async () => {
            setShown(null);
            try {
              await vault.retireKey();
              ctx.relock();
            } catch (e) {
              if (codeOf(e) === "LOCKED") ctx.relock();
              else setShown({ text: errorText(e, "other", ctx.standalone) });
            }
          }}
        >
          Set the old key aside
        </button>
      </p>
      <Alert id={alertId} shown={shown} />
    </main>
  );
}

/** The note form's fields as typed. `original` is what was last saved. */
export type Form = {
  key: number;
  id?: string;
  baseRevision?: number;
  fields: Fields;
  original: Fields;
  stale?: VaultNote;
};
type Fields = { path: string; title: string; tags: string; body: string };

const fieldsOf = (p: Payload): Fields => ({
  path: p.path,
  title: p.title,
  tags: p.tags.join(", "),
  body: p.body,
});
const same = (a: Fields, b: Fields) =>
  a.path === b.path &&
  a.title === b.title &&
  a.tags === b.tags &&
  a.body === b.body;
export const isDirty = (f: Form) => !same(f.fields, f.original);
const tagsOf = (s: string) =>
  s
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
let forms = 0;
const newForm = (note?: VaultNote): Form => {
  const fields = note
    ? fieldsOf(note)
    : { path: "", title: "", tags: "", body: "" };
  return {
    key: ++forms,
    ...(note && { id: note.id, baseRevision: note.head }),
    fields,
    original: fields,
  };
};

type View =
  | { kind: "home" }
  | { kind: "note"; note: VaultNote }
  | { kind: "edit" }
  | { kind: "deleted" }
  | { kind: "show-key" }
  | { kind: "export" }
  | { kind: "change" };

function Unlocked(props: {
  ctx: Ctx;
  unopened: number;
  writable: boolean;
  form: Form | undefined;
  setForm(update: (f: Form | undefined) => Form | undefined): void;
}) {
  const { ctx, writable, form, setForm } = props;
  const [items, setItems] = useState<ListItem[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [view, setView] = useState<View>(
    form === undefined ? { kind: "home" } : { kind: "edit" },
  );
  const [views, setViews] = useState(0);
  const show = (v: View) => {
    setView(v);
    setViews((n) => n + 1);
  };
  const fail = useCallback(
    (e: unknown, where: Where, set: (s: Shown) => void) => {
      if (codeOf(e) === "LOCKED") ctx.relock();
      else set({ text: errorText(e, where, ctx.standalone) });
    },
    [ctx],
  );
  const [listShown, setListShown] = useState<Shown>(null);
  const listAlert = useId();

  const reread = useCallback(async () => {
    try {
      setItems(await vault.list());
    } catch (e) {
      fail(e, "other", setListShown);
    }
  }, [fail]);
  useEffect(() => {
    void reread();
  }, [reread]);

  useEffect(() => {
    if (query.trim() === "") {
      setHits(null);
      return;
    }
    let current = true;
    vault.search(query).then(
      (h) => current && setHits(h),
      (e) => current && fail(e, "other", setListShown),
    );
    return () => {
      current = false;
    };
  }, [query, fail]);

  async function open(id: string) {
    try {
      const note = await vault.read(id);
      if (note === null) {
        await reread();
        show({ kind: "home" });
      } else show({ kind: "note", note });
    } catch (e) {
      fail(e, "other", setListShown);
    }
  }

  // While the form holds unsaved text, only its Save and Cancel leave it.
  const dirty = form !== undefined && isDirty(form);
  useFragment((f) => {
    if (f.startsWith("note-") && !dirty) void open(f.slice(5));
  });

  const paths = new Map<string, number>();
  for (const i of items) paths.set(i.path, (paths.get(i.path) ?? 0) + 1);

  const editing = form !== undefined && view.kind === "edit";

  return (
    <main className="wide">
      <nav>
        <ul>
          {(
            [
              ["Recently deleted", { kind: "deleted" }],
              ["Show the vault recovery key", { kind: "show-key" }],
              ["Export", { kind: "export" }],
              ["Change vault passphrase", { kind: "change" }],
            ] as const
          ).map(([label, v]) => (
            <li key={label}>
              <button
                type="button"
                className="secondary"
                disabled={dirty}
                onClick={() => show(v)}
              >
                {label}
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              className="secondary"
              onClick={() => void vault.lock()}
            >
              Lock
            </button>
          </li>
        </ul>
      </nav>
      <div key={views}>
        {view.kind === "home" && <Heading>Vault</Heading>}
        {view.kind === "note" && (
          <NoteView
            ctx={ctx}
            note={view.note}
            writable={writable && !dirty}
            onEdit={() => {
              setForm(() => newForm(view.note));
              show({ kind: "edit" });
            }}
            onRemoved={async () => {
              await reread();
              show({ kind: "home" });
            }}
            reread={reread}
          />
        )}
        {editing && (
          <NoteForm
            ctx={ctx}
            form={form}
            setForm={setForm}
            onSaved={async (note) => {
              await reread();
              show({ kind: "note", note });
            }}
            onCancel={() => {
              setForm(() => undefined);
              show({ kind: "home" });
            }}
            onTakeNewer={(note) => {
              setForm(() => undefined);
              show({ kind: "note", note });
            }}
          />
        )}
        {view.kind === "edit" && form === undefined && <Heading>Vault</Heading>}
        {view.kind === "deleted" && (
          <RecentlyDeleted
            ctx={ctx}
            writable={writable}
            onRestored={async (note) => {
              await reread();
              show({ kind: "note", note });
            }}
          />
        )}
        {view.kind === "show-key" && <ShowKey ctx={ctx} />}
        {view.kind === "export" && (
          <Export ctx={ctx} onDone={() => show({ kind: "home" })} />
        )}
        {view.kind === "change" && (
          <ChangePassphrase ctx={ctx} onDone={() => show({ kind: "home" })} />
        )}
      </div>
      <section>
        {!writable && <p className="warning">{NOT_WRITABLE}</p>}
        {props.unopened > 0 && (
          <p className="warning">
            {props.unopened === 1
              ? "1 note could not be opened with this key."
              : `${props.unopened} notes could not be opened with this key.`}
          </p>
        )}
        {writable && (
          <p>
            <button
              type="button"
              disabled={dirty}
              onClick={() => {
                setForm(() => newForm());
                show({ kind: "edit" });
              }}
            >
              New note
            </button>
          </p>
        )}
        <label>
          Search
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-describedby={listShown === null ? undefined : listAlert}
          />
        </label>
        <Alert id={listAlert} shown={listShown} />
        {hits === null ? (
          <ul aria-label="Vault notes">
            {items.map((i) => (
              <li key={i.id}>
                {dirty ? i.path : <a href={`#note-${i.id}`}>{i.path}</a>}{" "}
                {i.title}
                {(paths.get(i.path) ?? 0) > 1 && (
                  <> Another note has this path.</>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <ul aria-label="Search results">
            {hits.map((h) => (
              <li key={h.id}>
                {dirty ? h.path : <a href={`#note-${h.id}`}>{h.path}</a>}{" "}
                {h.title}
                <span className="snippet"> {renderSnippet(h.snippet)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function NoteView(props: {
  ctx: Ctx;
  note: VaultNote;
  writable: boolean;
  onEdit(): void;
  onRemoved(): Promise<void>;
  reread(): Promise<void>;
}) {
  const { note, ctx } = props;
  const alertId = useId();
  const [shown, setShown] = useState<Shown>(null);
  return (
    <article>
      <Heading>{note.title === "" ? note.path : note.title}</Heading>
      {note.behind && <p className="warning">{BEHIND_TEXT}</p>}
      <p className="hint">{note.path}</p>
      <Markdown source={note.body} />
      <p>
        {props.writable && (
          <button type="button" onClick={props.onEdit}>
            Edit
          </button>
        )}{" "}
        <button
          type="button"
          className="secondary"
          aria-describedby={shown === null ? undefined : alertId}
          onClick={async () => {
            setShown(null);
            try {
              await vault.remove(note.id);
              await props.onRemoved();
            } catch (e) {
              if (codeOf(e) === "LOCKED") ctx.relock();
              else {
                setShown({ text: errorText(e, "delete", ctx.standalone) });
                if (codeOf(e) === "NOT_FOUND") {
                  await vault.refresh().catch(() => {});
                  await props.reread();
                }
              }
            }
          }}
        >
          Delete
        </button>
      </p>
      <Alert id={alertId} shown={shown} />
    </article>
  );
}

function NoteForm(props: {
  ctx: Ctx;
  form: Form;
  setForm(update: (f: Form | undefined) => Form | undefined): void;
  onSaved(note: VaultNote): Promise<void>;
  onCancel(): void;
  onTakeNewer(note: VaultNote): void;
}) {
  const { ctx, form, setForm } = props;
  const alertId = useId();
  // A save can answer after a system lock took this form off the page.
  const mounted = useRef(true);
  const latest = useRef(form);
  latest.current = form;
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<Shown>(null);
  const d = shown === null ? undefined : alertId;
  const set = (name: keyof Fields, value: string) =>
    setForm((f) =>
      f?.key === form.key
        ? { ...f, fields: { ...f.fields, [name]: value } }
        : f,
    );

  async function save(over?: VaultNote) {
    const sent = form.fields;
    setBusy(true);
    setShown(null);
    try {
      const saved = await vault.save({
        ...(form.id !== undefined && { id: form.id }),
        ...(form.id !== undefined && {
          baseRevision: over?.head ?? form.baseRevision,
        }),
        path: sent.path,
        title: sent.title,
        tags: tagsOf(sent.tags),
        body: sent.body,
      });
      const kept = fieldsOf(saved);
      // A save that finishes after a lock still marks the form saved.
      const done =
        latest.current.key === form.key && same(latest.current.fields, sent);
      setForm((f) => {
        if (f?.key !== form.key) return f;
        if (same(f.fields, sent)) return undefined;
        const { stale: _, ...rest } = f;
        return {
          ...rest,
          id: saved.id,
          baseRevision: saved.head,
          original: kept,
        };
      });
      if (done && mounted.current) await props.onSaved(saved);
    } catch (e) {
      const code = codeOf(e);
      const current = (e as VaultError).current;
      if (code === "STALE" && current !== undefined)
        setForm((f) => (f?.key === form.key ? { ...f, stale: current } : f));
      else if (code === "LOCKED") {
        if (mounted.current) ctx.relock();
      } else setShown({ text: errorText(e, "save", ctx.standalone) });
    } finally {
      setBusy(false);
    }
  }

  const { fields, stale } = form;
  return (
    <>
      <Heading>
        {form.id === undefined
          ? "New note"
          : form.original.title === ""
            ? form.original.path
            : form.original.title}
      </Heading>
      {stale !== undefined && (
        <div role="alert" className="warning">
          <p>{STALE_TEXT}</p>
          <p>
            <button type="button" disabled={busy} onClick={() => save(stale)}>
              Keep mine
            </button>{" "}
            <button
              type="button"
              className="secondary"
              onClick={() => props.onTakeNewer(stale)}
            >
              Take the newer one
            </button>
          </p>
        </div>
      )}
      <div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label>
            Path
            <input
              value={fields.path}
              onChange={(e) => set("path", e.target.value)}
              aria-describedby={d}
              required
            />
          </label>
          <label>
            Title
            <input
              value={fields.title}
              onChange={(e) => set("title", e.target.value)}
              aria-describedby={d}
            />
          </label>
          <label>
            Tags, separated by commas
            <input
              value={fields.tags}
              onChange={(e) => set("tags", e.target.value)}
              aria-describedby={d}
            />
          </label>
          <label>
            Body
            <textarea
              value={fields.body}
              onChange={(e) => set("body", e.target.value)}
              aria-describedby={d}
              rows={14}
            />
          </label>
          <p>
            <button type="submit" disabled={busy}>
              Save
            </button>{" "}
            <button
              type="button"
              className="secondary"
              onClick={props.onCancel}
            >
              Cancel
            </button>
          </p>
          <Alert id={alertId} shown={shown} />
        </form>
        <section aria-label="Preview">
          <Markdown source={fields.body} />
        </section>
        {stale !== undefined && (
          <section aria-label="Newer version">
            <p className="hint">{stale.path}</p>
            <p>{stale.title}</p>
            <Markdown source={stale.body} />
          </section>
        )}
      </div>
    </>
  );
}

function RecentlyDeleted(props: {
  ctx: Ctx;
  writable: boolean;
  onRestored(note: VaultNote): Promise<void>;
}) {
  const { ctx } = props;
  const alertId = useId();
  const [rows, setRows] = useState<Deleted[] | null>(null);
  const [shown, setShown] = useState<Shown>(null);
  const read = useCallback(async () => {
    try {
      setRows(await vault.deleted());
    } catch (e) {
      if (codeOf(e) === "LOCKED") ctx.relock();
      else setShown({ text: errorText(e, "other", ctx.standalone) });
    }
  }, [ctx]);
  useEffect(() => {
    void read();
  }, [read]);
  return (
    <section>
      <Heading>Recently deleted</Heading>
      <p>
        {ctx.standalone
          ? "The newest 100 notes deleted in the last 30 days. Restoring one makes a new note with the same text."
          : "The newest 100 notes deleted in the last 30 days, on any of your computers. Restoring one makes a new note with the same text."}
      </p>
      <Alert id={alertId} shown={shown} />
      {rows !== null && rows.length === 0 && <p>No deleted notes to show.</p>}
      {rows !== null && rows.length > 0 && (
        <ul aria-label="Recently deleted">
          {rows.map((r) => (
            <li key={r.id}>
              {r.path} {r.title}{" "}
              <time dateTime={r.deletedAt}>
                {new Date(r.deletedAt).toLocaleString()}
              </time>
              {props.writable && (
                <>
                  {" "}
                  <button
                    type="button"
                    aria-describedby={shown === null ? undefined : alertId}
                    onClick={async () => {
                      setShown(null);
                      try {
                        await props.onRestored(await vault.restore(r.id));
                      } catch (e) {
                        if (codeOf(e) === "LOCKED") ctx.relock();
                        else {
                          setShown({
                            text: errorText(e, "restore", ctx.standalone),
                          });
                          if (codeOf(e) === "NOT_FOUND") await read();
                        }
                      }
                    }}
                  >
                    Restore
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ShowKey({ ctx }: { ctx: Ctx }) {
  const [key, setKey] = useState<string | null>(null);
  if (key !== null)
    return (
      <section key="key">
        <Heading>Save your vault recovery key</Heading>
        <p>
          <code>{key}</code>
        </p>
        <p>{SAVE_KEY_TEXT}</p>
      </section>
    );
  return (
    <section key="ask">
      <Heading>Show the vault recovery key</Heading>
      <KeyForm
        submit="Show the vault recovery key"
        where="other"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => (
          <Secret label="Vault passphrase" name="passphrase" describedBy={d} />
        )}
        onSubmit={async (f) =>
          setKey(await vault.recoveryKey(text(f, "passphrase")))
        }
      />
    </section>
  );
}

function Export({ ctx, onDone }: { ctx: Ctx; onDone(): void }) {
  return (
    <section>
      <Heading>Export</Heading>
      <KeyForm
        submit="Export"
        where="other"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => (
          <Secret label="Vault passphrase" name="passphrase" describedBy={d} />
        )}
        onSubmit={async (f) => {
          if ((await vault.export(text(f, "passphrase"))).saved) onDone();
        }}
      />
    </section>
  );
}

function ChangePassphrase({ ctx, onDone }: { ctx: Ctx; onDone(): void }) {
  return (
    <section>
      <Heading>Change vault passphrase</Heading>
      <KeyForm
        submit="Change vault passphrase"
        where="other"
        standalone={ctx.standalone}
        relock={ctx.relock}
        fields={(d) => (
          <>
            <Secret label="Vault passphrase" name="current" describedBy={d} />
            <Secret
              label="New vault passphrase"
              name="passphrase"
              fresh
              describedBy={d}
            />
            <Secret label="Type it again" name="again" fresh describedBy={d} />
          </>
        )}
        onSubmit={async (f) => {
          await vault.changePassphrase(text(f, "current"), newPassphrase(f));
          onDone();
        }}
      />
    </section>
  );
}

const pageOf = (s: VaultState, after: After): Page => {
  switch (s.kind) {
    case "signed-out":
      // The main process closes the window.
      return { kind: "loading" };
    case "none":
      return s.enabled
        ? {
            kind: "make",
            ...(after.begunLost && { notice: BEGIN_LOST }),
          }
        : { kind: "off" };
    case "needs-recovery":
      return { kind: "needs-recovery" };
    case "orphan-key":
      return { kind: "orphan-key" };
    case "locked":
      return { kind: "locked", system: after.system === true };
    case "unlocked":
      return {
        kind: "unlocked",
        unopened: s.unopened,
        writable: s.writable,
      };
  }
};

export function App() {
  const [standalone, setStandalone] = useState(false);
  const [page, setPage] = useState<Page>({ kind: "loading" });
  // The form outlives a system lock while it holds unsaved text.
  const [form, setFormState] = useState<Form>();
  const pageRef = useRef(page);
  pageRef.current = page;
  const formRef = useRef(form);
  formRef.current = form;
  const setForm = useCallback(
    (update: (f: Form | undefined) => Form | undefined) =>
      setFormState((f) => update(f)),
    [],
  );

  const load = useCallback(async (after: After = {}) => {
    try {
      const s = await vault.state();
      setStandalone(s.standalone);
      setPage(pageOf(s, after));
    } catch (e) {
      setPage({ kind: "failed", text: errorText(e, "page", false), after });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  useFragment((f) => {
    if (f === "forgot") setPage({ kind: "recover" });
    else if (f === "no-key") setPage({ kind: "delete" });
    else if (f === "back" && running === 0) void load();
  });

  useEffect(
    () =>
      onSystemLock(() => {
        // A shown key and every typed passphrase go first.
        for (const input of document.querySelectorAll("input"))
          if (input.type === "password" || input.name === "key")
            input.value = "";
        const begunLost = pageRef.current.kind === "save-key";
        setPage({ kind: "loading" });
        setFormState((f) => (f !== undefined && isDirty(f) ? f : undefined));
        void load({ system: true, begunLost });
      }),
    [load],
  );

  const dirtyPath =
    form !== undefined && isDirty(form)
      ? form.fields.path || form.original.path
      : null;
  useEffect(() => {
    vault.dirty(dirtyPath).catch(() => {});
  }, [dirtyPath]);

  const ctx = useMemo<Ctx>(
    () => ({
      standalone,
      relock: (after) => {
        void load(after);
      },
      go: setPage,
    }),
    [standalone, load],
  );

  switch (page.kind) {
    case "loading":
      return <main className="narrow" />;
    case "failed":
      return (
        <main className="narrow">
          <Heading>Vault</Heading>
          <p role="alert" className="error">
            {page.text}
          </p>
          <p>
            <button
              type="button"
              onClick={() => {
                setPage({ kind: "loading" });
                void load(page.after);
              }}
            >
              Try again
            </button>
          </p>
        </main>
      );
    case "make":
      return <Make key="make" ctx={ctx} notice={page.notice} />;
    case "off":
      return (
        <main className="narrow">
          <Heading>The vault is turned off</Heading>
          <p>
            Your organization turned the vault off on this server. You cannot
            make a vault here.
          </p>
        </main>
      );
    case "save-key":
      return <SaveKey key="save-key" ctx={ctx} recoveryKey={page.key} />;
    case "needs-recovery":
      return <NeedsRecovery key="needs" ctx={ctx} notice={page.notice} />;
    case "recover":
      return (
        <Locked
          key="recover"
          ctx={ctx}
          system={false}
          held={undefined}
          recovering={{ notice: page.notice }}
        />
      );
    case "delete":
      return <DeleteVault key="delete" ctx={ctx} />;
    case "orphan-key":
      return <OrphanKey key="orphan" ctx={ctx} />;
    case "locked":
      return (
        <Locked
          key="locked"
          ctx={ctx}
          system={page.system}
          held={
            form !== undefined && isDirty(form)
              ? form.fields.path || form.original.path
              : undefined
          }
        />
      );
    case "unlocked":
      return (
        <Unlocked
          key="unlocked"
          ctx={ctx}
          unopened={page.unopened}
          writable={page.writable}
          form={form}
          setForm={setForm}
        />
      );
  }
}

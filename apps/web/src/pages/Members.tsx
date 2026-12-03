import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { ApiError, api, errorMessage, post, send } from "../api/client";
import { getEscrow } from "../escrow";
import { usePasskeysOn } from "../passkey";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";
import { isAdmin, type Me, useMe } from "./Shell";

/** `directory`: the directory has sent this person and can end their access. */
export type Person = {
  id: string;
  name: string;
  email: string;
  directory: boolean;
};
type Member = Person & { role: string; teamIds: string[] };
export type Team = { id: string; name: string };
/** `byDirectory`: the directory deactivated them, so their address can be released. */
type Removed = Person & { byDirectory: boolean };
/** `/api/admin/members` and Better Auth's team list. */
export type Directory = {
  members: Member[];
  removed: Removed[];
  teams: Team[];
};

/**
 * What the administration pages read. `missing` is decided from `/api/me` and
 * the server's answers, never from the session.
 */
export function useDirectory() {
  const admin = isAdmin(useMe());
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const people = await api<Omit<Directory, "teams">>("/api/admin/members");
      const teams = await api<Team[]>("/api/auth/organization/list-teams");
      setDirectory({ ...people, teams });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setRefused(true);
      else setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    if (admin) void reload();
  }, [admin, reload]);
  return { directory, missing: !admin || refused, error, reload };
}

/**
 * One screen at a time. Every change remounts the page, so its heading takes
 * focus and its forms start empty. A secret lives in its screen and goes with it.
 */
export function useScreens<S>(first: S) {
  const [screen, setScreen] = useState(first);
  const [shown, setShown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = (next: S) => {
    setScreen(next);
    setShown((n) => n + 1);
    setError(null);
  };
  /** Runs `step` and goes where it says; a refusal stays on this screen, in words. */
  const act = async (step: () => Promise<S>, after?: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await step();
      // Before the screen changes, so it never shows the list as it was.
      await after?.();
      go(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { screen, shown, error, busy, go, act, refuse: setError };
}

/** Each new alert takes focus, which a busy, disabled button would drop to the body. */
export function Alerts({ errors }: { errors: (string | null)[] }) {
  return errors.map(
    (e) =>
      e !== null && (
        <p
          key={e}
          role="alert"
          className="error"
          tabIndex={-1}
          ref={focusOnMount}
        >
          {e}
        </p>
      ),
  );
}

const ROLE_NAMES: Record<string, string> = {
  owner: "Owner",
  admin: "Administrator",
  editor: "Editor",
  member: "Member",
};

const roleName = (role: string) =>
  role
    .split(",")
    .map((r) => ROLE_NAMES[r] ?? r)
    .join(", ");

/** Only an owner may act on an owner or an administrator, and nobody on themselves here. */
const canActOn = (me: Me, m: Member) =>
  m.id !== me.user.id &&
  (me.orgRole === "owner" ||
    !m.role.split(",").some((r) => r === "owner" || r === "admin"));

type Invited = { link: string; mailed: boolean; mailError?: string };

type Screen =
  | { kind: "list"; notice?: string }
  | { kind: "invited"; email: string; invited: Invited }
  | { kind: "remove" | "reset" | "purge" | "release" | "passkeys"; who: Person }
  | { kind: "password"; who: Person; password: string };

const userPath = (who: Person) => encodeURIComponent(who.id);

/** The one line of escrow counts, or null under codes. */
async function escrowLine(): Promise<string | null> {
  if ((await getEscrow()).mode !== "escrow") return null;
  const c = await api<{
    members: number;
    current: number;
    older: number;
    refused: number;
  }>("/api/admin/escrow");
  return `Recovery through custodians: ${c.current} of ${c.members} members have joined under the current custodians, ${c.older} under earlier ones, ${c.refused} refused.`;
}

export function Members() {
  const me = useMe();
  const passkeysOn = usePasskeysOn();
  const { directory, missing, error: loadError, reload } = useDirectory();
  const { screen, shown, error, busy, go, act } = useScreens<Screen>({
    kind: "list",
  });
  const admin = isAdmin(me);
  const [escrow, setEscrow] = useState<string | null>(null);
  const [escrowError, setEscrowError] = useState<string | null>(null);
  useEffect(() => {
    if (admin)
      escrowLine().then(setEscrow, (e: unknown) =>
        setEscrowError(errorMessage(e)),
      );
  }, [admin]);
  if (missing) return <NotFound />;
  const alerts = <Alerts errors={[loadError, error, escrowError]} />;
  const cancel = (
    <button
      type="button"
      className="secondary"
      onClick={() => go({ kind: "list" })}
    >
      Cancel
    </button>
  );
  const heading = (text: string) => (
    <h1 tabIndex={-1} ref={focusOnMount}>
      {text}
    </h1>
  );

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email"));
    await act(async () => ({
      kind: "invited",
      email,
      invited: await post<Invited>("/api/admin/invites", {
        email,
        role: form.get("role"),
        teamId: form.get("teamId") || undefined,
      }),
    }));
  }

  let page: ReactNode;
  switch (screen.kind) {
    case "invited": {
      const { invited, email } = screen;
      page = (
        <>
          {heading(`Invitation for ${email}`)}
          {invited.mailError !== undefined && (
            <p role="alert" className="error">
              {invited.mailError}. Give them the link below yourself.
            </p>
          )}
          <p>
            {invited.mailed
              ? `We emailed this link to ${email}. `
              : invited.mailError === undefined
                ? "Give them this link yourself. "
                : ""}
            It works once and expires in seven days. It is shown only here.
          </p>
          <Secret
            label="Invitation link"
            value={invited.link}
            copy="Copy link"
          />
          <Done go={go} />
        </>
      );
      break;
    }
    case "remove": {
      const { who } = screen;
      page = (
        <>
          {heading(`Remove ${who.name}?`)}
          <p>
            {who.name} ({who.email}) is signed out everywhere at once and can no
            longer sign in. Their personal notes are kept until you delete them.
          </p>
          {alerts}
          <p className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await send(`/api/admin/members/${userPath(who)}`, {
                    method: "DELETE",
                  });
                  return { kind: "list", notice: `Removed ${who.name}.` };
                }, reload)
              }
            >
              Remove {who.name}
            </button>
            {cancel}
          </p>
        </>
      );
      break;
    }
    case "reset": {
      const { who } = screen;
      page = (
        <>
          {heading(`Reset ${who.name}'s password?`)}
          <p>
            {who.name} is signed out everywhere. You get a temporary password to
            give them, and they must choose a new one when they next sign in.
          </p>
          {alerts}
          <p className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  const { temporaryPassword } = await post<{
                    temporaryPassword: string;
                  }>(`/api/admin/users/${userPath(who)}/reset-password`, {});
                  return { kind: "password", who, password: temporaryPassword };
                })
              }
            >
              Reset password
            </button>
            {cancel}
          </p>
        </>
      );
      break;
    }
    case "release": {
      const { who } = screen;
      page = (
        <>
          {heading(`Release ${who.email}?`)}
          <p>
            The directory can then send a new person with this address. This
            account keeps its notes until you delete them.
          </p>
          {alerts}
          <p className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await post(
                    `/api/admin/users/${userPath(who)}/release-address`,
                    {},
                  );
                  return { kind: "list", notice: `Released ${who.email}.` };
                }, reload)
              }
            >
              Release the address
            </button>
            {cancel}
          </p>
        </>
      );
      break;
    }
    case "passkeys": {
      const { who } = screen;
      page = (
        <>
          {heading(`Remove ${who.name}'s passkeys?`)}
          <p>
            They are told, and can add one again after signing in another way.
          </p>
          {alerts}
          <p className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  let passkeys: number;
                  try {
                    ({ passkeys } = await api<{ passkeys: number }>(
                      `/api/admin/users/${userPath(who)}/passkeys`,
                      { method: "DELETE" },
                    ));
                  } catch (e) {
                    if (!(e instanceof ApiError) || e.status !== 403) throw e;
                    throw new ApiError(
                      e.status,
                      e.code,
                      "Only an owner can do this for an owner or an administrator.",
                      e.body,
                    );
                  }
                  return {
                    kind: "list",
                    notice:
                      passkeys === 0
                        ? `${who.name} has no passkeys.`
                        : `Removed ${passkeys} passkeys.`,
                  };
                })
              }
            >
              Remove passkeys
            </button>
            {cancel}
          </p>
        </>
      );
      break;
    }
    case "password":
      page = (
        <>
          {heading(`Temporary password for ${screen.who.name}`)}
          <p>
            Give it to {screen.who.name} privately. It is shown only here, and
            they must change it when they sign in.
          </p>
          <Secret
            label="Temporary password"
            value={screen.password}
            copy="Copy password"
          />
          <Done go={go} />
        </>
      );
      break;
    case "purge":
      page = (
        <ConfirmPurge
          who={screen.who}
          heading={heading}
          alerts={alerts}
          cancel={cancel}
          busy={busy}
          purge={() =>
            act(async () => {
              await send(`/api/admin/users/${userPath(screen.who)}/personal`, {
                method: "DELETE",
              });
              return {
                kind: "list",
                notice: `Deleted ${screen.who.name}'s personal notes.`,
              };
            }, reload)
          }
        />
      );
      break;
    case "list":
      page = (
        <>
          {heading("Members")}
          {screen.notice !== undefined && <p role="status">{screen.notice}</p>}
          {alerts}
          {escrow !== null && <p>{escrow}</p>}
          <section aria-labelledby="invite">
            <h2 id="invite">Invite someone</h2>
            <form onSubmit={invite}>
              <label>
                Email
                <input name="email" type="email" autoComplete="off" required />
              </label>
              <label>
                Role
                <select name="role" defaultValue="member">
                  <option value="member">Member</option>
                  <option value="editor">Editor</option>
                  <option value="admin">Administrator</option>
                </select>
              </label>
              <label>
                Team
                <select name="teamId" defaultValue="">
                  <option value="">No team</option>
                  {directory?.teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={busy}>
                Create invitation
              </button>
            </form>
          </section>
          {directory !== null && (
            <>
              <section aria-labelledby="current">
                <h2 id="current">Current members</h2>
                <ul className="people" aria-label="Members">
                  {directory.members.map((m) => (
                    <li key={m.id}>
                      <span className="name">{m.name}</span>
                      <span className="meta">
                        {m.email}, {roleName(m.role)}
                        {m.directory && ", Managed by the directory"}
                      </span>
                      {(canActOn(me, m) ||
                        (passkeysOn && m.id !== me.user.id)) && (
                        <span className="actions">
                          {canActOn(me, m) && (
                            <>
                              <button
                                type="button"
                                className="secondary"
                                onClick={() => go({ kind: "remove", who: m })}
                              >
                                Remove
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                onClick={() => go({ kind: "reset", who: m })}
                              >
                                Reset password
                              </button>
                            </>
                          )}
                          {passkeysOn && m.id !== me.user.id && (
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => go({ kind: "passkeys", who: m })}
                            >
                              Remove passkeys
                            </button>
                          )}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
              <section aria-labelledby="removed">
                <h2 id="removed">Removed members</h2>
                <p>
                  A removed member's personal notes stay until you delete them.
                  Nobody can read them meanwhile.
                </p>
                {directory.removed.length === 0 ? (
                  <p>Nobody has been removed.</p>
                ) : (
                  <ul className="people" aria-label="Removed members">
                    {directory.removed.map((p) => (
                      <li key={p.id}>
                        <span className="name">{p.name}</span>
                        <span className="meta">
                          {p.email}
                          {p.directory && ", Managed by the directory"}
                        </span>
                        <span className="actions">
                          {p.byDirectory && (
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => go({ kind: "release", who: p })}
                            >
                              Release the address
                            </button>
                          )}
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => go({ kind: "purge", who: p })}
                          >
                            Delete personal notes
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </>
      );
  }
  return (
    <main className="wide" key={shown}>
      {page}
    </main>
  );
}

function Done({ go }: { go: (s: Screen) => void }) {
  return (
    <p className="actions">
      <button type="button" onClick={() => go({ kind: "list" })}>
        Done
      </button>
    </p>
  );
}

/** A value with a button that copies it. */
export function Secret({
  label,
  value,
  copy,
}: {
  label: string;
  value: string;
  copy: string;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("Copied.");
    } catch {
      setCopied("It could not be copied. Select it and copy it yourself.");
    }
  }
  return (
    <>
      <p className="secret">
        {label}
        <code>{value}</code>
      </p>
      <p className="actions">
        <button type="button" className="secondary" onClick={onCopy}>
          {copy}
        </button>
        {copied !== null && <span role="status">{copied}</span>}
      </p>
    </>
  );
}

function ConfirmPurge({
  who,
  heading,
  alerts,
  cancel,
  busy,
  purge,
}: {
  who: Person;
  heading: (text: string) => ReactNode;
  alerts: ReactNode;
  cancel: ReactNode;
  busy: boolean;
  purge: () => void;
}) {
  const [typed, setTyped] = useState("");
  return (
    <>
      {heading(`Delete ${who.name}'s personal notes?`)}
      <p>
        This deletes {who.name}'s personal notes for good. It cannot be undone.
      </p>
      {alerts}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          purge();
        }}
      >
        <label>
          Type {who.email} to confirm
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="actions">
          <button type="submit" disabled={busy || typed !== who.email}>
            Delete for good
          </button>
          {cancel}
        </p>
      </form>
    </>
  );
}

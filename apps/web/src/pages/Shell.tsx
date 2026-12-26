import { useEffect, useState } from "react";
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
} from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { useAssistant } from "../assistant/useAssistant";
import { ASSISTANT, SKILLS, scheduled, USAGE } from "../copy";
import { isStandalone } from "../desktop";
import { passkeysHere, usePasskeysOn } from "../passkey";
import {
  forgetUnsaved,
  forgetUnsavedOfOthers,
  type Unsaved,
  useUnsaved,
} from "../unsaved";

/** `/api/me`. Membership and teams are read from the database on every call, never from the session. */
export type Me = {
  user: { id: string; email: string; name: string };
  orgRole: "owner" | "admin" | "editor" | "member";
  teams: { id: string; name: string }[];
  mustChangePassword: boolean;
  /** An administrator removed this person's passkeys, and they have not added one since. */
  passkeysRemoved: boolean;
  /** A current custodian: named in the settings with the key in use. */
  isCustodian: boolean;
  /** A recovery was asked for, or the recovery setting changed, since this person last looked. */
  escrowNotice: boolean;
  /** Answers of scheduled runs not opened yet, or null while scheduled runs are off. */
  newAnswers: number | null;
};

export const isAdmin = (me: Me) =>
  me.orgRole === "owner" || me.orgRole === "admin";

/**
 * The word on a save that failed after the person left the note. It keeps a personal note's title off the screen, since
 * it can show on any page. A shared title may hold characters that turn text around, so it is set apart.
 */
export function NotSaved({ text: { title, of } }: { text: Unsaved }) {
  const { scope } = "note" in of ? of.note : of.scope;
  const name = title.trim();
  return (
    <>
      Your {scope === "personal" ? "personal note" : "note"}
      {scope !== "personal" && name !== "" && (
        <>
          {" "}
          <bdi>{name}</bdi>
        </>
      )}{" "}
      may not be saved. Your text is still here.
    </>
  );
}

/** The navigation frame for a signed-in member. Pages inside it read `Me` with `useMe()`. */
export function Shell() {
  const navigate = useNavigate();
  const { key, state } = useLocation();
  const passkeys = passkeysHere(usePasskeysOn());
  const assistant = useAssistant().info;
  const unsaved = useUnsaved();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  // On every navigation, so a removed member's next move signs them out.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the trigger, not an input
  useEffect(() => {
    api<Me>("/api/me").then(
      (m) =>
        m.mustChangePassword
          ? navigate("/change-password", { replace: true })
          : setMe(m),
      (e) =>
        e instanceof ApiError && e.status === 401
          ? navigate("/sign-in", { replace: true })
          : setError(errorMessage(e)),
    );
  }, [navigate, key]);

  const userId = me?.user.id;
  useEffect(() => {
    if (userId !== undefined) forgetUnsavedOfOthers(userId);
  }, [userId]);

  async function signOut() {
    try {
      await post("/api/auth/sign-out", {});
      navigate("/sign-in");
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const standalone = isStandalone();
  if (me === null) {
    return (
      <main className="narrow">
        {error !== null && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </main>
    );
  }
  return (
    <>
      <header className="top">
        <nav aria-label="Main">
          <ul>
            <li>
              <NavLink to="/org">Organization</NavLink>
            </li>
            {me.teams.map((t) => (
              <li key={t.id}>
                <NavLink to={`/teams/${t.id}`}>{t.name}</NavLink>
              </li>
            ))}
            <li>
              <NavLink to="/personal">Personal</NavLink>
            </li>
            <li>
              <NavLink to="/search">Search</NavLink>
            </li>
            {assistant && (
              <li>
                <NavLink to="/assistant">{ASSISTANT}</NavLink>
              </li>
            )}
            {me.newAnswers !== null && (
              <li>
                <NavLink to="/scheduled">{scheduled(me.newAnswers)}</NavLink>
              </li>
            )}
            {assistant && me.orgRole !== "member" && (
              <li>
                <NavLink to="/skills">{SKILLS}</NavLink>
              </li>
            )}
            {me.isCustodian && (
              <li>
                <NavLink to="/custodian">Custodian</NavLink>
              </li>
            )}
            {isAdmin(me) && (
              <>
                {!standalone && (
                  <>
                    <li>
                      <NavLink to="/members">Members</NavLink>
                    </li>
                    <li>
                      <NavLink to="/teams" end>
                        Teams
                      </NavLink>
                    </li>
                    {me.orgRole === "owner" && (
                      <li>
                        <NavLink to="/identity">Identity</NavLink>
                      </li>
                    )}
                  </>
                )}
                <li>
                  <NavLink to="/audit">Audit log</NavLink>
                </li>
                {assistant && (
                  <li>
                    <NavLink to="/usage">{USAGE}</NavLink>
                  </li>
                )}
              </>
            )}
          </ul>
        </nav>
        <nav aria-label="Account" className="actions">
          <NavLink to="/connections">Connected apps</NavLink>
          {passkeys && <NavLink to="/passkeys">Passkeys</NavLink>}
          {!standalone && (
            <button type="button" className="secondary" onClick={signOut}>
              Sign out
            </button>
          )}
        </nav>
      </header>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {unsaved
        .filter((u) => u.userId === me.user.id && u.id !== state?.unsaved)
        .map((u) => (
          <div key={u.id} className="notice unseen">
            <p role="alert">
              <NotSaved text={u} />{" "}
              <Link to={u.at} state={{ unsaved: u.id }}>
                Go back to your text
              </Link>
            </p>
            <p>
              <button
                type="button"
                className="secondary"
                onClick={() => forgetUnsaved(u.id)}
              >
                Discard your text
              </button>
            </p>
          </div>
        ))}
      {me.passkeysRemoved && (
        <aside className="notice unseen" aria-label="Passkeys removed">
          <p>
            An administrator removed your passkeys. You can add one again on the{" "}
            {passkeys ? (
              <Link to="/passkeys">Passkeys page</Link>
            ) : (
              "Passkeys page"
            )}
            .
          </p>
        </aside>
      )}
      {me.escrowNotice && (
        <aside className="notice unseen" aria-label="Recovery activity">
          <p>
            A recovery of your personal space was asked for, or the recovery
            setting changed.{" "}
            <Link to="/personal/settings#recovery">See what happened.</Link>
          </p>
        </aside>
      )}
      <Outlet context={me} />
    </>
  );
}

export const useMe = () => useOutletContext<Me>();

export function Home() {
  const me = useMe();
  return (
    <main className="wide">
      <h1>Welcome, {me.user.name}</h1>
      <p>Choose a space above.</p>
    </main>
  );
}

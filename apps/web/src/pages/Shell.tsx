import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate, useOutletContext } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";

/** `/api/me`. Membership and teams are read from the database on every call, never from the session. */
export type Me = {
  user: { id: string; email: string; name: string };
  orgRole: "owner" | "admin" | "editor" | "member";
  teams: { id: string; name: string }[];
  mustChangePassword: boolean;
};

/** The navigation frame for a signed-in member. Pages inside it read `Me` with `useMe()`. */
export function Shell() {
  const navigate = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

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
  }, [navigate]);

  async function signOut() {
    try {
      await post("/api/auth/sign-out", {});
      navigate("/sign-in");
    } catch (e) {
      setError(errorMessage(e));
    }
  }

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
  const admin = me.orgRole === "owner" || me.orgRole === "admin";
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
            {admin && (
              <li>
                <NavLink to="/admin">Administration</NavLink>
              </li>
            )}
          </ul>
        </nav>
        <button type="button" className="secondary" onClick={signOut}>
          Sign out
        </button>
      </header>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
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

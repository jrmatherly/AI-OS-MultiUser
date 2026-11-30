import { useCallback, useEffect, useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { api, post } from "../api/client";
import {
  personalError,
  Relock,
  type Status,
  useUnseenCodes,
} from "../personal";
import { PersonalSetup } from "./PersonalSetup";
import { LockIcon, PersonalUnlock } from "./PersonalUnlock";
import { useMe } from "./Shell";

/**
 * `/personal` and every page under it: setup the first time, then unlock, then
 * the page. A lock and its label mark the area on each.
 */
export function PersonalNotes() {
  const me = useMe();
  const unseen = useUnseenCodes(me.user.id);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<Status>("/api/personal/status").then(setStatus, (e) => {
      // A status that could not be read is not shown, so no stale count or lock state is.
      setStatus(null);
      setError(personalError(e));
    });
  }, []);
  useEffect(load, [load]);

  async function lock() {
    try {
      await post("/api/personal/lock", {});
      load();
    } catch (e) {
      setError(personalError(e));
    }
  }

  const unlocked = status?.configured === true && status.unlocked;
  return (
    <>
      <nav aria-label="Personal space" className="personal">
        <p>
          <LockIcon /> Personal space, encrypted
        </p>
        {unlocked && (
          <>
            <ul>
              <li>
                <NavLink to="/personal" end>
                  Notes
                </NavLink>
              </li>
              <li>
                <NavLink to="/personal/settings">Settings</NavLink>
              </li>
            </ul>
            <button type="button" className="secondary" onClick={lock}>
              Lock
            </button>
          </>
        )}
        {error !== null && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </nav>
      {unseen && status?.configured === true && (
        <aside className="notice unseen" aria-label="Unseen recovery codes">
          <p>
            The recovery codes on file may not be ones you have.{" "}
            <Link to="/personal/settings">Make new codes</Link>, and type one
            back when they are shown.
          </p>
        </aside>
      )}
      {status === null ? null : !status.configured ? (
        <PersonalSetup onDone={load} />
      ) : !status.unlocked ? (
        <PersonalUnlock status={status} reload={load} />
      ) : (
        <Relock.Provider value={load}>
          <Outlet context={me} />
        </Relock.Provider>
      )}
    </>
  );
}

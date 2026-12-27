import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { api, post } from "../api/client";
import { AUTOMATION_FOLDER, TRY_AGAIN } from "../copy";
import {
  type Folder,
  FolderContext,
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
  const { key } = useLocation();
  const [status, setStatus] = useState<Status | null>(null);
  const [folder, setFolder] = useState<Folder | null>(null);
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
  const reads = useRef(0);
  const loadFolder = useCallback(async () => {
    const read = ++reads.current;
    try {
      const f = await api<Folder>("/api/personal/automation");
      // A later read may have answered first.
      if (read === reads.current) {
        setFolder(f);
        setError(null);
      }
      return f;
    } catch (e) {
      if (read === reads.current) setError(personalError(e));
      return null;
    }
  }, []);
  // On every navigation, since another tab may have changed it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the trigger, not an input
  useEffect(() => {
    if (unlocked) void loadFolder();
  }, [unlocked, loadFolder, key]);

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
              {folder !== null &&
                (folder.state !== "unavailable" || !folder.empty) && (
                  <li>
                    <NavLink to="/personal/automation">
                      {AUTOMATION_FOLDER}
                    </NavLink>
                  </li>
                )}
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
      ) : folder === null ? (
        error !== null && (
          <main className="wide">
            <button type="button" onClick={() => void loadFolder()}>
              {TRY_AGAIN}
            </button>
          </main>
        )
      ) : (
        <Relock.Provider value={load}>
          <FolderContext.Provider value={{ folder, reload: loadFolder }}>
            <Outlet context={me} />
          </FolderContext.Provider>
        </Relock.Provider>
      )}
    </>
  );
}

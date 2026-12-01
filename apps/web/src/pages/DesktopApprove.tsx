import { DESKTOP_CALLBACK } from "@aios/core/desktop";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { LOCAL_APP_WARNING } from "../copy";
import type { Me } from "./Shell";

/** The query the desktop app opens sign-in with, rebuilt from its three fields, or null. */
export function desktopQuery(params: URLSearchParams): string | null {
  const challenge = params.get("code_challenge");
  const state = params.get("state");
  if (params.get("client_id") !== "electron" || !challenge || !state) {
    return null;
  }
  return new URLSearchParams({
    client_id: "electron",
    code_challenge: challenge,
    state,
  }).toString();
}

const base64url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** Asks the signed-in person before the desktop app gets a session of its own. */
export function DesktopApprove() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const query = desktopQuery(params);
  const [me, setMe] = useState<Me | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (query === null) {
      navigate("/sign-in", { replace: true });
      return;
    }
    api<Me>("/api/me").then(
      (m) =>
        m.mustChangePassword
          ? navigate("/change-password", { replace: true })
          : setMe(m),
      (e) =>
        e instanceof ApiError && e.status === 401
          ? navigate(`/sign-in?${query}`, { replace: true })
          : setError(errorMessage(e)),
    );
  }, [navigate, query]);

  // The link is built here from the code and this page's own state: an
  // address in the response is never followed.
  async function approve() {
    if (query === null) return;
    setBusy(true);
    setError(null);
    try {
      const { electron_authorization_code: identifier } = await post<{
        electron_authorization_code: string;
      }>(`/api/auth/electron/transfer-user?${query}`, {});
      const state = params.get("state");
      setDone("Return to the AIOS app. You can close this tab.");
      location.assign(
        `${DESKTOP_CALLBACK}#token=${base64url(JSON.stringify({ identifier, state }))}`,
      );
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <h1>Sign in to the AIOS app</h1>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {done !== null ? (
        <p role="status">{done}</p>
      ) : (
        me !== null && (
          <>
            <p>
              You are signed in as <strong>{me.user.email}</strong>.
            </p>
            <p>
              If you approve, the AIOS app on this computer is signed in as you.
              Its personal space starts locked.
            </p>
            <p role="note" className="warning">
              {LOCAL_APP_WARNING}
            </p>
            <div className="actions">
              <button type="button" disabled={busy} onClick={approve}>
                Approve
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  setDone("Nothing was shared. You can close this tab.")
                }
              >
                Cancel
              </button>
            </div>
          </>
        )
      )}
    </main>
  );
}

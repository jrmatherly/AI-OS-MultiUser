import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { EXPIRED_CONNECTION, LOCAL_APP_WARNING } from "../copy";
import { describeClient, READ_SCOPES, SCOPE_COPY } from "./consent-details";

type PublicClient = { client_id: string; client_name?: string };

// The page's query is the authorize request the server signed. It goes back
// unchanged as oauth_query, so nothing here can widen what was asked.
export function Consent() {
  const [params] = useSearchParams();
  const clientId = params.get("client_id") ?? "";
  const requested = (params.get("scope") ?? "").split(" ").filter(Boolean);
  const { identifiesAs, registered, returnsTo, local } = describeClient(
    clientId,
    params.get("redirect_uri") ?? "",
  );
  const [client, setClient] = useState<PublicClient | null>(null);
  const [ticked, setTicked] = useState(() => new Set(requested));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<PublicClient>(
      `/api/auth/oauth2/public-client?${new URLSearchParams({ client_id: clientId })}`,
    ).then(setClient, (e) => setError(errorMessage(e)));
  }, [clientId]);

  const readTicked = READ_SCOPES.filter((s) => ticked.has(s)).length;

  function toggle(scope: string, on: boolean) {
    const next = new Set(ticked);
    if (on) next.add(scope);
    else next.delete(scope);
    setTicked(next);
  }

  // A fetch, not a form: form-action 'self' would stop the redirect to the app.
  async function answer(accept: boolean) {
    setBusy(true);
    setError(null);
    try {
      const { url } = await post<{ url: string }>("/api/auth/oauth2/consent", {
        accept,
        ...(accept && {
          scope: requested.filter((s) => ticked.has(s)).join(" "),
        }),
        oauth_query: location.search.slice(1),
      });
      location.assign(url);
    } catch (err) {
      // The signed request lasts ten minutes.
      setError(
        err instanceof ApiError && err.code === "invalid_signature"
          ? EXPIRED_CONNECTION
          : errorMessage(err),
      );
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <h1>Connect an app to your notes</h1>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {client !== null && (
        <>
          <h2>{client.client_name ?? identifiesAs}</h2>
          <p>
            {registered
              ? "Registered by your administrator as "
              : "Identifies itself as "}
            <strong>{identifiesAs}</strong>
          </p>
          <p>
            After you approve, you return to <strong>{returnsTo}</strong>
          </p>
          {local && (
            <p role="note" className="warning">
              {LOCAL_APP_WARNING}
            </p>
          )}
          <ul className="scopes">
            {requested.map((scope) => (
              <li key={scope}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={ticked.has(scope)}
                    // At least one read scope stays: a grant of none reads nothing.
                    disabled={
                      READ_SCOPES.includes(scope) &&
                      ticked.has(scope) &&
                      readTicked === 1
                    }
                    onChange={(e) => toggle(scope, e.currentTarget.checked)}
                  />
                  {/* hasOwn: a scope named "constructor" is not copy. */}
                  {Object.hasOwn(SCOPE_COPY, scope) ? SCOPE_COPY[scope] : scope}
                </label>
              </li>
            ))}
          </ul>
          <p>Personal notes are never shared with a connected app.</p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => answer(true)}>
              Approve
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => answer(false)}
            >
              Cancel
            </button>
          </div>
        </>
      )}
    </main>
  );
}

import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, send } from "../api/client";
import { NO_CONNECTIONS, STILL_WORKS } from "../copy";
import { describeClient, SCOPE_COPY } from "./consent-details";
import { Alerts, useScreens } from "./Members";
import { focusOnMount } from "./PersonalUnlock";

/** `/api/connections`: one entry per app, from its live refresh tokens. */
type Connection = {
  clientId: string;
  name: string;
  scopes: string[];
  since: string;
};

type Screen =
  | { kind: "list"; notice?: string }
  | { kind: "confirm"; app: Connection };

/** The apps connected to the signed-in person's notes, each with a way to end it. */
export function Connections() {
  const [apps, setApps] = useState<Connection[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { screen, shown, error, busy, go, act } = useScreens<Screen>({
    kind: "list",
  });
  const reload = useCallback(async () => {
    try {
      setApps(await api<Connection[]>("/api/connections"));
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const heading = (text: string) => (
    <h1 tabIndex={-1} ref={focusOnMount}>
      {text}
    </h1>
  );
  const alerts = <Alerts errors={[loadError, error]} />;

  if (screen.kind === "confirm") {
    const { app } = screen;
    return (
      <main className="narrow" key={shown}>
        {heading(`Disconnect ${app.name}?`)}
        <p>
          This ends {app.name}'s connection to your notes. {STILL_WORKS}
        </p>
        {alerts}
        <p className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await send(
                  `/api/connections/${encodeURIComponent(app.clientId)}`,
                  { method: "DELETE" },
                );
                return { kind: "list", notice: `Disconnected ${app.name}.` };
              }, reload)
            }
          >
            Disconnect {app.name}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => go({ kind: "list" })}
          >
            Cancel
          </button>
        </p>
      </main>
    );
  }

  return (
    <main className="wide" key={shown}>
      {heading("Connected apps")}
      {screen.notice !== undefined && <p role="status">{screen.notice}</p>}
      {alerts}
      {apps?.length === 0 && <p>{NO_CONNECTIONS}</p>}
      {apps !== null && apps.length > 0 && (
        <ul className="people" aria-label="Connected apps">
          {apps.map((app) => {
            const { identifiesAs, registered } = describeClient(
              app.clientId,
              "",
            );
            return (
              <li key={app.clientId}>
                <div className="connection">
                  <span className="name">{app.name}</span>
                  <p className="meta">
                    {registered
                      ? "Registered by your administrator as "
                      : "Identifies itself as "}
                    {identifiesAs}. Connected on{" "}
                    {new Date(app.since).toLocaleDateString()}.
                  </p>
                  <ul className="scopes">
                    {app.scopes.map((scope) => (
                      <li key={scope}>
                        {Object.hasOwn(SCOPE_COPY, scope)
                          ? SCOPE_COPY[scope]
                          : scope}
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => go({ kind: "confirm", app })}
                >
                  Disconnect
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

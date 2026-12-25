import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { useOpen } from "../open";
import { addPasskey, cancelled, passkeysHere } from "../passkey";
import { Alerts, useScreens } from "./Members";
import { NotFound } from "./NotFound";
import { focusOnMount } from "./PersonalUnlock";

/** The plugin's `/passkey/list-user-passkeys`, as much of it as this page shows. */
type Passkey = { id: string; name?: string | null; createdAt: string };

type Screen =
  | { kind: "list"; notice?: string }
  | { kind: "confirm"; passkey: Passkey };

const nameOf = (p: Passkey) => p.name || "Unnamed passkey";

/** The signed-in person's passkeys: add one on this device, or remove one. */
export function Passkeys() {
  const navigate = useNavigate();
  const open = useOpen();
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  // A registration needs a sign-in from the last ten minutes.
  const [stale, setStale] = useState(false);
  const { screen, shown, error, busy, go, act } = useScreens<Screen>({
    kind: "list",
  });
  const reload = useCallback(async () => {
    try {
      setPasskeys(await api<Passkey[]>("/api/auth/passkey/list-user-passkeys"));
    } catch (e) {
      // Passkeys are switched off on this server.
      if (e instanceof ApiError && e.status === 404) setMissing(true);
      else setLoadError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  // Off on this server, or a window that cannot run a ceremony, such as the desktop app's.
  if (missing || !passkeysHere(true)) return <NotFound />;
  const heading = (text: string) => (
    <h1 tabIndex={-1} ref={focusOnMount}>
      {text}
    </h1>
  );
  const alerts = <Alerts errors={[loadError, stale ? null : error]} />;

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name")).trim();
    setStale(false);
    await act(async () => {
      try {
        await addPasskey(name);
      } catch (err) {
        if (cancelled(err)) return { kind: "list" };
        if (err instanceof ApiError && err.code === "SESSION_NOT_FRESH") {
          setStale(true);
        }
        throw err;
      }
      // A new location, so the frame reads /api/me again and drops the removal notice.
      // A person who left while it was added stays where they went.
      if (open.current) navigate("/passkeys", { replace: true });
      return { kind: "list", notice: `Added ${name}.` };
    }, reload);
  }

  if (screen.kind === "confirm") {
    const { passkey } = screen;
    return (
      <main className="narrow" key={shown}>
        {heading(`Remove ${nameOf(passkey)}?`)}
        <p>
          It no longer signs you in. It stays on its device until you delete it
          there.
        </p>
        {alerts}
        <p className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await post("/api/auth/passkey/delete-passkey", {
                  id: passkey.id,
                });
                return { kind: "list", notice: `Removed ${nameOf(passkey)}.` };
              }, reload)
            }
          >
            Remove {nameOf(passkey)}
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
      {heading("Passkeys")}
      {screen.notice !== undefined && <p role="status">{screen.notice}</p>}
      {alerts}
      {stale && (
        <p role="alert" className="error">
          Sign in again to add a passkey. <Link to="/sign-in">Sign in</Link>
        </p>
      )}
      <p>
        A passkey signs you in with this device's own unlock, such as a
        fingerprint or a PIN. It does not open your personal space.
      </p>
      {passkeys?.length === 0 && <p>You have no passkeys.</p>}
      {passkeys !== null && passkeys.length > 0 && (
        <ul className="people" aria-label="Your passkeys">
          {passkeys.map((p) => (
            <li key={p.id}>
              <span className="name">{nameOf(p)}</span>
              <span className="meta">
                Added on {new Date(p.createdAt).toLocaleDateString()}
              </span>
              <button
                type="button"
                className="secondary"
                aria-label={`Remove ${nameOf(p)}`}
                onClick={() => go({ kind: "confirm", passkey: p })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <section aria-labelledby="add">
        <h2 id="add">Add a passkey</h2>
        <form onSubmit={add}>
          <label>
            Name
            <input
              name="name"
              autoComplete="off"
              placeholder="Work laptop"
              required
            />
          </label>
          <button type="submit" disabled={busy}>
            Add a passkey
          </button>
        </form>
      </section>
    </main>
  );
}

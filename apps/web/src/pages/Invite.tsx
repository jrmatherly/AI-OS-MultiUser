import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";

type Invitation = { email: string; organizationName: string };

const NO_LONGER_VALID = "This invitation is no longer valid";

const invalid = (e: unknown) => e instanceof ApiError && e.status === 404;

export function Invite() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [invitation, setInvitation] = useState<Invitation | "invalid" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/api/invite/${encodeURIComponent(id)}`;

  useEffect(() => {
    api<Invitation>(path).then(setInvitation, (e) =>
      invalid(e) ? setInvitation("invalid") : setError(errorMessage(e)),
    );
  }, [path]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await post(path, {
        name: form.get("name"),
        password: form.get("password"),
      });
      navigate("/");
    } catch (err) {
      if (invalid(err)) setInvitation("invalid");
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <h1>Join</h1>
      {invitation === "invalid" && (
        <p>{NO_LONGER_VALID}. Ask an administrator for a new link.</p>
      )}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {invitation !== null && invitation !== "invalid" && (
        <>
          <p>
            You are invited to join {invitation.organizationName} as{" "}
            {invitation.email}.
          </p>
          <form onSubmit={onSubmit}>
            <label>
              Name
              <input name="name" autoComplete="name" required />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                aria-describedby="password-rule"
                required
              />
            </label>
            <p id="password-rule" className="hint">
              12 to 128 characters.
            </p>
            <button type="submit" disabled={busy}>
              Join
            </button>
          </form>
        </>
      )}
    </main>
  );
}

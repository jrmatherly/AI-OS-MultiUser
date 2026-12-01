import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { errorMessage, post } from "../api/client";

/** Where a user whose password was set for them, at deploy time or by an administrator, chooses their own. */
export function ChangePassword() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/change-password", {
        currentPassword: form.get("currentPassword"),
        newPassword: form.get("newPassword"),
        revokeOtherSessions: true,
      });
      navigate("/");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="narrow">
      <h1>Choose a new password</h1>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <form onSubmit={onSubmit}>
        <label>
          Current password
          <input
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
          />
        </label>
        <label>
          New password
          <input
            name="newPassword"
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
          Change password
        </button>
      </form>
    </main>
  );
}

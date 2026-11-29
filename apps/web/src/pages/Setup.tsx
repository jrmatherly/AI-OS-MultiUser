import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { errorMessage, post } from "../api/client";

/** The first administrator, with the one-time token the server printed at first start. */
export function Setup() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError(null);
    try {
      await post("/api/setup", form);
      await post("/api/auth/sign-in/email", {
        email: form.email,
        password: form.password,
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
      <h1>Set up</h1>
      <p>
        Paste the one-time token from the server's log and create the first
        administrator.
      </p>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <form onSubmit={onSubmit}>
        <label>
          Setup token
          <input name="token" autoComplete="off" required />
        </label>
        <label>
          Organization name
          <input name="organizationName" autoComplete="organization" required />
        </label>
        <label>
          Your name
          <input name="name" autoComplete="name" required />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        </label>
        <button type="submit" disabled={busy}>
          Finish setup
        </button>
      </form>
    </main>
  );
}

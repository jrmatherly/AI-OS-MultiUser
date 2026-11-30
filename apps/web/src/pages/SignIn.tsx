import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";

type SignInOptions = {
  password: boolean;
  providers: { id: string; label: string }[];
};

export function SignIn() {
  const navigate = useNavigate();
  // Better Auth sends a failed single sign-on back here with ?error=CODE.
  const [params] = useSearchParams();
  const [options, setOptions] = useState<SignInOptions | null>(null);
  const [error, setError] = useState<string | null>(
    params.has("error") ? "Signing in with that provider did not work" : null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<SignInOptions>("/api/sign-in-options").then(setOptions, (e) =>
      setError(errorMessage(e)),
    );
  }, []);

  async function withPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await post("/api/auth/sign-in/email", {
        email: form.get("email"),
        password: form.get("password"),
      });
      navigate("/");
    } catch (err) {
      setError(
        !(err instanceof ApiError)
          ? errorMessage(err)
          : err.code === "INVALID_EMAIL_OR_PASSWORD"
            ? "Email or password is incorrect"
            : err.code === "BANNED_USER"
              ? "Your access to this organization has been removed. Ask an administrator."
              : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  async function withProvider(providerId: string) {
    setError(null);
    try {
      const { url } = await post<{ url: string }>("/api/auth/sign-in/sso", {
        providerId,
        callbackURL: "/",
        errorCallbackURL: "/sign-in",
      });
      location.assign(url);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="narrow">
      <h1>Sign in</h1>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {options?.password && (
        <form onSubmit={withPassword}>
          <label>
            Email
            <input name="email" type="email" autoComplete="username" required />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
          <button type="submit" disabled={busy}>
            Sign in
          </button>
        </form>
      )}
      {options !== null && options.providers.length > 0 && (
        <ul className="providers">
          {options.providers.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="secondary"
                onClick={() => withProvider(p.id)}
              >
                Sign in with {p.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

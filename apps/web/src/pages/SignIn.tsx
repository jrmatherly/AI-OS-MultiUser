import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ApiError, api, errorMessage, post } from "../api/client";
import { EXPIRED_CONNECTION } from "../copy";
import { cancelled, passkeysHere, signInWithPasskey } from "../passkey";
import { parseUrl } from "./consent-details";
import { desktopQuery } from "./DesktopApprove";
import type { Me } from "./Shell";
import { continuesAuthorize, providerCallbackURL } from "./sign-in-flow";

type SignInOptions = {
  password: boolean;
  providers: { id: string; label: string }[];
  passkey: boolean;
};

const BANNED =
  "Your access to this organization has been removed. Ask an administrator.";

// The codes apps/server/src/auth/sso-rules.ts and auth.ts refuse a sign-in
// with, and the SAML plugin's own. A Map, since the code comes from the address bar and
// could be "constructor".
export const PROVIDER_ERRORS = new Map([
  [
    "EMAIL_NOT_VERIFIED",
    "Your identity provider has not verified your email address. Verify it there, then sign in again.",
  ],
  [
    "INVITATION_REQUIRED",
    "You need an invitation to join. Ask an administrator to invite you, then sign in again.",
  ],
  [
    "DOMAIN_NOT_ALLOWED",
    "This provider does not admit addresses on your domain. Ask an administrator for an invitation.",
  ],
  [
    "ACCOUNT_EXISTS",
    "An account with this email address already exists. Sign in the way you did before.",
  ],
  [
    "ACCOUNT_DISABLED",
    "Your access to this organization has been removed. Ask an administrator.",
  ],
  [
    "DIRECTORY_NOT_PROVISIONED",
    "Your organization's directory has not sent your account to this server yet. That can take up to 40 minutes after you are assigned. Ask an administrator.",
  ],
  [
    "EMAIL_MISSING",
    "Your identity provider did not send an email address. Ask an administrator.",
  ],
  [
    "saml_error",
    "Your identity provider's answer could not be checked. Its certificate may have changed. Ask an administrator.",
  ],
  [
    "unsolicited_response",
    "Start here: this server does not accept a sign-in started from your identity provider's own page.",
  ],
  [
    "saml_other_browser",
    "That sign-in was started in another browser or tab, or too long ago. Start again from here.",
  ],
  [
    "invalid_saml_response",
    "That sign-in took too long or was used twice. Try again.",
  ],
  [
    "invalid_request",
    "That sign-in link was incomplete. Start again from here.",
  ],
]);

// The codes apps/server/src/auth/auth.ts sends a refused app here with. The
// first two come with the client_id, whose host they name.
const CLIENT_ERRORS = new Map([
  [
    "CLIENT_UNREADABLE",
    (host: string) =>
      `This app could not be identified. The server could not read ${host}.`,
  ],
  [
    "CLIENT_HOST_NOT_LISTED",
    (host: string) =>
      `This server does not accept apps from ${host}. Ask your administrator.`,
  ],
  [
    "client_disabled",
    () => "This app has been turned off by your administrator.",
  ],
  [
    "invalid_redirect",
    () =>
      "This app asked to return to an address it is not registered for. Ask your administrator.",
  ],
  [
    "invalid_client",
    () => "This server does not know this app. Ask your administrator.",
  ],
]);

export function SignIn() {
  const navigate = useNavigate();
  // Better Auth sends a failed single sign-on back here with ?error=CODE.
  const [params] = useSearchParams();
  // An app's authorize request, signed by the server: sign-in continues to consent.
  const oauthQuery = params.has("sig") ? location.search.slice(1) : undefined;
  // The desktop app's request. It goes to the approval page, never to a sign-in request.
  const desktop = desktopQuery(params);
  const approvePage = `/desktop-approve?${desktop}`;
  const [options, setOptions] = useState<SignInOptions | null>(null);
  const [error, setError] = useState<string | null>(() => {
    const code = params.get("error");
    if (code === null) return null;
    const clientError = CLIENT_ERRORS.get(code);
    if (clientError !== undefined) {
      return clientError(
        parseUrl(params.get("client_id") ?? "")?.hostname ?? "",
      );
    }
    return (
      PROVIDER_ERRORS.get(code) ?? "Signing in with that provider did not work"
    );
  });
  const [busy, setBusy] = useState(false);

  // The server checks an app's signed request, which lasts ten minutes, before
  // anything else. Once it is refused this page becomes a plain sign-in.
  const expired = useCallback(
    (err: unknown): boolean => {
      if (!(err instanceof ApiError) || err.code !== "invalid_signature") {
        return false;
      }
      setError(EXPIRED_CONNECTION);
      navigate("/sign-in", { replace: true });
      return true;
    },
    [navigate],
  );

  useEffect(() => {
    if (desktop === null) return;
    api<Me>("/api/me").then(
      () => navigate(approvePage, { replace: true }),
      () => {},
    );
  }, [desktop, approvePage, navigate]);

  useEffect(() => {
    api<SignInOptions>("/api/sign-in-options").then(setOptions, (e) =>
      setError(errorMessage(e)),
    );
  }, []);

  // A SAML sign-in keeps no authorize request, so this page continues it.
  useEffect(() => {
    if (!continuesAuthorize(desktop, oauthQuery)) return;
    api<Me>("/api/me").then(
      async () => {
        try {
          const { url } = await post<{ url: string }>(
            "/api/auth/oauth2/continue",
            { postLogin: true, oauth_query: oauthQuery },
          );
          location.assign(url);
        } catch (err) {
          if (!expired(err)) setError(errorMessage(err));
        }
      },
      () => {},
    );
  }, [oauthQuery, desktop, expired]);

  // Where a password or passkey sign-in goes next.
  function signedIn(url: string | undefined) {
    if (oauthQuery !== undefined && url !== undefined) location.assign(url);
    else navigate(desktop === null ? "/" : approvePage);
  }

  async function withPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { url } = await post<{ url?: string }>("/api/auth/sign-in/email", {
        email: form.get("email"),
        password: form.get("password"),
        oauth_query: oauthQuery,
      });
      signedIn(url);
    } catch (err) {
      if (expired(err)) return;
      setError(
        !(err instanceof ApiError)
          ? errorMessage(err)
          : err.code === "INVALID_EMAIL_OR_PASSWORD"
            ? "Email or password is incorrect, or there were too many attempts. If you are sure of both, wait ten minutes and try again."
            : err.code === "BANNED_USER"
              ? BANNED
              : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  async function withPasskey() {
    setBusy(true);
    setError(null);
    try {
      signedIn((await signInWithPasskey(oauthQuery)).url);
    } catch (err) {
      if (expired(err) || cancelled(err)) return;
      setError(
        !(err instanceof ApiError)
          ? "This browser could not use a passkey. Sign in another way."
          : err.code === "BANNED_USER"
            ? BANNED
            : err.code === "PASSKEY_NOT_FOUND" ||
                err.code === "AUTHENTICATION_FAILED"
              ? "That passkey did not sign you in. It may have been removed. Sign in another way."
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
        callbackURL: providerCallbackURL(desktop, oauthQuery),
        errorCallbackURL: desktop === null ? "/sign-in" : `/sign-in?${desktop}`,
        oauth_query: oauthQuery,
      });
      location.assign(url);
    } catch (err) {
      if (expired(err)) return;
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
      {passkeysHere(options?.passkey === true) && (
        <p>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={withPasskey}
          >
            Sign in with a passkey
          </button>
        </p>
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

import {
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { useEffect, useState } from "react";
import { api, post } from "./api/client";

/** Whether this window can run a passkey ceremony. The desktop app's window, on app://, cannot. */
export const passkeysWork = (protocol: string, hasApi: boolean): boolean =>
  protocol !== "app:" && hasApi;

/** Whether the person closed the browser's passkey prompt, or let it time out. Nothing to tell them. */
export const cancelled = (e: unknown): boolean =>
  e instanceof Error &&
  (e.name === "NotAllowedError" || e.name === "AbortError");

/**
 * Signs in with a passkey. With an app's authorize request the answer's `url`
 * continues it, as after a password sign-in.
 */
export async function signInWithPasskey(
  oauthQuery?: string,
): Promise<{ url?: string }> {
  const optionsJSON = await api<
    Parameters<typeof startAuthentication>[0]["optionsJSON"]
  >("/api/auth/passkey/generate-authenticate-options");
  const response = await startAuthentication({ optionsJSON });
  return post<{ url?: string }>("/api/auth/passkey/verify-authentication", {
    response,
    oauth_query: oauthQuery,
  });
}

/** Registers a passkey on this device for the signed-in person. */
export async function addPasskey(name: string): Promise<void> {
  const optionsJSON = await api<
    Parameters<typeof startRegistration>[0]["optionsJSON"]
  >("/api/auth/passkey/generate-register-options");
  const response = await startRegistration({ optionsJSON });
  await post("/api/auth/passkey/verify-registration", { response, name });
}

/** Whether the server has passkeys switched on, from `/api/sign-in-options`. False until it answers. */
export function usePasskeysOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    api<{ passkey?: boolean }>("/api/sign-in-options").then(
      (o) => setOn(o.passkey === true),
      () => {},
    );
  }, []);
  return on;
}

/** Whether this window, with the server's switch on, offers passkey controls. */
export const passkeysHere = (on: boolean) =>
  on && passkeysWork(location.protocol, "PublicKeyCredential" in window);

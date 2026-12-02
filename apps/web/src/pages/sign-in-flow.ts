/**
 * Where a provider sign-in comes back to. With an app's authorize request it
 * is this page again, carrying the request: a SAML sign-in keeps none.
 */
export function providerCallbackURL(
  desktop: string | null,
  oauthQuery: string | undefined,
): string {
  if (desktop !== null) return `/desktop-approve?${desktop}`;
  return oauthQuery === undefined ? "/" : `/sign-in?${oauthQuery}`;
}

/** Whether this page, reached signed in, continues an app's authorize request. */
export const continuesAuthorize = (
  desktop: string | null,
  oauthQuery: string | undefined,
): boolean => desktop === null && oauthQuery !== undefined;

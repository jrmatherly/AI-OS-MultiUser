/** What the consent page says for each scope. A scope missing here is shown by its name. */
export const SCOPE_COPY: Record<string, string> = {
  "notes:org:read": "Read organization notes",
  "notes:team:read": "Read your teams' notes",
  "notes:write": "Create and change notes you may edit",
  offline_access: "Stay connected until you disconnect it",
};

export const READ_SCOPES = ["notes:org:read", "notes:team:read"];

/** `URL.parse` without its browser floor (Chrome or Firefox 126, Safari 18). */
export function parseUrl(s: string): URL | null {
  try {
    return new URL(s);
  } catch {
    return null;
  }
}

const isLoopback = (host: string) =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  host === "[::1]" ||
  /^127\.\d+\.\d+\.\d+$/.test(host);

/**
 * Who a client says it is and where approval sends the person. A client id
 * that is not an https URL was registered from the server's configuration.
 */
export function describeClient(
  clientId: string,
  redirectUri: string,
): {
  identifiesAs: string;
  registered: boolean;
  returnsTo: string;
  local: boolean;
} {
  const id = parseUrl(clientId);
  const registered = id?.protocol !== "https:";
  const redirect = parseUrl(redirectUri);
  const web = redirect?.protocol === "https:" || redirect?.protocol === "http:";
  return {
    identifiesAs: registered || id === null ? clientId : id.hostname,
    registered,
    returnsTo:
      redirect === null
        ? redirectUri
        : web
          ? redirect.hostname
          : `${redirect.protocol.slice(0, -1)}, an app on this computer`,
    local: redirect?.protocol !== "https:" || isLoopback(redirect.hostname),
  };
}

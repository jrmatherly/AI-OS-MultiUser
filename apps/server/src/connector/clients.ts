import type { ServerDeps } from "../deps.js";

/** Whether a metadata-document URL sits on a host in AUTH_OAUTH_CLIENT_HOSTS. */
export function isListedClientUrl(url: string, hosts: string[]): boolean {
  return URL.canParse(url) && hosts.includes(new URL(url).hostname);
}

/** The discovery id the cimd plugin writes on the clients it stores. */
const CIMD = "cimd";

/**
 * Removes every metadata-document client whose host is no longer listed,
 * with its tokens, consents and resource links. The host list changes only
 * with a restart, so running this at start-up ends a delisted client at once
 * instead of at its next document check. Returns how many clients went.
 */
export async function pruneDelistedClients(
  deps: Pick<ServerDeps, "auth" | "config">,
): Promise<number> {
  const adapter = (await deps.auth.$context).adapter;
  const clients = await adapter.findMany<{ clientId: string }>({
    model: "oauthClient",
    where: [{ field: "clientDiscoveryId", value: CIMD }],
  });
  const delisted = clients
    .map((c) => c.clientId)
    .filter((id) => !isListedClientUrl(id, deps.config.oauthClientHosts));
  for (const clientId of delisted) {
    const where = [{ field: "clientId", value: clientId }];
    for (const model of [
      "oauthRefreshToken",
      "oauthAccessToken",
      "oauthConsent",
      "oauthClientResource",
      "oauthClient",
    ]) {
      await adapter.deleteMany({ model, where });
    }
  }
  return delisted.length;
}

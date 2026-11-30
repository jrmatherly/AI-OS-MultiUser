import type { ServerDeps } from "../deps.js";
import { MCP_RESOURCE, SCOPES } from "./resource.js";

type Adapter = Awaited<ServerDeps["auth"]["$context"]>["adapter"];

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
    await deleteGrants(adapter, clientId);
    const where = [{ field: "clientId", value: clientId }];
    await adapter.deleteMany({ model: "oauthClientResource", where });
    await adapter.deleteMany({ model: "oauthClient", where });
  }
  return delisted.length;
}

/** Ends every connection a client holds: its tokens and consents. */
async function deleteGrants(adapter: Adapter, clientId: string): Promise<void> {
  const where = [{ field: "clientId", value: clientId }];
  for (const model of [
    "oauthRefreshToken",
    "oauthAccessToken",
    "oauthConsent",
  ]) {
    await adapter.deleteMany({ model, where });
  }
}

type ClientRow = {
  clientId: string;
  disabled: boolean | null;
  metadata: { seeded?: boolean } | null;
};

/**
 * Makes the configured clients match AUTH_OAUTH_CLIENTS: creates a missing
 * one, updates a changed name or redirect list, and disables one it seeded
 * that is no longer listed, ending its connections. Written through the
 * adapter because the admin endpoint needs a session start-up does not have.
 * A metadata-document client is never touched: its id is a URL, which a
 * configured id cannot be, and it carries no `seeded` mark.
 */
export async function seedClients(
  deps: Pick<ServerDeps, "auth" | "config">,
): Promise<void> {
  const adapter = (await deps.auth.$context).adapter;
  const configured = deps.config.oauthClients;
  const rows = await adapter.findMany<ClientRow>({ model: "oauthClient" });
  const now = new Date();
  const resource = MCP_RESOURCE(deps.config);
  for (const client of configured) {
    const where = [{ field: "clientId", value: client.id }];
    const fields = {
      name: client.name,
      redirectUris: client.redirectUris,
      disabled: false,
      updatedAt: now,
    };
    if (rows.some((r) => r.clientId === client.id)) {
      await adapter.update({ model: "oauthClient", where, update: fields });
    } else {
      await adapter.create({
        model: "oauthClient",
        data: {
          ...fields,
          clientId: client.id,
          tokenEndpointAuthMethod: "none",
          applicationType: "native",
          requirePKCE: true,
          grantTypes: ["authorization_code", "refresh_token"],
          responseTypes: ["code"],
          scopes: [...SCOPES],
          metadata: { seeded: true },
          createdAt: now,
        },
      });
    }
    // Checked on every start, so a changed PUBLIC_URL or a start-up that
    // died between the two writes leaves no client linked to the wrong resource.
    await adapter.deleteMany({
      model: "oauthClientResource",
      where: [
        ...where,
        { field: "resourceId", value: resource, operator: "ne" },
      ],
    });
    const linked = await adapter.count({
      model: "oauthClientResource",
      where: [...where, { field: "resourceId", value: resource }],
    });
    if (linked === 0) {
      // The provider matches links on the resource identifier, not the oauthResource row id.
      await adapter.create({
        model: "oauthClientResource",
        data: { clientId: client.id, resourceId: resource, createdAt: now },
      });
    }
  }
  const removed = rows.filter(
    (r) =>
      r.metadata?.seeded === true &&
      !r.disabled &&
      !configured.some((c) => c.id === r.clientId),
  );
  for (const { clientId } of removed) {
    await adapter.update({
      model: "oauthClient",
      where: [{ field: "clientId", value: clientId }],
      update: { disabled: true, updatedAt: now },
    });
    await deleteGrants(adapter, clientId);
  }
}

import { createHash } from "node:crypto";
import { getCurrentAdapter } from "better-auth";
import type { ServerDeps } from "../deps.js";

/** Better Auth's adapter, or the one bound to its open transaction. */
type Adapter = Pick<
  Awaited<ServerDeps["auth"]["$context"]>["adapter"],
  "count" | "deleteMany"
>;
type Where = { field: string; value: string }[];

/** How the provider stores a refresh or opaque access token (`storeTokens: "hashed"`, its default). */
export const storedToken = (token: string): string =>
  createHash("sha256").update(token).digest("base64url");

/** A refresh token that still works: a revoke or a rotation sets `revoked` and keeps the row. */
const live = () => [
  { field: "revoked", value: null },
  { field: "expiresAt", value: new Date(), operator: "gt" as const },
];

/**
 * Deletes the tokens and consents that match, which ends those connections,
 * and returns how many live refresh tokens went. The one place that knows
 * which models hold a grant.
 */
export async function deleteGrants(
  adapter: Adapter,
  where: Where,
): Promise<number> {
  const count = await adapter.count({
    model: "oauthRefreshToken",
    where: [...where, ...live()],
  });
  for (const model of [
    "oauthRefreshToken",
    "oauthAccessToken",
    "oauthConsent",
  ]) {
    await adapter.deleteMany({ model, where });
  }
  return count;
}

/**
 * Ends the user's connections, to one client or all. A JWT access token
 * already issued keeps working until it expires, at most 5 minutes.
 */
export async function revokeGrants(
  deps: Pick<ServerDeps, "auth">,
  userId: string,
  clientId?: string,
): Promise<number> {
  return deleteGrants(
    await getCurrentAdapter((await deps.auth.$context).adapter),
    [
      { field: "userId", value: userId },
      ...(clientId === undefined
        ? []
        : [{ field: "clientId", value: clientId }]),
    ],
  );
}

/** `revokeGrants` for everything, audited when anything went. */
export async function endConnections(
  deps: Pick<ServerDeps, "auth" | "audit">,
  userId: string,
  by: "removal" | "reset" | "password" | "provider",
  actorId: string,
): Promise<void> {
  const count = await revokeGrants(deps, userId);
  if (count === 0) return;
  await deps.audit({
    type: "connector.disconnected",
    actorId,
    subjectId: userId,
    data: { by, count },
  });
}

export type Connection = {
  clientId: string;
  name: string;
  scopes: string[];
  since: string;
};

/**
 * One entry per client the user holds a live refresh token for, with the
 * earliest start and every scope granted. A connection made without
 * `offline_access` has no refresh token and ends with its access token.
 */
export async function listConnections(
  deps: Pick<ServerDeps, "auth">,
  userId: string,
): Promise<Connection[]> {
  const { adapter } = await deps.auth.$context;
  const tokens = await adapter.findMany<{
    clientId: string;
    scopes: string[];
    createdAt: Date;
  }>({
    model: "oauthRefreshToken",
    where: [{ field: "userId", value: userId }, ...live()],
    sortBy: { field: "createdAt", direction: "asc" },
  });
  const byClient = new Map<string, { scopes: Set<string>; since: Date }>();
  for (const t of tokens) {
    const seen = byClient.get(t.clientId);
    if (seen === undefined) {
      byClient.set(t.clientId, {
        scopes: new Set(t.scopes),
        since: t.createdAt,
      });
    } else {
      for (const s of t.scopes) seen.scopes.add(s);
    }
  }
  if (byClient.size === 0) return [];
  const clients = await adapter.findMany<{
    clientId: string;
    name: string | null;
  }>({
    model: "oauthClient",
    where: [{ field: "clientId", value: [...byClient.keys()], operator: "in" }],
  });
  const names = new Map(clients.map((c) => [c.clientId, c.name]));
  return [...byClient].map(([clientId, c]) => ({
    clientId,
    name: names.get(clientId) ?? clientId,
    scopes: [...c.scopes],
    since: new Date(c.since).toISOString(),
  }));
}

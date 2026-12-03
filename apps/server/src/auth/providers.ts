import { X509Certificate } from "node:crypto";
import {
  ConfigError,
  type JoinRule,
  parseSamlProvider,
  type SamlProvider,
} from "@aios/core";
import { isAPIError } from "better-auth/api";
import { endConnections } from "../connector/grants.js";
import type { ServerDeps } from "../deps.js";
import { reservedForOwner } from "./access.js";
import { endSessions } from "./end-access.js";
import type { Caller } from "./membership.js";
import { removePasskeys } from "./passkeys.js";
import {
  ownerRoute,
  type StoredProviderRow,
  samlAcsUrl,
  samlConfigOf,
  samlEntityId,
  storedRule,
} from "./sso-rules.js";

export type ProviderView = {
  id: string;
  label: string;
  kind: "oidc" | "saml";
  source: "deployment" | "stored";
  domains: string[];
  join: "auto" | "invite";
  defaultRole: "member" | "editor";
  invalid?: true;
  entityId?: string;
  ssoUrl?: string;
  certificateExpires?: string[];
  ours?: { entityId: string; acsUrl: string; metadataUrl: string };
  /** A stored SAML provider's own values, so a change can start from them. A signing certificate is public. */
  certificates?: string[];
  emailAttribute?: string;
  nameAttribute?: string;
};

export class ProviderError extends Error {
  constructor(
    readonly code:
      | "INVALID"
      | "ID_TAKEN"
      | "NOT_FOUND"
      | "IN_USE"
      | "ONLY_WAY_IN",
    readonly field?: string,
    /** ONLY_WAY_IN: how many people, never who. */
    readonly count?: number,
  ) {
    super(code);
  }
}

type Row = StoredProviderRow & { samlConfig: string | null };

/** What the plugin stores in `samlConfig`, as far as a view reads it. */
type StoredSaml = {
  entryPoint: string;
  cert: string | string[];
  idpMetadata: { entityID: string };
  mapping: { email: string; name: string };
};

const deployedIds = (deps: Pick<ServerDeps, "config">) =>
  [...deps.config.oidcProviders, ...deps.config.samlProviders].map((p) => p.id);

const adapterOf = async (deps: Pick<ServerDeps, "auth">) =>
  (await deps.auth.$context).adapter;

const rowsOf = async (deps: Pick<ServerDeps, "auth">) =>
  (await adapterOf(deps)).findMany<Row>({
    model: "ssoProvider",
    sortBy: { field: "providerId", direction: "asc" },
  });

/** A stored provider. A row with a deployment's id is not one: the deployment's wins. */
async function rowOf(deps: ServerDeps, id: string): Promise<Row> {
  if (deployedIds(deps).includes(id)) throw new ProviderError("NOT_FOUND");
  const row = await (await adapterOf(deps)).findOne<Row>({
    model: "ssoProvider",
    where: [{ field: "providerId", value: id }],
  });
  if (row === null) throw new ProviderError("NOT_FOUND");
  return row;
}

/** The provider an owner gave, checked as a deployment's is. */
function parse(input: unknown, id?: string): SamlProvider {
  try {
    return parseSamlProvider(
      id !== undefined && typeof input === "object" && input !== null
        ? { ...input, id }
        : input,
    );
  } catch (e) {
    if (e instanceof ConfigError)
      throw new ProviderError("INVALID", e.fields[0]);
    throw e;
  }
}

/** A stored row read back as the input that made it. */
function samlOf(row: Row): SamlProvider | undefined {
  const rule = storedRule(row);
  if (rule === undefined || row.samlConfig === null) return undefined;
  try {
    const c = JSON.parse(row.samlConfig) as StoredSaml;
    return {
      ...rule,
      trusted: true,
      entityId: c.idpMetadata.entityID,
      ssoUrl: c.entryPoint,
      certificates: [c.cert].flat(),
      emailAttribute: c.mapping.email,
      nameAttribute: c.mapping.name,
    };
  } catch {
    return undefined;
  }
}

function viewOf(
  deps: Pick<ServerDeps, "config">,
  p: JoinRule & Partial<Omit<SamlProvider, keyof JoinRule>>,
  kind: "oidc" | "saml",
  source: ProviderView["source"],
): ProviderView {
  const { publicUrl } = deps.config;
  const view: ProviderView = {
    id: p.id,
    label: p.label,
    kind,
    source,
    domains: p.domains,
    join: p.join,
    defaultRole: p.defaultRole,
  };
  if (kind === "oidc") return view;
  return {
    ...view,
    entityId: p.entityId,
    ssoUrl: p.ssoUrl,
    certificateExpires: (p.certificates ?? []).map((pem) =>
      new Date(new X509Certificate(pem).validTo).toISOString(),
    ),
    ours: {
      entityId: samlEntityId(publicUrl, p.id),
      acsUrl: samlAcsUrl(publicUrl, p.id),
      metadataUrl: `${publicUrl}/api/auth/sso/saml2/sp/metadata?providerId=${encodeURIComponent(p.id)}`,
    },
    ...(source === "stored" && {
      certificates: p.certificates,
      emailAttribute: p.emailAttribute,
      nameAttribute: p.nameAttribute,
    }),
  };
}

/** A row the server would not have written is shown, so the owner can remove it, but admits nobody. */
function storedView(deps: Pick<ServerDeps, "config">, row: Row): ProviderView {
  const saml = samlOf(row);
  try {
    if (saml !== undefined) return viewOf(deps, saml, "saml", "stored");
  } catch {
    // A certificate Node cannot read, which the server would not have stored.
  }
  return {
    id: row.providerId,
    label: row.label || row.providerId,
    kind: "saml",
    source: "stored",
    domains: row.domain.split(","),
    join: "invite",
    defaultRole: "member",
    invalid: true,
  };
}

export async function listProviders(deps: ServerDeps): Promise<ProviderView[]> {
  return [
    ...deps.config.oidcProviders.map((p) =>
      viewOf(deps, p, "oidc", "deployment"),
    ),
    ...deps.config.samlProviders.map((p) =>
      viewOf(deps, p, "saml", "deployment"),
    ),
    ...(await rowsOf(deps)).map((row) => storedView(deps, row)),
  ];
}

/** What the plugin stores for `p`: the rule's columns and its SAML settings. */
function columnsOf(deps: ServerDeps, p: SamlProvider) {
  // The plugin takes the issuer at the top level, and treats a changed one
  // as a change of identity.
  const { issuer: _, ...samlConfig } = samlConfigOf(deps.config.publicUrl, p);
  return {
    domain: p.domains.join(","),
    label: p.label,
    joinRule: p.join,
    defaultRole: p.defaultRole,
    samlConfig,
  };
}

export async function addProvider(
  deps: ServerDeps,
  caller: Caller,
  input: unknown,
): Promise<ProviderView> {
  const p = parse(input);
  if (deployedIds(deps).includes(p.id)) throw new ProviderError("ID_TAKEN");
  const [org] = await (await adapterOf(deps)).findMany<{ id: string }>({
    model: "organization",
    limit: 1,
  });
  if (org === undefined) throw new Error("providers: no organization");
  try {
    await deps.auth.api.registerSSOProvider({
      headers: caller.headers,
      body: {
        providerId: p.id,
        issuer: samlEntityId(deps.config.publicUrl, p.id),
        organizationId: org.id,
        ...columnsOf(deps, p),
      },
    });
  } catch (e) {
    // A reserved id, or one already stored.
    if (isAPIError(e) && e.statusCode === 422) {
      throw new ProviderError("ID_TAKEN");
    }
    throw e;
  }
  await deps.audit({
    type: "provider.added",
    actorId: caller.actor.userId,
    data: { providerId: p.id },
  });
  return viewOf(deps, p, "saml", "stored");
}

/** The input field names whose value differs. */
function changedFields(before: SamlProvider | undefined, after: SamlProvider) {
  const pairs: [string, unknown, unknown][] = [
    ["label", before?.label, after.label],
    ["domains", before?.domains, after.domains],
    ["join", before?.join, after.join],
    ["defaultRole", before?.defaultRole, after.defaultRole],
    ["entityId", before?.entityId, after.entityId],
    ["ssoUrl", before?.ssoUrl, after.ssoUrl],
    ["certificate", before?.certificates, after.certificates],
    ["emailAttribute", before?.emailAttribute, after.emailAttribute],
    ["nameAttribute", before?.nameAttribute, after.nameAttribute],
  ];
  return pairs
    .filter(([, a, b]) => JSON.stringify(a) !== JSON.stringify(b))
    .map(([name]) => name);
}

export async function changeProvider(
  deps: ServerDeps,
  caller: Caller,
  id: string,
  input: unknown,
): Promise<ProviderView> {
  const before = samlOf(await rowOf(deps, id));
  const p = parse(input, id);
  try {
    await ownerRoute.run(true, () =>
      deps.auth.api.updateSSOProvider({
        headers: caller.headers,
        body: { providerId: id, ...columnsOf(deps, p) },
      }),
    );
  } catch (e) {
    // Its entity ID or sign-in URL, while anyone is linked through it.
    if (isAPIError(e) && e.statusCode === 409 && e.body?.code === undefined) {
      throw new ProviderError("IN_USE");
    }
    throw e;
  }
  const fields = changedFields(before, p);
  if (fields.length === 0) return viewOf(deps, p, "saml", "stored");
  await deps.audit({
    type: "provider.changed",
    actorId: caller.actor.userId,
    data: {
      providerId: id,
      fields: fields.join(","),
      // Fingerprints are public; the certificates stay out of the log.
      ...(fields.includes("certificate") && {
        fingerprints: p.certificates
          .map((pem) => new X509Certificate(pem).fingerprint256)
          .join(","),
      }),
    },
  });
  return viewOf(deps, p, "saml", "stored");
}

/**
 * How many owners and administrators have no account but one through this
 * provider. No provider links them by address and a reset needs a password,
 * so its removal would leave them no way in.
 */
async function onlyWayIn(
  adapter: Awaited<ServerDeps["auth"]["$context"]>["adapter"],
  id: string,
): Promise<number> {
  const accounts = await adapter.findMany<{ userId: string }>({
    model: "account",
    where: [{ field: "providerId", value: id }],
  });
  let count = 0;
  for (const userId of new Set(accounts.map((a) => a.userId))) {
    const theirs = [{ field: "userId", value: userId }];
    const elsewhere = await adapter.count({
      model: "account",
      where: [...theirs, { field: "providerId", value: id, operator: "ne" }],
    });
    if (elsewhere > 0) continue;
    const member = await adapter.findOne<{ role: string }>({
      model: "member",
      where: theirs,
    });
    const user = await adapter.findOne<{ role: string | null }>({
      model: "user",
      where: [{ field: "id", value: userId }],
    });
    if (reservedForOwner(member?.role ?? "", user?.role)) count += 1;
  }
  return count;
}

/**
 * Closes the provider to sign-ins, signs out everyone who signed in through
 * it and ends their connections and passkeys, then deletes it, which deletes
 * their accounts through it. The caller keeps the session the request came in
 * on. A failure before the delete leaves a provider that admits nobody and
 * can be removed again.
 */
export async function removeProvider(
  deps: ServerDeps,
  caller: Caller,
  id: string,
): Promise<void> {
  await rowOf(deps, id);
  const ctx = await deps.auth.$context;
  const stranded = await onlyWayIn(ctx.adapter, id);
  if (stranded > 0) throw new ProviderError("ONLY_WAY_IN", undefined, stranded);
  // storedRule refuses a row with no join rule, so from here every sign-in
  // through it is UNKNOWN_PROVIDER, linked people's included.
  await ctx.adapter.update({
    model: "ssoProvider",
    where: [{ field: "providerId", value: id }],
    update: { joinRule: null },
  });
  const accounts = await ctx.adapter.findMany<{ userId: string }>({
    model: "account",
    where: [{ field: "providerId", value: id }],
  });
  const people = [...new Set(accounts.map((a) => a.userId))];
  const by = caller.actor.userId;
  const keep = (userId: string) =>
    userId === by ? caller.actor.sessionId : undefined;
  for (const userId of people) {
    await endSessions(ctx, userId, keep(userId));
    if (userId === by) continue;
    await endConnections(deps, userId, "provider", by);
    await removePasskeys(deps, userId, "provider", by);
  }
  await ownerRoute.run(true, () =>
    deps.auth.api.deleteSSOProvider({
      headers: caller.headers,
      body: { providerId: id },
    }),
  );
  // A listed person who signed in again another way, by password or
  // passkey, while the removal ran.
  for (const userId of people) await endSessions(ctx, userId, keep(userId));
  await deps.audit({
    type: "provider.removed",
    actorId: by,
    data: { providerId: id, accounts: people.length },
  });
}

/** Throws ConfigError when a stored provider's id is also a deploy-time one. */
export async function assertNoShadowedProviders(
  deps: Pick<ServerDeps, "auth" | "config">,
): Promise<void> {
  const deployed = deployedIds(deps);
  const shadowed = (await rowsOf(deps)).find((r) =>
    deployed.includes(r.providerId),
  );
  if (shadowed !== undefined) {
    throw new ConfigError(
      `Provider id "${shadowed.providerId}" is set by the deployment and is also stored. Rename the deployment's.`,
    );
  }
}

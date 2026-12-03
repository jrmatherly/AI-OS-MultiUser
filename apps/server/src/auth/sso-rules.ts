import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AuditSink,
  inviteRef,
  type JoinRule,
  type MigrationConfig,
  type SamlProvider,
} from "@aios/core";
import { acquireActiveSCIMUserLink } from "@better-auth/scim";
import { type SAMLConfig, sso } from "@better-auth/sso";
import type { DBTransactionAdapter } from "better-auth";
import { z } from "zod";
import { reservedForOwner } from "./access.js";
import { SCIM_CONNECTION } from "./scim.js";

type Adapter = Pick<DBTransactionAdapter, "findOne" | "findMany" | "update">;

/** Set by the owner's provider routes around the plugin's update and delete. */
export const ownerRoute = new AsyncLocalStorage<true>();

const ORG_ROLES = ["owner", "admin", "editor", "member"] as const;
type OrgRole = (typeof ORG_ROLES)[number];
const isOrgRole = (r: string): r is OrgRole => ORG_ROLES.some((o) => o === r);

/** What provisioning needs of the finished instance. */
export type SsoAuth = {
  $context: Promise<{ adapter: Adapter }>;
  api: {
    addMember(args: {
      body: {
        userId: string;
        role: OrgRole;
        organizationId: string;
        teamId?: string;
      };
    }): Promise<unknown>;
  };
};

export type SsoDeps = {
  config: MigrationConfig;
  audit: AuditSink;
  /** Called only during a sign-in, after the instance exists. */
  auth: () => SsoAuth;
};

type Invitation = {
  id: string;
  email: string;
  role: string;
  organizationId: string;
  status: string;
  expiresAt: Date;
  teamId?: string | null;
};

/** An `ssoProvider` row as an owner's route stores it. */
export type StoredProviderRow = {
  providerId: string;
  domain: string;
  label?: string | null;
  joinRule?: string | null;
  defaultRole?: string | null;
  samlConfig?: string | null;
};

/**
 * A stored row's rule, or undefined when either rule column holds anything
 * the server does not write: anyone with the database can write a row, and
 * `owner` there must not become a role.
 */
export function storedRule(row: StoredProviderRow): JoinRule | undefined {
  const { joinRule: join, defaultRole } = row;
  if (join !== "auto" && join !== "invite") return undefined;
  if (defaultRole !== "member" && defaultRole !== "editor") return undefined;
  return {
    id: row.providerId,
    label: row.label || row.providerId,
    domains: row.domain.split(","),
    join,
    defaultRole,
    // Stored providers are SAML, which only trust can vouch for.
    trusted: true,
  };
}

/** The sign-in buttons: no issuer, client or rule leaves the server. */
export async function publicProviders(deps: {
  config: MigrationConfig;
  auth: { $context: Promise<{ adapter: Pick<Adapter, "findMany"> }> };
}): Promise<{ id: string; label: string }[]> {
  const deployed = [...deps.config.oidcProviders, ...deps.config.samlProviders];
  const { adapter } = await deps.auth.$context;
  const stored = (
    await adapter.findMany<StoredProviderRow>({ model: "ssoProvider" })
  ).flatMap((row) => storedRule(row) ?? []);
  return [
    ...deployed,
    ...stored.filter((s) => !deployed.some((d) => d.id === s.id)),
  ].map(({ id, label }) => ({ id, label }));
}

/** Who we are to a SAML provider. */
export const samlEntityId = (publicUrl: string, id: string): string =>
  `${publicUrl}/saml/${id}`;

/** Where a SAML provider posts its answer. */
export const samlAcsUrl = (publicUrl: string, id: string): string =>
  `${publicUrl}/api/auth/sso/saml2/sp/acs/${id}`;

const escapeXml = (v: string) =>
  v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

/**
 * Our metadata, written out because samlify's generated one names the
 * emailAddress format and our sign-in request then asks for it. With none
 * here the request names none, and the provider's own setting decides.
 */
function spMetadataOf(publicUrl: string, id: string): string {
  return (
    `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${escapeXml(samlEntityId(publicUrl, id))}">` +
    `<SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">` +
    `<AssertionConsumerService index="0" Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${escapeXml(samlAcsUrl(publicUrl, id))}"/>` +
    `</SPSSODescriptor></EntityDescriptor>`
  );
}

/** The plugin's settings for one SAML provider. Task 8 stores what this returns. */
export function samlConfigOf(publicUrl: string, p: SamlProvider): SAMLConfig {
  // Unset, so off: identity-provider-started sign-in, single logout, signed
  // requests and encrypted assertions.
  return {
    issuer: samlEntityId(publicUrl, p.id),
    entryPoint: p.ssoUrl,
    cert: p.certificates,
    idpMetadata: { entityID: p.entityId },
    // Our metadata's WantAssertionsSigned decides; the plugin refuses a
    // config that disagrees with it.
    wantAssertionsSigned: true,
    // Where a response with no usable RelayState ends, its error included.
    callbackUrl: "/sign-in",
    spMetadata: { metadata: spMetadataOf(publicUrl, p.id) },
    mapping: { email: p.emailAttribute, name: p.nameAttribute },
  };
}

const reject = (code: string) => ({ action: "reject" as const, code });

const isBanned = (u: { banned?: boolean | null; banExpires?: Date | null }) =>
  u.banned === true &&
  (u.banExpires == null || new Date(u.banExpires).getTime() > Date.now());

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1);

/** Some providers send the claim as the string "true". */
const verified = (claims: Record<string, unknown>) =>
  claims.email_verified === true || claims.email_verified === "true";

/** Pending and unexpired, by Better Auth's clock (the real one). */
async function pendingInvitationFor(
  adapter: Adapter,
  email: string,
): Promise<Invitation | undefined> {
  const rows = await adapter.findMany<Invitation>({
    model: "invitation",
    where: [
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  return rows.find((i) => new Date(i.expiresAt) > new Date());
}

const memberOf = (adapter: Adapter, userId: string) =>
  adapter.findOne<{ id: string; role: string }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });

export function buildSso(deps: SsoDeps) {
  const { oidcProviders, samlProviders, publicUrl } = deps.config;
  const byId = new Map<string, JoinRule>(
    [...oidcProviders, ...samlProviders].map((p) => [p.id, p]),
  );
  // A deploy-time provider wins, as the plugin's own lookup does, so a stored
  // row can never be the provider SCIM is paired with.
  const ruleOf = async (adapter: Adapter, providerId: string) => {
    const deployed = byId.get(providerId);
    if (deployed !== undefined) return deployed;
    const row = await adapter.findOne<StoredProviderRow>({
      model: "ssoProvider",
      where: [{ field: "providerId", value: providerId }],
    });
    return row === null ? undefined : storedRule(row);
  };

  return sso({
    // A second layer behind the closed paths: only an owner may register.
    providersLimit: async (user) => {
      const { adapter } = await deps.auth().$context;
      const member = await memberOf(adapter, user.id);
      return member?.role.split(",").includes("owner") ? 20 : 0;
    },
    schema: {
      ssoProvider: {
        additionalFields: {
          label: { type: "string", required: false },
          joinRule: { type: "string", required: false },
          defaultRole: { type: "string", required: false },
        },
      },
    },
    guardProviderMutation: () => {
      if (ownerRoute.getStore() !== true) throw new Error("not an owner route");
    },
    defaultSSO: [
      ...oidcProviders.map((p) => ({
        providerId: p.id,
        domain: p.domains.join(","),
        oidcConfig: {
          issuer: p.issuer,
          discoveryEndpoint: `${p.issuer}/.well-known/openid-configuration`,
          clientId: p.clientId,
          clientSecret: p.clientSecret,
          pkce: true,
          scopes: ["openid", "email", "profile"],
        },
      })),
      ...samlProviders.map((p) => ({
        providerId: p.id,
        domain: p.domains.join(","),
        samlConfig: samlConfigOf(publicUrl, p),
      })),
    ],
    // Single logout stays off: enableSingleLogout is never set.
    // onDeprecated covers the redirect binding only; auth.ts checks POST.
    saml: { requireTimestamps: true, algorithms: { onDeprecated: "reject" } },
    organizationProvisioning: { disabled: true },
    provisionUserOnEveryLogin: true,

    // Runs inside Better Auth's transaction: `database` is the only adapter
    // that may be used here, since PGlite has one connection.
    resolveUser: async (input, { database }) => {
      const p = await ruleOf(database, input.providerId);
      if (p === undefined) return reject("UNKNOWN_PROVIDER");
      const email = input.providerUser.email.toLowerCase();
      // A SAML provider falls back to the NameID, which may be no address.
      if (!z.email().safeParse(email).success) return reject("EMAIL_MISSING");
      // The person: whoever this provider subject already signs in as, else
      // whoever holds the email.
      const account = await database.findOne<{ userId: string }>({
        model: "account",
        where: [
          { field: "providerId", value: input.providerId },
          { field: "accountId", value: input.accountKey.accountId },
        ],
      });
      const user = await database.findOne<{
        id: string;
        role?: string | null;
        banned?: boolean | null;
        banExpires?: Date | null;
      }>({
        model: "user",
        where:
          account === null
            ? [{ field: "email", value: email }]
            : [{ field: "id", value: account.userId }],
      });
      if (user !== null && isBanned(user)) return reject("ACCOUNT_DISABLED");
      const member = user === null ? null : await memberOf(database, user.id);
      const inDomains = p.domains.some(
        (d) => d.toLowerCase() === domainOf(email),
      );
      // SAML has no verified-email claim. For OpenID Connect the address may
      // come from UserInfo, so the ID token's flag vouches only for the
      // address the ID token itself names.
      const claims =
        input.protocol === "oidc" ? input.verifiedIdTokenClaims : {};
      const emailVerified =
        verified(claims) &&
        typeof claims.email === "string" &&
        claims.email.toLowerCase() === email;

      // With SCIM on, the paired provider admits only people the directory
      // has sent, and an owner or administrator it has not.
      if (p.id === deps.config.scim?.providerId) {
        const row =
          user === null
            ? null
            : await database.findOne<{ externalId: string | null }>({
                model: "scimUser",
                where: [
                  { field: "userId", value: user.id },
                  { field: "connectionId", value: SCIM_CONNECTION },
                ],
              });
        if (row === null) {
          if (user === null || !reservedForOwner(member?.role ?? "", user.role))
            return reject("DIRECTORY_NOT_PROVISIONED");
        } else {
          // The plugin's lookup also serializes this sign-in against a
          // concurrent deactivation.
          const active =
            row.externalId === null
              ? null
              : await acquireActiveSCIMUserLink(
                  { connectionId: SCIM_CONNECTION, externalId: row.externalId },
                  { database },
                );
          if (user === null || active?.userId !== user.id)
            return reject("ACCOUNT_DISABLED");
          if (account !== null) return { action: "continue" };
          // Found by address. The directory vouches for them whatever accounts
          // they hold, but never for an owner or administrator, nor over this
          // provider's account under another NameID.
          if (reservedForOwner(member?.role ?? "", user.role))
            return reject("ACCOUNT_EXISTS");
          const own = await database.findOne({
            model: "account",
            where: [
              { field: "userId", value: user.id },
              { field: "providerId", value: p.id },
            ],
          });
          if (own !== null) return reject("ACCOUNT_EXISTS");
          // Trust covers the provider's domains only: elsewhere the provider
          // must have verified the address it sends.
          if (!inDomains && !emailVerified) return reject("DOMAIN_NOT_ALLOWED");
          return { action: "link", userId: user.id, profile: "preserve" };
        }
      }

      // A trusted SAML provider vouches for every address on its domains.
      const vouched = input.protocol === "saml" || emailVerified;
      // An account this provider and subject did not make. Only a password
      // account, or a person with no account at all, may be taken over, and
      // only by a trusted provider that owns the domain and vouches for the
      // address: an account another provider made stays that provider's. An
      // owner or administrator with no account is never matched by address.
      const link = user !== null && account === null;
      if (link) {
        const accounts = await database.findMany<{ providerId: string }>({
          model: "account",
          where: [{ field: "userId", value: user.id }],
        });
        const claimable =
          accounts.length === 0
            ? !(member?.role.split(",") ?? []).some(
                (r) => r === "owner" || r === "admin",
              )
            : accounts.some((a) => a.providerId === "credential");
        if (!(p.trusted && inDomains && vouched && claimable)) {
          return reject("ACCOUNT_EXISTS");
        }
      }

      if (member === null) {
        if (
          p.join === "invite" &&
          (await pendingInvitationFor(database, email)) === undefined
        ) {
          return reject("INVITATION_REQUIRED");
        }
        // Claiming an invitation needs an address the provider owns or
        // verified: trust alone would let it claim any invitation, admin
        // included. An auto-join address must be on its domains.
        if (p.join === "invite" ? !inDomains && !emailVerified : !inDomains)
          return reject("DOMAIN_NOT_ALLOWED");
        // Joining claims the address, so only a provider trusted with it, or
        // one that verified it, may.
        if (!p.trusted && !emailVerified) return reject("EMAIL_NOT_VERIFIED");
      }
      return link
        ? { action: "link", userId: user.id, profile: "preserve" }
        : { action: "continue" };
    },

    // After the transaction, with a session already made. resolveUser has
    // refused everyone this cannot admit.
    provisionUser: async ({ user, provider }) => {
      const auth = deps.auth();
      const { adapter } = await auth.$context;
      const p = await ruleOf(adapter, provider.providerId);
      if (p === undefined) return;
      if ((await memberOf(adapter, user.id)) !== null) return;
      const [org] = await adapter.findMany<{ id: string }>({
        model: "organization",
        limit: 1,
      });
      if (org === undefined) throw new Error("sso: no organization");

      if (p.join === "auto") {
        await auth.api.addMember({
          body: {
            userId: user.id,
            role: p.defaultRole,
            organizationId: org.id,
          },
        });
        return;
      }

      const invitation = await pendingInvitationFor(
        adapter,
        user.email.toLowerCase(),
      );
      if (invitation === undefined) throw new Error("sso: no invitation");
      const { role } = invitation;
      if (!isOrgRole(role)) throw new Error("sso: unexpected invitation role");
      // Claimed first, so a concurrent sign-in cannot spend it twice.
      const claimed = await adapter.update<Invitation>({
        model: "invitation",
        where: [
          { field: "id", value: invitation.id },
          { field: "status", value: "pending" },
        ],
        update: { status: "accepted" },
      });
      if (claimed === null) throw new Error("sso: invitation already used");
      try {
        await auth.api.addMember({
          body: {
            userId: user.id,
            role,
            organizationId: invitation.organizationId,
            ...(invitation.teamId ? { teamId: invitation.teamId } : {}),
          },
        });
      } catch (e) {
        await adapter.update({
          model: "invitation",
          where: [
            { field: "id", value: invitation.id },
            { field: "status", value: "accepted" },
          ],
          update: { status: "pending" },
        });
        throw e;
      }
      // The record acceptInviteWithPassword writes.
      await deps.audit({
        type: "invite.accepted",
        actorId: user.id,
        subjectId: inviteRef(invitation.id),
        data: invitation.teamId
          ? { teamId: invitation.teamId, role: invitation.role }
          : { role: invitation.role },
      });
    },
  });
}

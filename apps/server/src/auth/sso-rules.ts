import {
  type AuditSink,
  inviteRef,
  type MigrationConfig,
  type OidcProvider,
} from "@aios/core";
import { sso } from "@better-auth/sso";
import type { BetterAuthPlugin, DBTransactionAdapter } from "better-auth";

type Adapter = Pick<DBTransactionAdapter, "findOne" | "findMany" | "update">;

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

/** The sign-in buttons: no issuer, client or rule leaves the server. */
export function publicProviders(
  config: MigrationConfig,
): { id: string; label: string }[] {
  return config.oidcProviders.map(({ id, label }) => ({ id, label }));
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
  adapter.findOne<{ id: string }>({
    model: "member",
    where: [{ field: "userId", value: userId }],
  });

export function buildSso(deps: SsoDeps): BetterAuthPlugin {
  const byId = new Map<string, OidcProvider>(
    deps.config.oidcProviders.map((p) => [p.id, p]),
  );

  return sso({
    providersLimit: 0,
    defaultSSO: deps.config.oidcProviders.map((p) => ({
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
    organizationProvisioning: { disabled: true },
    provisionUserOnEveryLogin: true,

    // Runs inside Better Auth's transaction: `database` is the only adapter
    // that may be used here, since PGlite has one connection.
    resolveUser: async (input, { database }) => {
      const p = byId.get(input.providerId);
      if (p === undefined || input.protocol !== "oidc") {
        return reject("UNKNOWN_PROVIDER");
      }
      const email = input.providerUser.email.toLowerCase();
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

      const inDomains = p.domains.some(
        (d) => d.toLowerCase() === domainOf(email),
      );
      // The address may come from UserInfo, so the ID token's flag vouches
      // only for the address the ID token itself names.
      const idEmail = input.verifiedIdTokenClaims.email;
      const emailVerified =
        verified(input.verifiedIdTokenClaims) &&
        typeof idEmail === "string" &&
        idEmail.toLowerCase() === email;
      // An account this provider and subject did not make. Only a password
      // account may be taken over, and only by a provider that owns the domain
      // and vouches for the address: an account another provider made stays
      // that provider's.
      const link = user !== null && account === null;
      if (
        link &&
        !(
          p.trusted &&
          inDomains &&
          emailVerified &&
          (await database.findOne({
            model: "account",
            where: [
              { field: "userId", value: user.id },
              { field: "providerId", value: "credential" },
            ],
          })) !== null
        )
      ) {
        return reject("ACCOUNT_EXISTS");
      }

      const member = user === null ? null : await memberOf(database, user.id);
      if (member === null) {
        if (
          p.join === "invite" &&
          (await pendingInvitationFor(database, email)) === undefined
        ) {
          return reject("INVITATION_REQUIRED");
        }
        // An invited address may be on any domain; an auto-join one may not.
        if (p.join === "auto" && !inDomains)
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
      const p = byId.get(provider.providerId);
      if (p === undefined) return;
      const auth = deps.auth();
      const { adapter } = await auth.$context;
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

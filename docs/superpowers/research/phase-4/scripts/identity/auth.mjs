// Throwaway prototype: Better Auth 1.7.28 on PGlite, schema "auth".
import { readFileSync } from "node:fs";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { organization, admin } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements as orgDefaults, ownerAc, adminAc as orgAdminAc, memberAc } from "better-auth/plugins/organization/access";
import { defaultStatements as adminDefaults } from "better-auth/plugins/admin/access";
import { sso } from "@better-auth/sso";
import { PGliteDialect } from "kysely";

// VAR or VAR_FILE (mounted secret). Both set = error.
export function env(name, fallback) {
  const v = process.env[name], f = process.env[`${name}_FILE`];
  if (v != null && f != null) throw new Error(`${name} and ${name}_FILE both set`);
  if (f != null) return readFileSync(f, "utf8").trim();
  return v ?? fallback;
}

export const events = []; // stand-in for audit log + "drop the key" bus
const emit = (type, data) => events.push({ type, ...data });

// ---- access control: org-scoped roles (organization plugin)
const orgStatements = { ...orgDefaults, notes: ["read", "write-org"], skill: ["approve"] };
const orgAc = createAccessControl(orgStatements);
export const orgRoles = {
  owner: orgAc.newRole({ ...ownerAc.statements, notes: ["read", "write-org"], skill: ["approve"] }),
  admin: orgAc.newRole({ ...orgAdminAc.statements, notes: ["read", "write-org"] }),
  editor: orgAc.newRole({ ...memberAc.statements, notes: ["read", "write-org"] }), // "organization editor"
  member: orgAc.newRole({ ...memberAc.statements, notes: ["read"] }),
};

// ---- access control: user-scoped roles (admin plugin), impersonation omitted
const adminAc = createAccessControl(adminDefaults);
export const adminRoles = {
  admin: adminAc.newRole({
    user: ["create", "list", "set-role", "ban", "delete", "set-password", "get", "update"], // no impersonate*
    session: ["list", "revoke", "delete"],
  }),
  user: adminAc.newRole({ user: [], session: [] }),
};

export const state = { bootstrapped: false }; // real code: row in app schema, set in a transaction

export function makeAuth(database) {
  const providers = JSON.parse(env("AUTH_OIDC_PROVIDERS", "[]"));
  return betterAuth({
    baseURL: env("PUBLIC_URL"),
    secret: env("BETTER_AUTH_SECRET"),
    trustedOrigins: [env("PUBLIC_URL"), ...providers.map((p) => new URL(p.issuer).origin)],
    database: { dialect: new PGliteDialect({ pglite: database }), type: "postgres", schemaName: "auth", transaction: true },
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, revokeSessionsOnPasswordReset: true },
    user: { additionalFields: { mustChangePassword: { type: "boolean", defaultValue: false, input: false } } },
    session: { cookieCache: { enabled: true, maxAge: 300 } },
    account: { accountLinking: { enabled: true, trustedProviders: [] } },
    disabledPaths: ["/admin/impersonate-user", "/admin/stop-impersonating"],
    databaseHooks: {
      session: { delete: { after: async (s) => emit("session.deleted", { userId: s.userId, id: s.id }) } },
      user: { update: { after: async (u) => emit("user.updated", { userId: u.id, banned: u.banned }) } },
      account: { update: { after: async (a) => emit("account.updated", { userId: a.userId, providerId: a.providerId }) } },
    },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (["/change-password", "/reset-password", "/admin/set-user-password"].includes(ctx.path))
          emit("password.changed", { path: ctx.path });
      }),
    },
    plugins: [
      organization({
        ac: orgAc, roles: orgRoles,
        teams: { enabled: true },
        allowUserToCreateOrganization: async () => !state.bootstrapped,
        organizationLimit: 1,
        disableOrganizationDeletion: true,
        invitationExpiresIn: 60 * 60 * 24 * 7,
        organizationHooks: {
          afterRemoveMember: async ({ member }) => emit("member.removed", { userId: member.userId }),
          afterAcceptInvitation: async ({ member }) => emit("invitation.accepted", { userId: member.userId }),
        },
      }),
      admin({ ac: adminAc, roles: adminRoles, defaultRole: "user", adminRoles: ["admin"] }),
      sso({
        providersLimit: 0,
        defaultSSO: providers.map((p) => ({
          providerId: p.id,
          domain: p.domains.join(","),
          oidcConfig: {
            issuer: p.issuer, discoveryEndpoint: `${p.issuer}/.well-known/openid-configuration`,
            clientId: p.clientId, clientSecret: p.clientSecret, pkce: true, scopes: ["openid", "email", "profile"],
          },
        })),
        resolveUser: async (input, context) => {
          const p = providers.find((x) => x.id === input.providerId);
          if (p?.join !== "invite") return { action: "continue" };
          const email = input.providerUser.email?.toLowerCase();
          const inv = await context.database.findOne({ model: "invitation", where: [{ field: "email", value: email }, { field: "status", value: "pending" }] });
          const member = await context.database.findOne({ model: "user", where: [{ field: "email", value: email }] });
          if (!inv && !member) return { action: "reject", code: "INVITATION_REQUIRED", message: "Ask an administrator for an invitation" };
          return { action: "continue" };
        },
        provisionUserOnEveryLogin: true,
        provisionUser: async ({ user, provider }) => {
          const p = providers.find((x) => x.id === provider.providerId);
          emit("sso.provision", { userId: user.id, providerId: provider.providerId, join: p?.join });
          if (p?.join === "auto" && globalThis.__orgId) {
            const ctx = await globalThis.__auth.$context;
            const existing = await ctx.adapter.findOne({ model: "member", where: [{ field: "userId", value: user.id }] });
            if (!existing) await globalThis.__auth.api.addMember({ body: { userId: user.id, role: p.defaultRole ?? "member", organizationId: globalThis.__orgId } });
          }
          if (p?.join === "invite") {
            const ctx = await globalThis.__auth.$context;
            const inv = await ctx.adapter.findOne({ model: "invitation", where: [{ field: "email", value: user.email.toLowerCase() }, { field: "status", value: "pending" }] });
            if (inv) {
              await globalThis.__auth.api.addMember({ body: { userId: user.id, role: inv.role, organizationId: inv.organizationId } });
              await ctx.adapter.update({ model: "invitation", where: [{ field: "id", value: inv.id }], update: { status: "accepted" } });
            }
          }
        },
      }),
    ],
  });
}

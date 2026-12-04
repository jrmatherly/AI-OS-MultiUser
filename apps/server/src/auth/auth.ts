import {
  ConfigError,
  type Db,
  isLocalhost,
  type KeyBus,
  type MigrationConfig,
  sql,
  withSystem,
} from "@aios/core";
import { DESKTOP_ORIGIN } from "@aios/core/desktop";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { electron } from "@better-auth/electron";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { betterAuth, getCurrentAdapter } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
} from "better-auth/api";
import { stripAccessTokenAuthorizationScheme } from "better-auth/oauth2";
import { admin } from "better-auth/plugins/admin";
import { jwt } from "better-auth/plugins/jwt";
import { organization } from "better-auth/plugins/organization";
import { z } from "zod";
import { isListedClientUrl } from "../connector/clients.js";
import { endConnections, storedToken } from "../connector/grants.js";
import { MCP_RESOURCE, SCOPES } from "../connector/resource.js";
import { standingOf } from "../connector/standing.js";
import {
  adminAc,
  adminRoles,
  orgAc,
  orgRoles,
  reservedForOwner,
} from "./access.js";
import {
  ACCOUNT,
  createAttemptLimits,
  DEVICE,
  DEVICE_COOKIE,
  DEVICE_TTL_SECONDS,
  RESET,
  type Rule,
} from "./attempt-limits.js";
import type { Mailer } from "./mail.js";
import { PASSKEY_PATHS, passkeyOptions, removePasskeys } from "./passkeys.js";
import { samlResponseAllowed } from "./saml-algorithms.js";
import { buildScim } from "./scim.js";
import { buildSso, type SsoAuth, samlAcsUrl } from "./sso-rules.js";

export type AuditSink = (event: {
  type: string;
  actorId?: string;
  subjectId?: string;
  data?: Record<string, unknown>;
}) => Promise<void>;

/**
 * Endpoints that change a user's password, email or standing. The user's keys
 * go with them. `/change-email` and `/delete-user` are off by default; they are
 * listed so that turning one on cannot skip the drop. A handler that returns a
 * Response, or redirects, never reaches the drop, so a path that does is not covered.
 */
const USER_CHANGES = new Set([
  "/change-password",
  "/reset-password",
  "/change-email",
  "/delete-user",
  "/admin/set-user-password",
  "/admin/update-user",
  "/admin/remove-user",
  "/admin/ban-user",
]);

const ROLE_CHANGE = "/organization/update-member-role";

/** The approval page's route, the only one that hands the desktop app a code. */
const DESKTOP_APPROVE = "/electron/transfer-user";
const DESKTOP_EXCHANGE = "/electron/token";
const DESKTOP_PATHS = [
  DESKTOP_APPROVE,
  DESKTOP_EXCHANGE,
  "/electron/init-oauth-proxy",
];
// The plugin issues a code after any sign-in that carries one of these.
const DESKTOP_CLIENT_ID = "electron";
// The names the plugin reads (no cookiePrefix is set here). getCookie treats
// an empty value as absent: every sign-in answers with this cookie cleared.
const TRANSFER_COOKIES = [
  "better-auth.transfer_token",
  "__Secure-better-auth.transfer_token",
];
// Defence in depth: Better Auth refuses an untrusted scheme itself, but skips that check under tests, so this is the one the suite sees.
const REDIRECT_FIELDS = [
  "callbackURL",
  "redirectTo",
  "errorCallbackURL",
  "newUserCallbackURL",
];

/**
 * Holds the RelayState of the SAML sign-in this browser started, so an answer
 * posted by another browser (login CSRF) is refused. SameSite=None, because
 * the provider's post is cross-site, so it must be Secure.
 */
const SAML_START_COOKIE = "aios.saml_start";

/** Authorize refusals Better Auth sends to its error page, which the sign-in page explains instead. */
const CLIENT_REFUSALS = new Set([
  "client_disabled",
  "invalid_redirect",
  "invalid_client",
]);

/** The endpoints that check a password over HTTP, and the answer each gives a wrong one. */
// /delete-user checks one too, and is off (deleteUser is not enabled): add it here before turning it on.
// The passkey paths check no password.
const WRONG_PASSWORD: Record<string, () => APIError> = {
  "/sign-in/email": () =>
    APIError.from("UNAUTHORIZED", {
      code: "INVALID_EMAIL_OR_PASSWORD",
      message: "Invalid email or password",
    }),
  "/change-password": () =>
    APIError.from("BAD_REQUEST", {
      code: "INVALID_PASSWORD",
      message: "Invalid password",
    }),
};

/**
 * The audit event for a successful team or role change, or undefined. The
 * endpoint checked the caller and the body before it succeeded.
 */
function orgChange(
  ctx: { path?: string; body?: Record<string, unknown> },
  returned: object,
): Parameters<AuditSink>[0] | undefined {
  switch (ctx.path) {
    case "/organization/add-team-member": {
      const { teamId, userId } = returned as { teamId: string; userId: string };
      return { type: "team.member-added", subjectId: userId, data: { teamId } };
    }
    case "/organization/remove-team-member":
      return {
        type: "team.member-removed",
        subjectId: String(ctx.body?.userId),
        data: { teamId: String(ctx.body?.teamId) },
      };
    case ROLE_CHANGE: {
      const { userId, role } = returned as { userId: string; role: string };
      const oldRole = (ctx as { previousRole?: string }).previousRole;
      return {
        type: "member.role-changed",
        subjectId: userId,
        data: { oldRole, newRole: role },
      };
    }
  }
  return undefined;
}

/**
 * The audit event for a connector's first token or its own revoke, or
 * undefined. A refresh is not recorded: with five-minute tokens it would add a
 * row per connected client every five minutes.
 */
export async function connectorEvent(
  path: string,
  body: Record<string, unknown> | undefined,
  returned: unknown,
  adapter: Awaited<ReturnType<typeof getCurrentAdapter>>,
): Promise<Parameters<AuditSink>[0] | undefined> {
  const clientId = body?.client_id;
  if (isAPIError(returned) || typeof clientId !== "string") return undefined;
  // The provider strips a "Bearer " or "DPoP " prefix before its lookup.
  const stored = async (model: string, token: unknown) =>
    typeof token === "string"
      ? adapter.findOne<{
          userId: string;
          clientId?: string;
          revoked?: Date | null;
        }>({
          model,
          where: [
            {
              field: "token",
              value: storedToken(stripAccessTokenAuthorizationScheme(token)),
            },
          ],
        })
      : null;
  if (path === "/oauth2/token") {
    if (body?.grant_type !== "authorization_code") return undefined;
    const token = (returned as { access_token?: unknown }).access_token;
    if (typeof token !== "string") return undefined;
    // A JWT names its user; an opaque token, issued without a resource, is a row.
    const [, payload] = token.split(".");
    const actorId =
      payload === undefined
        ? (await stored("oauthAccessToken", token))?.userId
        : (
            JSON.parse(Buffer.from(payload, "base64url").toString()) as {
              sub?: string;
            }
          ).sub;
    return { type: "connector.connected", actorId, data: { client: clientId } };
  }
  // Revoke answers 200 when a client presents another's token and nothing is
  // revoked, so the row says whether the token went.
  const row = await stored("oauthRefreshToken", body?.token);
  // Another client's revoke can land after the owner's revoked the row.
  if (row?.revoked == null || row.clientId !== clientId) return undefined;
  return {
    type: "connector.disconnected",
    subjectId: row.userId,
    data: { client: clientId, by: "client" },
  };
}

/**
 * Better Auth's server-side user creation does not enforce the minimum, and
 * enforces the maximum only inside its own call. Callers check both up front,
 * so a refusal never follows a step that spent something (a bootstrap token,
 * an invitation).
 */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

// Better Auth's defaults are 100 each, which would stop an organization at 100
// people or 100 open invitations.
export const MEMBERSHIP_LIMIT = 100_000;
export const INVITATION_LIMIT = 1_000;
/** A findMany with no limit returns at most this; Better Auth's default is 100. */
export const FIND_MANY_LIMIT = 100_000;

/** How a session began, for the sign-in audit: no token, no email. */
function signInMethod(
  path: string | undefined,
  params: Record<string, unknown> | undefined,
): Record<string, string> {
  if (path === "/sign-in/email") return { method: "password" };
  // A password change replaces the caller's session, which is recorded as a sign-in.
  if (path === "/change-password") return { method: "password change" };
  if (path === DESKTOP_EXCHANGE) return { method: "desktop" };
  if (path === "/passkey/verify-authentication") return { method: "passkey" };
  if (
    path?.startsWith("/sso/callback") ||
    path?.startsWith("/sso/saml2/sp/acs")
  ) {
    const providerId = params?.providerId;
    return typeof providerId === "string"
      ? { method: "sso", providerId }
      : { method: "sso" };
  }
  return { method: path ?? "server" };
}

export async function bootstrapDone(db: Db): Promise<boolean> {
  const r = await withSystem(db, (trx) =>
    sql<{ done: boolean }>`
      select completed_at is not null as done from app.bootstrap_state where id = 1`.execute(
      trx,
    ),
  );
  return r.rows[0]?.done === true;
}

/** `<version>:<secret>` entries, comma-separated, current first. */
function parseSecrets(raw: string): { version: number; value: string }[] {
  return raw.split(",").map((entry) => {
    const colon = entry.indexOf(":");
    if (colon < 1) {
      throw new ConfigError(
        "BETTER_AUTH_SECRETS entries must be <version>:<secret>",
      );
    }
    return {
      version: Number(entry.slice(0, colon)),
      value: entry.slice(colon + 1).trim(),
    };
  });
}

export function createAuth(deps: {
  config: MigrationConfig;
  db: Db;
  keyBus: KeyBus;
  audit: AuditSink;
  mail?: Mailer;
  log?: (line: string) => void;
  /** The attempt counters' clock. Better Auth itself uses the real one. */
  now?: () => number;
  /** Fetches client metadata documents. Tests replace the network. */
  fetchClientMetadata?: ClientMetadataResourceFetch;
  /** Called with the subject's id after a team removal or a role change is audited. */
  onAccessChange: (userId: string) => void;
}) {
  const { config, db, keyBus, mail, log } = deps;
  const secrets = parseSecrets(config.authSecrets);
  const secureCookies = !isLocalhost(config.publicUrl);
  const limits = createAttemptLimits({
    db,
    secret: secrets[0]?.value ?? "",
    now: deps.now ?? Date.now,
  });
  const desktopOrigins: Record<string, string> = {
    [DESKTOP_APPROVE]: new URL(config.publicUrl).origin,
    [DESKTOP_EXCHANGE]: DESKTOP_ORIGIN,
  };
  const samlStart = {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: new URL(samlAcsUrl(config.publicUrl, "")).pathname,
  } as const;
  /** Reset requests over their limit: the endpoint answers as usual and sends no mail. */
  const throttledResets = new WeakSet<Request>();
  // Called only during a request, after the instance exists.
  const self = (): {
    $context: Promise<{
      internalAdapter: {
        updateUser(id: string, data: Record<string, unknown>): Promise<unknown>;
      };
    }>;
  } => auth;
  /** A password the user chose ends the hold that a reset or bootstrap set. */
  const passwordChosen = async (userId: string) => {
    await (await self().$context).internalAdapter.updateUser(userId, {
      mustChangePassword: false,
    });
  };
  const passkeys = passkey(passkeyOptions(config));
  // Its endpoints' types name @simplewebauthn/server, which this package does
  // not depend on, so createAuth's type could not be declared. Nothing here
  // calls them through auth.api.
  const passkeyPlugin = {
    ...passkeys,
    endpoints: passkeys.endpoints as Record<never, never>,
  };
  const auth = betterAuth({
    // Its messages only: an argument can be an error carrying database text or
    // a value. A message is quoted, so a request value in it with a newline
    // cannot forge a second line.
    ...(log && {
      logger: {
        log: (level, message: unknown, ...args) =>
          log(
            `better-auth ${level}: ${
              typeof message === "string"
                ? JSON.stringify(message)
                : (message?.constructor?.name ?? typeof message)
            }${args
              .filter((a) => a instanceof Error)
              .map((a) => ` (${a.name})`)
              .join("")}`,
          ),
      },
    }),
    baseURL: config.publicUrl,
    secrets,
    trustedOrigins: [
      config.publicUrl,
      ...config.oidcProviders.map((p) => new URL(p.issuer).origin),
    ],
    database: {
      dialect: db.authDialect,
      type: "postgres",
      schemaName: "auth",
      transaction: true,
    },
    emailAndPassword: {
      enabled: config.passwordLogin,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      revokeSessionsOnPasswordReset: true,
      // Without a mailer, /request-password-reset answers RESET_PASSWORD_DISABLED.
      ...(mail && {
        sendResetPassword: async ({ user, url }, request) => {
          if (request !== undefined && throttledResets.has(request)) return;
          await mail.send({
            to: user.email,
            subject: "Reset your password",
            text: `Open this link to choose a new password:\n\n${url}\n\nIt expires in one hour.`,
          });
        },
        // The after-hook cannot name the user on /reset-password.
        onPasswordReset: async ({ user }) => {
          // The person has shown they hold the mailbox, so strangers' failed
          // guesses no longer keep them out with the new password.
          await limits.clear(ACCOUNT, limits.emailHash(user.email));
          keyBus.dropUser(user.id);
          // Whoever knew the old password may have connected an app with it.
          // Before passwordChosen, so a failure there leaves no connection alive.
          await endConnections(
            { auth, audit: deps.audit },
            user.id,
            "password",
            user.id,
          );
          await removePasskeys(
            { auth, audit: deps.audit },
            user.id,
            "password",
            user.id,
          );
          await passwordChosen(user.id);
        },
      }),
    },
    user: {
      additionalFields: {
        mustChangePassword: {
          type: "boolean",
          defaultValue: false,
          input: false,
        },
        // An administrator removed their passkeys; the app tells them until they add one.
        passkeysRemoved: {
          type: "boolean",
          defaultValue: false,
          input: false,
        },
      },
    },
    // Single sign-on stores the provider's access, refresh and id tokens. This
    // encrypts the first two; the id token stays in plain text. Nothing here
    // reads them back.
    account: { encryptOAuthTokens: true },
    session: {
      expiresIn: 604800,
      updateAge: 86400,
      cookieCache: { enabled: true, maxAge: 60 },
      // Adding a passkey needs a sign-in from the last 10 minutes.
      freshAge: 600,
    },
    // Keyed by address, which behind the bundled proxy can be one for every
    // client, so only a flood ceiling here. The hooks limit per account.
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 10, max: 30 },
        // Checks no password, and three starts would otherwise block everyone's.
        "/sign-in/sso": { window: 10, max: 30 },
        "/change-password": { window: 10, max: 30 },
        "/request-password-reset": { window: 60, max: 30 },
        [DESKTOP_EXCHANGE]: { window: 60, max: 60 },
        [DESKTOP_APPROVE]: { window: 60, max: 60 },
        // A directory's initial sync is one address. Two stars, since one
        // stops at a "/" and would leave /scim/v2/Users/<id> at the default.
        "/scim/v2/**": { window: 10, max: 1000 },
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: [config.clientIpHeader],
        // Left out when empty, so a server with none behaves as before.
        ...(config.clientIpTrustedProxies.length > 0 && {
          trustedProxies: config.clientIpTrustedProxies,
        }),
      },
      useSecureCookies: secureCookies,
      // Otherwise listing teams or pending invitations stops at 100 rows, and
      // removeTeam leaves a removed team on the 101st invitation.
      database: { defaultFindManyLimit: FIND_MANY_LIMIT },
      // Mail goes out without being awaited, so its time cannot tell whether an
      // account exists. Better Auth logs a failed send.
      backgroundTasks: {
        handler: (p) => {
          p.catch(() => {});
        },
      },
    },
    // Closed over HTTP only: auth.api calls still reach them. The wrappers in
    // invites.ts and membership.ts replace invite-member, remove-member,
    // set-user-password and remove-user with their checks and audit, and
    // acceptInviteWithPassword and single sign-on replace accepting. No
    // /admin/* path stays open: the global admin role, which the bootstrap
    // owner keeps after a demotion, must not change, ban, unban, create, sign
    // out or list accounts outside those wrappers. Deleting a team would leave
    // its notes readable by nobody. The two organization reads would show any
    // member every invitation. Leaving goes through removal, which bans, so
    // the leaver's personal notes stay within an administrator's purge.
    // verify-password answers whether a password is right, outside the
    // per-account limit, and nothing here uses it. send-verification-email
    // mails an unverified account on anyone's request, limited only per
    // address, and nothing here calls it: an invitation verifies the address.
    // /token would hand any session a JWT; connector tokens come from /oauth2/token.
    // The desktop app signs in through the approval page only, never through
    // the plugin's own social sign-in.
    // Clients come only from listed metadata documents and
    // AUTH_OAUTH_CLIENTS: any member could
    // otherwise create one with a name of their choosing and show it on the
    // consent page. Consents are never kept, and nothing here reads tokens
    // back through introspect, userinfo or end-session.
    disabledPaths: [
      "/token",
      "/oauth2/create-client",
      "/oauth2/update-client",
      "/oauth2/delete-client",
      "/oauth2/client/rotate-secret",
      "/oauth2/get-client",
      "/oauth2/get-clients",
      "/oauth2/get-consents",
      "/oauth2/get-consent",
      "/oauth2/update-consent",
      "/oauth2/delete-consent",
      "/oauth2/introspect",
      "/oauth2/userinfo",
      "/oauth2/end-session",
      "/oauth2/end-session/confirm",
      "/verify-password",
      "/send-verification-email",
      "/admin/impersonate-user",
      "/admin/stop-impersonating",
      "/admin/set-user-password",
      "/admin/remove-user",
      "/admin/set-role",
      "/admin/update-user",
      "/admin/create-user",
      "/admin/ban-user",
      "/admin/unban-user",
      "/admin/revoke-user-session",
      "/admin/revoke-user-sessions",
      "/admin/list-users",
      "/admin/get-user",
      "/admin/list-user-sessions",
      "/organization/invite-member",
      "/organization/remove-member",
      "/organization/remove-team",
      "/organization/list-invitations",
      "/organization/get-full-organization",
      "/organization/accept-invitation",
      "/organization/reject-invitation",
      "/organization/leave",
      // Providers are added, changed and removed through the owner's routes.
      "/sso/register",
      "/sso/providers",
      "/sso/get-provider",
      "/sso/update-provider",
      "/sso/delete-provider",
      "/sso/request-domain-verification",
      "/sso/verify-domain",
      ...(config.desktopSignIn
        ? ["/electron/init-oauth-proxy"]
        : DESKTOP_PATHS),
      ...(config.passkeys ? [] : PASSKEY_PATHS),
    ],
    databaseHooks: {
      session: {
        create: {
          // So hasPermission works without an organizationId. Every session
          // gets it, members or not, so it is no proof of membership: that is
          // always read from the member row.
          before: async (session, ctx) => {
            if (ctx === null) return;
            // The current adapter, because a session can be created inside
            // Better Auth's transaction, and PGlite has one connection.
            const adapter = await getCurrentAdapter(ctx.context.adapter);
            const [org] = await adapter.findMany<{ id: string }>({
              model: "organization",
              sortBy: { field: "createdAt", direction: "asc" },
              limit: 1,
            });
            if (org === undefined) return;
            return { data: { ...session, activeOrganizationId: org.id } };
          },
          // After commit. Single sign-on makes the session before provisionUser,
          // so a sign-in that provisioning then refuses is still recorded.
          after: async (session, ctx) => {
            await deps.audit({
              type: "sign-in",
              actorId: session.userId,
              data: signInMethod(ctx?.path, ctx?.params),
            });
          },
        },
        delete: {
          after: async (session) => keyBus.dropSession(session.id),
        },
      },
      verification: {
        create: {
          // A reset makes a password where none was, so a person who signs in
          // only through a provider, or whom the directory pushed, gets no
          // link. The endpoint then answers as for an unknown address.
          before: async (verification, ctx) => {
            if (!verification.identifier.startsWith("reset-password:")) return;
            if (ctx === null) return false;
            const adapter = await getCurrentAdapter(ctx.context.adapter);
            const password = await adapter.findOne({
              model: "account",
              where: [
                { field: "userId", value: verification.value },
                { field: "providerId", value: "credential" },
              ],
            });
            if (password === null) return false;
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // By exclusion, so a sign-in method added later cannot reach a code
        // without the approval page. Only over HTTP for the cookie: the
        // session gate passes the browser's cookies to getSession.
        if (
          ctx.path !== DESKTOP_APPROVE &&
          ctx.path !== DESKTOP_EXCHANGE &&
          ([ctx.query?.client_id].flat().includes(DESKTOP_CLIENT_ID) ||
            (ctx.request !== undefined &&
              TRANSFER_COOKIES.some((name) => ctx.getCookie(name))))
        ) {
          throw APIError.from("BAD_REQUEST", {
            code: "DESKTOP_APPROVAL_REQUIRED",
            message: "Approve the desktop app from the approval page",
          });
        }
        // A GET carries no answer: the plugin only redirects it.
        if (
          ctx.path.startsWith("/sso/saml2/sp/acs") &&
          !(
            ctx.request?.method === "GET" &&
            ctx.body?.SAMLResponse === undefined
          )
        ) {
          // The plugin's RelayState is one use but bound to no browser. With
          // none, the sign-in did not start here.
          const relayState = ctx.body?.RelayState;
          const started = await ctx.getSignedCookie(
            SAML_START_COOKIE,
            ctx.context.secret,
          );
          if (typeof relayState !== "string" || relayState === "") {
            throw ctx.redirect(
              `${config.publicUrl}/sign-in?error=unsolicited_response`,
            );
          }
          if (started !== relayState) {
            throw ctx.redirect(
              `${config.publicUrl}/sign-in?error=saml_other_browser`,
            );
          }
          // The plugin checks algorithms only against a redirect binding's
          // SigAlg, so a SHA-1 answer by POST would pass. Delete when it
          // passes samlify's allowedSignatureAlgorithms.
          if (!samlResponseAllowed(ctx.body?.SAMLResponse)) {
            throw ctx.redirect(`${config.publicUrl}/sign-in?error=saml_error`);
          }
        }
        for (const field of REDIRECT_FIELDS) {
          for (const value of [ctx.body?.[field], ctx.query?.[field]]) {
            if (typeof value === "string" && /^aios:/i.test(value)) {
              throw APIError.from("FORBIDDEN", {
                code: "INVALID_CALLBACK_URL",
                message: `Invalid ${field}`,
              });
            }
          }
        }
        // Better Auth checks Origin only with a cookie, which the app's
        // exchange lacks, and would let a trusted provider origin approve.
        const ownOrigin = desktopOrigins[ctx.path];
        if (
          ownOrigin !== undefined &&
          ctx.request !== undefined &&
          ctx.request.headers.get("origin") !== ownOrigin
        ) {
          throw APIError.from("FORBIDDEN", {
            code: "INVALID_ORIGIN",
            message: "Invalid origin",
          });
        }
        // Better Auth keeps the other sessions unless the body asks, so whoever
        // knew the old password would stay signed in.
        const revoke =
          ctx.path === "/change-password"
            ? { body: { revokeOtherSessions: true } }
            : {};
        const wrongPassword = WRONG_PASSWORD[ctx.path];
        // A server-side call carries no request: acceptInviteWithPassword signs
        // in with the password it has just set, under the invitation's email.
        if (wrongPassword !== undefined && ctx.request !== undefined) {
          const signIn = ctx.path === "/sign-in/email";
          const email = signIn
            ? ctx.body?.email
            : (await getSessionFromCtx(ctx))?.user.email;
          // The endpoint refuses these before any password check.
          if (
            typeof email !== "string" ||
            !z.email().safeParse(email).success
          ) {
            return;
          }
          const account = limits.emailHash(email);
          const device = limits.deviceId(
            await ctx.getSignedCookie(DEVICE_COOKIE, ctx.context.secret),
            account,
          );
          const [rule, id] =
            device === null ? [ACCOUNT, account] : [DEVICE, device];
          const count = await limits.consume(rule, id);
          if (count <= rule.max) {
            return { context: { attempt: { rule, id }, ...revoke } };
          }
          if (count === rule.max + 1) {
            log?.(
              rule === ACCOUNT
                ? `sign-in: account ${account.slice(0, 12)} refuses clients without its device cookie for 10 minutes`
                : `sign-in: account ${account.slice(0, 12)} refuses one device cookie for 10 minutes`,
            );
          }
          // As long as a wrong password's answer takes: that path hashes one.
          const password = signIn
            ? ctx.body?.password
            : ctx.body?.currentPassword;
          await ctx.context.password.hash(
            String(password ?? "").slice(0, MAX_PASSWORD_LENGTH),
          );
          throw wrongPassword();
        }
        if (ctx.path === "/oauth2/consent" || ctx.path === DESKTOP_APPROVE) {
          const session = await getSessionFromCtx(ctx);
          // With no session the endpoint refuses on its own.
          if (session === null) return;
          if ((await standingOf({ auth }, session.user.id)) === null) {
            throw APIError.from("FORBIDDEN", {
              code: "NOT_A_MEMBER",
              message: "You are not a member",
            });
          }
          // An approval outlives the session, so a session the cookie cache
          // still carries after its row was deleted may not give one.
          if (
            (await ctx.context.internalAdapter.findSession(
              session.session.token,
            )) === null
          ) {
            throw APIError.from("UNAUTHORIZED", {
              code: "UNAUTHENTICATED",
              message: "Sign in first",
            });
          }
          return;
        }
        if (ctx.path === "/request-password-reset") {
          const email = ctx.body?.email;
          if (
            ctx.request === undefined ||
            typeof email !== "string" ||
            !z.email().safeParse(email).success
          ) {
            return;
          }
          const hash = limits.emailHash(email);
          const count = await limits.consume(RESET, hash);
          if (count > RESET.max) throttledResets.add(ctx.request);
          if (count === RESET.max + 1) {
            log?.(
              `reset: address ${hash.slice(0, 12)} gets no more reset mail for an hour`,
            );
          }
          return;
        }
        if (ctx.path !== ROLE_CHANGE) return { context: revoke };
        const { adapter } = ctx.context;
        const member = await adapter.findOne<{ role: string; userId: string }>({
          model: "member",
          where: [{ field: "id", value: String(ctx.body?.memberId) }],
        });
        const callerId = (await getSessionFromCtx(ctx))?.user.id;
        // Better Auth guards only owners here, so an admin could demote a peer
        // admin and then reset their password. The endpoint refuses the rest.
        if (member !== null && callerId !== undefined) {
          const caller = await adapter.findOne<{ role: string }>({
            model: "member",
            where: [{ field: "userId", value: callerId }],
          });
          const target = await adapter.findOne<{ role: string | null }>({
            model: "user",
            where: [{ field: "id", value: member.userId }],
          });
          if (
            !(caller?.role.split(",").includes("owner") ?? false) &&
            reservedForOwner(member.role, target?.role)
          ) {
            throw new APIError("FORBIDDEN", {
              code: "YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER",
              message: "Only an owner may change this member's role",
            });
          }
        }
        // The after-hook audits the change and cannot see the role it replaced.
        return { context: { previousRole: member?.role } };
      }),
      // unknown: a returned Response would otherwise leak undici's type into createAuth's.
      after: createAuthMiddleware(async (ctx): Promise<unknown> => {
        // The consent has already become a code inside this request, and token
        // issue never reads consents. Kept, it would let any program on the
        // person's computer get a code for that client with no page. Also
        // after a throw, which can follow the row's write.
        if (ctx.path === "/oauth2/consent") {
          const userId = (await getSessionFromCtx(ctx))?.user.id;
          if (userId !== undefined) {
            const adapter = await getCurrentAdapter(ctx.context.adapter);
            const where = [{ field: "userId", value: userId }];
            // Only an accepted consent writes a row.
            const consents = await adapter.findMany<{
              clientId: string;
              scopes: string[];
            }>({ model: "oauthConsent", where });
            await adapter.deleteMany({ model: "oauthConsent", where });
            if (!isAPIError(ctx.context.returned)) {
              for (const { clientId, scopes } of consents) {
                await deps.audit({
                  type: "connector.consented",
                  actorId: userId,
                  data: { client: clientId, scopes },
                });
              }
            }
          }
          return;
        }
        if (ctx.path === "/oauth2/token" || ctx.path === "/oauth2/revoke") {
          const event = await connectorEvent(
            ctx.path,
            ctx.body,
            ctx.context.returned,
            await getCurrentAdapter(ctx.context.adapter),
          );
          if (event !== undefined) await deps.audit(event);
          return;
        }
        // Refusals that name the client go to sign-in, which says why. A
        // metadata-document client's is a JSON 400 the browser would show
        // raw, the others land on Better Auth's bare error page.
        if (ctx.path === "/oauth2/authorize") {
          const failed = ctx.context.returned;
          const clientId = ctx.query?.client_id;
          const errorPage = URL.parse(
            ctx.context.responseHeaders?.get("location") ?? "",
          );
          const pageError = errorPage?.href.startsWith(
            `${ctx.context.baseURL}/error?`,
          )
            ? errorPage.searchParams.get("error")
            : null;
          let reason: Record<string, string> | undefined;
          if (
            isAPIError(failed) &&
            (failed.body as { error?: unknown } | undefined)?.error ===
              "invalid_client" &&
            typeof clientId === "string" &&
            URL.parse(clientId)?.protocol === "https:"
          ) {
            reason = {
              error: isListedClientUrl(clientId, config.oauthClientHosts)
                ? "CLIENT_UNREADABLE"
                : "CLIENT_HOST_NOT_LISTED",
              client_id: clientId,
            };
          } else if (pageError !== null && CLIENT_REFUSALS.has(pageError)) {
            reason = { error: pageError };
          }
          if (reason === undefined) return;
          // The dispatcher copies these onto the Response, over its own location.
          ctx.context.responseHeaders?.delete("location");
          // A Response, since a thrown redirect would keep the error's 400.
          return new Response(null, {
            status: 302,
            headers: {
              location: `${config.publicUrl}/sign-in?${new URLSearchParams(reason)}`,
            },
          });
        }
        // A SAML start: its RelayState is in the provider's address.
        if (ctx.path === "/sign-in/sso") {
          const url = (ctx.context.returned as { url?: unknown } | undefined)
            ?.url;
          const relayState =
            typeof url === "string"
              ? URL.parse(url)?.searchParams.get("RelayState")
              : null;
          if (relayState) {
            await ctx.setSignedCookie(
              SAML_START_COOKIE,
              relayState,
              ctx.context.secret,
              { ...samlStart, maxAge: 600 },
            );
          }
          return;
        }
        // A SAML sign-in started without an error page of ours sends its
        // refusal to Better Auth's bare error page, and a signed-out GET to
        // `<origin>/error`, a page the app does not have.
        if (ctx.path.startsWith("/sso/saml2/sp/acs")) {
          // One answer per start, whatever became of it.
          if (ctx.request?.method === "POST") {
            ctx.setCookie(SAML_START_COOKIE, "", { ...samlStart, maxAge: 0 });
          }
          const errorPage = URL.parse(
            ctx.context.responseHeaders?.get("location") ?? "",
          );
          if (
            !errorPage ||
            ![
              `${ctx.context.baseURL}/error`,
              `${new URL(ctx.context.baseURL).origin}/error`,
            ].includes(`${errorPage.origin}${errorPage.pathname}`)
          ) {
            return;
          }
          const error = errorPage.searchParams.get("error") ?? "saml_error";
          ctx.context.responseHeaders?.delete("location");
          return new Response(null, {
            status: 302,
            headers: {
              location: `${config.publicUrl}/sign-in?${new URLSearchParams({ error })}`,
            },
          });
        }
        // After-hooks also run when the endpoint threw.
        const returned = ctx.context.returned as
          | { user?: { id?: unknown } }
          | undefined;
        if (returned === undefined || isAPIError(returned)) return;
        if (ctx.path === DESKTOP_APPROVE) {
          const actorId = (await getSessionFromCtx(ctx))?.user.id;
          await deps.audit({ type: "desktop.approved", actorId });
          return;
        }
        if (ctx.path === "/passkey/verify-registration") {
          const actorId = (await getSessionFromCtx(ctx))?.user.id;
          if (actorId === undefined) return;
          await deps.audit({ type: "passkey.added", actorId });
          await ctx.context.internalAdapter.updateUser(actorId, {
            passkeysRemoved: false,
          });
          return;
        }
        if (ctx.path === "/passkey/delete-passkey") {
          const actorId = (await getSessionFromCtx(ctx))?.user.id;
          await deps.audit({
            type: "passkey.removed",
            actorId,
            subjectId: actorId,
            data: { by: "self", passkeys: 1 },
          });
          return;
        }
        // Clears only the counter this attempt was charged to: a sign-in from
        // a known browser leaves an attacker's count on the account in place.
        const { attempt } = ctx as { attempt?: { rule: Rule; id: string } };
        if (attempt !== undefined) await limits.clear(attempt.rule, attempt.id);
        if (ctx.path === "/sign-in/email") {
          const email = (returned as { user?: { email?: unknown } }).user
            ?.email;
          if (typeof email === "string") {
            await ctx.setSignedCookie(
              DEVICE_COOKIE,
              limits.newDevice(limits.emailHash(email)),
              ctx.context.secret,
              {
                httpOnly: true,
                sameSite: "lax",
                secure: secureCookies,
                path: "/",
                maxAge: DEVICE_TTL_SECONDS,
              },
            );
          }
          return;
        }
        const event = orgChange(ctx, returned);
        if (event !== undefined) {
          // organizationHooks would see the change but not who made it.
          const actorId = (await getSessionFromCtx(ctx))?.user.id;
          try {
            await deps.audit({ ...event, actorId });
          } finally {
            // The change has landed even when its row failed.
            if (
              event.type === "team.member-removed" ||
              event.type === "member.role-changed"
            )
              deps.onAccessChange(String(event.subjectId));
          }
          return;
        }
        if (!USER_CHANGES.has(ctx.path)) return;
        // /reset-password names no user here (its token is consumed and it returns
        // { status: true }), so onPasswordReset drops that user. The hook sees the
        // raw request body, so only admin paths, whose endpoints check the
        // caller's permission, may name the user there.
        // String() is what their z.coerce.string() does, so ["id"] names "id".
        const userId = ctx.path.startsWith("/admin/")
          ? String(ctx.body?.userId)
          : (returned.user?.id ?? (await getSessionFromCtx(ctx))?.user.id);
        if (typeof userId !== "string") return;
        keyBus.dropUser(userId);
        if (ctx.path === "/change-password") {
          await endConnections(
            { auth, audit: deps.audit },
            userId,
            "password",
            userId,
          );
          await removePasskeys(
            { auth, audit: deps.audit },
            userId,
            "password",
            userId,
          );
          await passwordChosen(userId);
        }
      }),
    },
    plugins: [
      organization({
        ac: orgAc,
        roles: orgRoles,
        // A team grants team-scope knowledge, so the creator joins none by default.
        teams: { enabled: true, defaultTeam: { enabled: false } },
        organizationLimit: 1,
        membershipLimit: MEMBERSHIP_LIMIT,
        invitationLimit: INVITATION_LIMIT,
        disableOrganizationDeletion: true,
        invitationExpiresIn: 604800,
        requireEmailVerificationOnInvitation: false,
        // The only organization is created server-side by bootstrap.
        allowUserToCreateOrganization: false,
        // sendInvitationEmail stays unset: createInvite mails the link itself, so a
        // mail failure cannot fail the invitation. `mailed` records that it went,
        // for acceptance to mark the email verified.
        schema: {
          // Set when the person's sessions are ended while they stay a
          // member, so the member gate reads a cached session afresh.
          member: {
            additionalFields: {
              sessionsEndedAt: { type: "date", required: false, input: false },
            },
          },
          invitation: {
            additionalFields: {
              mailed: {
                type: "boolean",
                required: false,
                defaultValue: false,
                input: false,
              },
            },
          },
        },
      }),
      admin({
        ac: adminAc,
        roles: adminRoles,
        adminRoles: ["admin"],
      }),
      buildSso({ config, audit: deps.audit, auth: (): SsoAuth => auth }),
      buildScim({
        config,
        audit: deps.audit,
        auth: (): SsoAuth => auth,
        keyBus,
      }),
      // Always registered, so every database has its table; disabledPaths closes it.
      passkeyPlugin,
      electron(),
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: MCP_RESOURCE(config),
        scopes: [...SCOPES],
        refreshTokenReuseInterval: 0,
        accessTokenExpiresIn: 300,
        // Public clients only, so no client_credentials.
        grantTypes: ["authorization_code", "refresh_token"],
        clientPrivileges: () => false,
        resourcePrivileges: () => false,
        // Runs on every code exchange and refresh before any token row is
        // written. customAccessTokenClaims would not: a request with no
        // resource gets an opaque token, and the provider never asks for its
        // claims.
        customTokenResponseFields: async ({ user }) => {
          if (!user || (await standingOf({ auth }, user.id)) === null) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "The user may no longer connect",
            });
          }
          return {};
        },
        // Behind the proxy one address can be everyone, and five-minute
        // access tokens mean a refresh per user every five minutes.
        rateLimit: {
          token: { window: 60, max: 300 },
          authorize: { window: 60, max: 60 },
          revoke: { window: 60, max: 300 },
        },
      }),
      cimd({
        isMetadataDocumentUrlAllowed: (url) =>
          isListedClientUrl(url, config.oauthClientHosts),
        fetchClientMetadataResource:
          deps.fetchClientMetadata ?? fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

import { AsyncLocalStorage } from "node:async_hooks";
import {
  type AuditSink,
  clearSchedules,
  clearShares,
  type KeyBus,
  withSystem,
} from "@aios/core";
import { scim } from "@better-auth/scim";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { kind } from "../assistant/meter.js";
import type { ServerDeps } from "../deps.js";
import { reservedForOwner } from "./access.js";
import { endAccess } from "./end-access.js";
import type { SsoDeps } from "./sso-rules.js";

export const SCIM_CONNECTION = "directory"; // never change it: every provisioned row is scoped by it

/** The ban reason of a person the directory deactivated. */
export const DIRECTORY_BAN = "Deactivated by the identity provider";

// Groups are read so a directory testing its connection gets an empty list, never written.
const SCOPES = [
  "scim.users.read",
  "scim.users.write",
  "scim.groups.read",
] as const;

const STATUS = { BAD_REQUEST: "400", CONFLICT: "409" } as const;

/** What one SCIM request leaves for after its commit. */
export type ScimStore = {
  events: Parameters<AuditSink>[0][];
  users: Set<string>;
  linked: Set<string>;
  refused: Set<string>;
};

const stores = new AsyncLocalStorage<ScimStore>();

/** The current SCIM request's store, or undefined outside one. */
export function scimStore(): ScimStore | undefined {
  return stores.getStore();
}

/** An error the plugin passes to the directory as it is: an APIError whose body is { schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status, detail, scimType }. */
export function scimRefusal(
  status: "BAD_REQUEST" | "CONFLICT",
  scimType: "mutability" | "uniqueness",
  detail: string,
): APIError {
  const error = new APIError(status, {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
    status: STATUS[status],
    detail,
    scimType,
  });
  error.message = detail;
  return error;
}

export function buildScim(
  deps: SsoDeps & { keyBus: KeyBus },
): BetterAuthPlugin {
  const settings = deps.config.scim;
  // Always registered, so every database has the tables. Without settings no
  // token is accepted, and app.ts closes the paths before they get here.
  if (settings === undefined) {
    return scim({
      connections: [],
      authentication: { verifyBearerToken: () => null },
    });
  }
  const paired = [
    ...deps.config.oidcProviders,
    ...deps.config.samlProviders,
  ].find((p) => p.id === settings.providerId);
  if (paired === undefined) throw new Error("scim: no paired provider");
  const domains = paired.domains.map((d) => d.toLowerCase());
  return scim({
    identity: {
      // Called only for an externalId the plugin has no record or tombstone of.
      resolveUser: async ({ resource }, { database }) => {
        const email = resource.primaryEmail.toLowerCase();
        const user = await database.findOne<{
          id: string;
          role?: string | null;
          banned?: boolean | null;
          banReason?: string | null;
        }>({ model: "user", where: [{ field: "email", value: email }] });
        if (user === null) return { action: "create" };
        if (user.banned === true && user.banReason === DIRECTORY_BAN) {
          throw scimRefusal(
            "CONFLICT",
            "uniqueness",
            "This address belongs to a deactivated account with another directory id. An administrator must release the address first.",
          );
        }
        // The plugin answers a create for a taken address with 409.
        if (!domains.includes(email.slice(email.lastIndexOf("@") + 1))) {
          return { action: "create" };
        }
        const member = await database.findOne<{ role: string }>({
          model: "member",
          where: [{ field: "userId", value: user.id }],
        });
        // Whoever holds the token can choose any externalId, so an owner or
        // administrator is linked only by the id a sign-in of theirs wrote.
        if (reservedForOwner(member?.role ?? "", user.role)) {
          const signedInAs =
            resource.externalId === undefined
              ? null
              : await database.findOne({
                  model: "account",
                  where: [
                    { field: "userId", value: user.id },
                    { field: "providerId", value: paired.id },
                    { field: "accountId", value: resource.externalId },
                  ],
                });
          if (signedInAs === null) {
            throw scimRefusal(
              "CONFLICT",
              "uniqueness",
              "An owner or administrator is linked only by the id they sign in with. See the guide.",
            );
          }
        }
        scimStore()?.linked.add(user.id);
        return { action: "link", userId: user.id, profile: "preserve" };
      },
      reconcileUser: async (state, { database }) => {
        const store = scimStore();
        // Outside our route nothing would audit what this writes.
        if (store === undefined) throw new Error("scim: no request store");
        // The directory never writes a name or an address, the people it
        // created included: the plugin writes the user row only for the
        // source that holds the profile.
        if (state.profileSourceId !== undefined) {
          await database.update({
            model: "scimSubject",
            where: [{ field: "userId", value: state.userId }],
            update: { profileSourceId: null },
          });
        }
        const user = await database.findOne<{
          banned?: boolean | null;
          banReason?: string | null;
        }>({ model: "user", where: [{ field: "id", value: state.userId }] });
        if (!state.active) {
          if (user?.banned === true) return;
          const [org] = await database.findMany<{ id: string; name: string }>({
            model: "organization",
            limit: 1,
          });
          if (org === undefined) throw new Error("scim: no organization");
          // A row lock: on PostgreSQL a second deactivation waits for this one
          // to commit and counts the owners after it.
          await database.update({
            model: "organization",
            where: [{ field: "id", value: org.id }],
            update: { name: org.name },
          });
          const owners = (
            await database.findMany<{ userId: string; role: string }>({
              model: "member",
              where: [{ field: "role", value: "owner", operator: "contains" }],
            })
          ).filter((m) => m.role.split(",").includes("owner"));
          if (
            owners.length <= 1 &&
            owners.some((m) => m.userId === state.userId)
          ) {
            store.refused.add(state.userId);
            throw scimRefusal(
              "BAD_REQUEST",
              "mutability",
              "The only owner cannot be deactivated. Make a second owner first.",
            );
          }
          const { role, connections } = await endAccess(
            database,
            state.userId,
            DIRECTORY_BAN,
          );
          store.users.add(state.userId);
          store.events.push({
            type: "directory.removed",
            subjectId: state.userId,
            data: { role, connections, by: "directory" },
          });
          // Last: a throw here rolls everything back.
          deps.keyBus.dropUser(state.userId);
          return;
        }
        if (user?.banned === true) {
          // An administrator's removal stands.
          if (user.banReason !== DIRECTORY_BAN) return;
          await database.update({
            model: "user",
            where: [{ field: "id", value: state.userId }],
            update: { banned: false, banReason: null },
          });
        }
        const member = await database.findOne<{ role: string }>({
          model: "member",
          where: [{ field: "userId", value: state.userId }],
        });
        if (member === null) {
          const [org] = await database.findMany<{ id: string }>({
            model: "organization",
            limit: 1,
          });
          if (org === undefined) throw new Error("scim: no organization");
          await database.create({
            model: "member",
            data: {
              organizationId: org.id,
              userId: state.userId,
              role: paired.defaultRole,
              createdAt: new Date(),
            },
          });
          store.events.push({
            type: "directory.added",
            subjectId: state.userId,
            data: { role: paired.defaultRole, by: "directory" },
          });
        } else if (store.linked.has(state.userId)) {
          store.events.push({
            type: "directory.linked",
            subjectId: state.userId,
            data: { role: member.role, by: "directory" },
          });
        }
      },
    },
    connections: [
      {
        id: SCIM_CONNECTION,
        credentials: settings.tokens.map((token, i) => ({
          type: "bearer" as const,
          id: `t${i + 1}`,
          token,
          scopes: SCOPES,
        })),
      },
    ],
  });
}

/**
 * Deletes the shares of a person who is no longer a member and cancels their
 * request, and deletes their schedules, answers, schedule key and the server's
 * copy of their folder key. A failure is logged only: the release refuses a
 * non-member, and the next start sweeps the shares, the hourly sweep the rest.
 */
export async function clearLeaver(
  deps: Pick<ServerDeps, "db" | "log">,
  userId: string,
): Promise<void> {
  try {
    // The id is one the server resolved, never a request's.
    await withSystem(deps.db, (trx) => clearShares(trx, userId, "left"));
  } catch {
    deps.log("escrow: the shares of a person who left were not deleted");
  }
  try {
    await withSystem(deps.db, (trx) => clearSchedules(trx, userId));
  } catch (e) {
    deps.log(
      `schedules: the schedules of a person who left were not deleted: ${kind(e)}`,
    );
  }
}

/** Runs Better Auth inside a store, then drops the keys of `users`, audits each of `refused` and, when the answer is ok, writes `events`. */
export function scimHandler(
  deps: Pick<ServerDeps, "auth" | "audit" | "keyBus" | "config" | "log" | "db">,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const store: ScimStore = {
      events: [],
      users: new Set(),
      linked: new Set(),
      refused: new Set(),
    };
    let response: Response;
    try {
      response = await stores.run(store, () => deps.auth.handler(request));
    } finally {
      // Again after the commit: a session read in between could have kept a key.
      for (const id of store.users) deps.keyBus.dropUser(id);
    }
    // Nothing of the request: its header is the token.
    if (response.status === 401) {
      deps.log("scim: a request was refused for its token");
    }
    for (const id of store.refused) {
      await deps.audit({
        type: "directory.refused",
        subjectId: id,
        data: { reason: "last-owner", by: "directory" },
      });
      deps.log(
        "scim: the directory tried to deactivate the only owner and was refused",
      );
    }
    if (response.ok) {
      for (const event of store.events) await deps.audit(event);
      for (const id of store.users) await clearLeaver(deps, id);
    }
    return response;
  };
}

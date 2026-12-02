import { AsyncLocalStorage } from "node:async_hooks";
import type { AuditSink, KeyBus } from "@aios/core";
import { scim } from "@better-auth/scim";
import type { BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import type { ServerDeps } from "../deps.js";
import type { SsoDeps } from "./sso-rules.js";

export const SCIM_CONNECTION = "directory"; // never change it: every provisioned row is scoped by it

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
  return scim({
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

/** Runs Better Auth inside a store, then drops the keys of `users` and, when the answer is ok, writes `events`. Task 5 adds what it does with `refused`. */
export function scimHandler(
  deps: Pick<ServerDeps, "auth" | "audit" | "keyBus" | "config" | "log">,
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
    if (response.ok) {
      for (const event of store.events) await deps.audit(event);
    }
    return response;
  };
}

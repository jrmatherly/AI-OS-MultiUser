import type { Actor } from "@aios/core";
import type { ServerDeps } from "../deps.js";
import { HttpError } from "../http/errors.js";
import { standingOf } from "./standing.js";

/**
 * The actor a connector call runs as, from the token's claims and the user's
 * standing now. Its session id matches no entry in the unlock store, so it
 * holds no personal key.
 */
export async function connectorActor(
  deps: ServerDeps,
  claims: { sub: string; client_id: string; scope: string },
): Promise<Actor> {
  const standing = await standingOf(deps, claims.sub);
  if (standing === null) {
    throw new HttpError(
      403,
      "NOT_A_MEMBER",
      "Your access to this organization has ended",
    );
  }
  return {
    userId: claims.sub,
    sessionId: `mcp:${claims.client_id}`,
    ...standing,
    client: claims.client_id,
    scopes: claims.scope.split(" ").filter((s) => s !== ""),
  };
}

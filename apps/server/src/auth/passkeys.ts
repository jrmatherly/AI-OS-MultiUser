import type { MigrationConfig } from "@aios/core";
import type { PasskeyOptions } from "@better-auth/passkey";
import { getCurrentAdapter } from "better-auth";
import type { ServerDeps } from "../deps.js";

/** The plugin's endpoints, closed together when passkeys are off. */
export const PASSKEY_PATHS: readonly string[] = [
  "/passkey/generate-register-options",
  "/passkey/generate-authenticate-options",
  "/passkey/verify-registration",
  "/passkey/verify-authentication",
  "/passkey/list-user-passkeys",
  "/passkey/delete-passkey",
  "/passkey/update-passkey",
];

/** The relying party is PUBLIC_URL's host, by the plugin's default. */
export function passkeyOptions(config: MigrationConfig): PasskeyOptions {
  return {
    rpName: "AIOS",
    // Otherwise the plugin accepts every trusted origin, which lists each provider's.
    origin: new URL(config.publicUrl).origin,
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
  };
}

/** Deletes the person's passkeys, audited when any went. Returns how many. */
export async function removePasskeys(
  deps: Pick<ServerDeps, "auth" | "audit">,
  userId: string,
  by: "password" | "reset" | "admin" | "provider",
  actorId: string,
): Promise<number> {
  const adapter = await getCurrentAdapter((await deps.auth.$context).adapter);
  const passkeys = await adapter.deleteMany({
    model: "passkey",
    where: [{ field: "userId", value: userId }],
  });
  if (passkeys === 0) return 0;
  await deps.audit({
    type: "passkey.removed",
    actorId,
    subjectId: userId,
    data: { by, passkeys },
  });
  return passkeys;
}

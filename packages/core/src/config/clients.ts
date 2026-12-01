import { z } from "zod";
import { ConfigError, isSecureUrl } from "./env.js";

/**
 * `AUTH_OAUTH_CLIENT_HOSTS`: the hosts whose metadata documents may identify
 * a connector client. Unset lists claude.ai, the one host whose document has
 * been read. The word `none` lists no host.
 */
export function parseClientHosts(value: string | undefined): string[] {
  if (value === undefined) return ["claude.ai"];
  if (value.trim().toLowerCase() === "none") return [];
  const hosts = value
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
  // A blank list would close every host without saying so; `none` says so.
  if (hosts.length === 0) {
    throw new ConfigError(
      "AUTH_OAUTH_CLIENT_HOSTS must list host names, or be the word none",
    );
  }
  for (const host of hosts) {
    // A scheme, path or port would never equal a client URL's hostname.
    if (
      host === "none" ||
      !URL.canParse(`https://${host}`) ||
      new URL(`https://${host}`).hostname !== host
    ) {
      throw new ConfigError(
        "AUTH_OAUTH_CLIENT_HOSTS must list host names, comma-separated, with no scheme or path, or be the word none alone",
      );
    }
  }
  return hosts;
}

export type OAuthClientConfig = {
  id: string;
  name: string;
  redirectUris: string[];
};

const clientSchema = z.object({
  // No colon, so an id never parses as a URL and never meets a metadata-document client.
  // "electron" is the desktop app's client id, which the server refuses outside its approval route.
  id: z
    .string()
    .regex(/^[a-z0-9-]{3,64}$/)
    .refine((id) => id !== "electron"),
  name: z.string().min(1),
  // https anywhere, http only on localhost, 127.0.0.1 or [::1].
  redirectUris: z.array(z.string().refine(isSecureUrl)).min(1).max(5),
});

/**
 * `AUTH_OAUTH_CLIENTS`: public clients registered from configuration, for a
 * client that cannot use a metadata document or a server that cannot fetch
 * one. A JSON array. Unset lists none.
 */
export function parseClients(json: string | undefined): OAuthClientConfig[] {
  if (json === undefined) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError("AUTH_OAUTH_CLIENTS is not valid JSON");
  }
  const result = z.array(clientSchema).safeParse(raw);
  if (!result.success) {
    const fields = result.error.issues.map(
      (i) =>
        `AUTH_OAUTH_CLIENTS${i.path.map((p) => `[${String(p)}]`).join("")}`,
    );
    throw new ConfigError(`Invalid ${[...new Set(fields)].join(", ")}`);
  }
  const ids = result.data.map((c) => c.id);
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate !== undefined) {
    throw new ConfigError(`AUTH_OAUTH_CLIENTS has duplicate id "${duplicate}"`);
  }
  return result.data;
}

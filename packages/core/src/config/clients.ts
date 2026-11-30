import { ConfigError } from "./env.js";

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

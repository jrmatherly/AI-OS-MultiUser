import { ConfigError } from "./env.js";

/**
 * `AUTH_OAUTH_CLIENT_HOSTS`: the hosts whose metadata documents may identify
 * a connector client. Unset lists claude.ai, the one host whose document has
 * been read.
 */
export function parseClientHosts(value: string | undefined): string[] {
  if (value === undefined) return ["claude.ai"];
  const hosts = value
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
  for (const host of hosts) {
    // A scheme, path or port would never equal a client URL's hostname.
    if (
      !URL.canParse(`https://${host}`) ||
      new URL(`https://${host}`).hostname !== host
    ) {
      throw new ConfigError(
        "AUTH_OAUTH_CLIENT_HOSTS must list host names, comma-separated, with no scheme or path",
      );
    }
  }
  return hosts;
}

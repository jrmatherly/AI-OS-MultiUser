import type { MigrationConfig } from "@aios/core";

/** The protected resource connector tokens are bound to. */
export const MCP_RESOURCE = (config: MigrationConfig): string =>
  `${config.publicUrl}/mcp`;

export const SCOPES: readonly string[] = [
  "offline_access",
  "notes:org:read",
  "notes:team:read",
  "notes:write",
];

/** Named so nothing else claims it. Never offered in SCOPES. */
export const RESERVED_SCOPE = "notes:personal:read";

import { z } from "zod";
import { ConfigError, isSecureUrl } from "./env.js";

const providerSchema = z
  .object({
    id: z.string().min(1),
    issuer: z.string().refine(isSecureUrl),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    domains: z.array(z.string().min(1)).min(1),
    join: z.enum(["auto", "invite"]),
    defaultRole: z.enum(["member", "editor"]).default("member"),
    trusted: z.boolean().default(false),
    label: z.string().min(1).optional(),
  })
  .transform((p): OidcProvider => ({ ...p, label: p.label ?? p.id }));

export type OidcProvider = {
  id: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  domains: string[];
  join: "auto" | "invite";
  defaultRole: "member" | "editor";
  trusted: boolean;
  label: string;
};

export function parseProviders(json: string | undefined): OidcProvider[] {
  if (json === undefined) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError("AUTH_OIDC_PROVIDERS is not valid JSON");
  }
  const result = z.array(providerSchema).safeParse(raw);
  if (!result.success) {
    // Built from paths only: issue messages could echo a client secret.
    const fields = result.error.issues.map(
      (i) =>
        `AUTH_OIDC_PROVIDERS${i.path.map((p) => `[${String(p)}]`).join("")}`,
    );
    throw new ConfigError(`Invalid ${[...new Set(fields)].join(", ")}`);
  }
  const ids = result.data.map((p) => p.id);
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate !== undefined) {
    throw new ConfigError(
      `AUTH_OIDC_PROVIDERS has duplicate id "${duplicate}"`,
    );
  }
  return result.data;
}

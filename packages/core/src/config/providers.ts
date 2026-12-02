import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { ConfigError, isSecureUrl } from "./env.js";

/** Who a provider admits, and how. Both protocols share it. */
export type JoinRule = {
  id: string;
  label: string;
  domains: string[];
  join: "auto" | "invite";
  defaultRole: "member" | "editor";
  trusted: boolean;
};

export type OidcProvider = JoinRule & {
  issuer: string;
  clientId: string;
  clientSecret: string;
};

export type SamlProvider = JoinRule & {
  trusted: true;
  entityId: string;
  ssoUrl: string;
  certificates: string[];
  emailAttribute: string;
  nameAttribute: string;
};

const joinRuleShape = {
  domains: z.array(z.string().min(1)).min(1),
  join: z.enum(["auto", "invite"]),
  defaultRole: z.enum(["member", "editor"]).default("member"),
  label: z.string().min(1).optional(),
};

const providerSchema = z
  .object({
    ...joinRuleShape,
    id: z.string().min(1),
    issuer: z.string().refine(isSecureUrl),
    clientId: z.string().min(1),
    clientSecret: z.string().min(1),
    trusted: z.boolean().default(false),
  })
  .transform((p): OidcProvider => ({ ...p, label: p.label ?? p.id }));

const isCertificate = (pem: string) => {
  try {
    new X509Certificate(pem);
    return true;
  } catch {
    return false;
  }
};

const certificate = z.string().refine(isCertificate);

const samlSchema = z
  .object({
    ...joinRuleShape,
    // It is part of our entity ID and ACS address.
    id: z.string().regex(/^[A-Za-z0-9_-]+$/),
    // SAML has no verified-email claim, so only trust can vouch for an address.
    trusted: z.literal(true),
    entityId: z.string().min(1),
    ssoUrl: z.string().refine(isSecureUrl),
    certificate: z.union([certificate, z.array(certificate).min(1)]),
    emailAttribute: z.string().min(1).default("email"),
    nameAttribute: z.string().min(1).default("displayName"),
  })
  .transform(
    ({ certificate, ...p }): SamlProvider => ({
      ...p,
      label: p.label ?? p.id,
      certificates: [certificate].flat(),
    }),
  );

/** Built from paths only: an issue's message could echo a secret or a certificate. */
function invalid(at: string, issues: { path: PropertyKey[] }[]): ConfigError {
  const paths = issues.map(
    (i) => `${at}${i.path.map((p) => `[${String(p)}]`).join("")}`,
  );
  const fields = issues.map((i) => String(i.path[0] ?? ""));
  return new ConfigError(`Invalid ${[...new Set(paths)].join(", ")}`, [
    ...new Set(fields),
  ]);
}

function parseJsonArray(name: string, json: string): unknown[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConfigError(`${name} is not valid JSON`);
  }
  if (!Array.isArray(raw)) throw new ConfigError(`Invalid ${name}`);
  return raw;
}

function refuseDuplicates(name: string, ids: string[]): void {
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate !== undefined) {
    throw new ConfigError(`${name} has duplicate id "${duplicate}"`);
  }
}

export function parseProviders(json: string | undefined): OidcProvider[] {
  if (json === undefined) return [];
  const result = z
    .array(providerSchema)
    .safeParse(parseJsonArray("AUTH_OIDC_PROVIDERS", json));
  if (!result.success) {
    throw invalid("AUTH_OIDC_PROVIDERS", result.error.issues);
  }
  refuseDuplicates(
    "AUTH_OIDC_PROVIDERS",
    result.data.map((p) => p.id),
  );
  return result.data;
}

/** One provider, as the deployment or an owner gives it. Throws a ConfigError whose `fields` names each failing field, such as ["certificate"]. */
export function parseSamlProvider(
  input: unknown,
  at = "SAML provider",
): SamlProvider {
  const result = samlSchema.safeParse(input);
  if (!result.success) throw invalid(at, result.error.issues);
  return result.data;
}

export function parseSamlProviders(json: string | undefined): SamlProvider[] {
  if (json === undefined) return [];
  const providers = parseJsonArray("AUTH_SAML_PROVIDERS", json).map((p, i) =>
    parseSamlProvider(p, `AUTH_SAML_PROVIDERS[${i}]`),
  );
  refuseDuplicates(
    "AUTH_SAML_PROVIDERS",
    providers.map((p) => p.id),
  );
  return providers;
}

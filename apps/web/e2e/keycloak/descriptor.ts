/**
 * What `AUTH_SAML_PROVIDERS` needs from a Keycloak realm, read from its SAML
 * metadata at `<issuer>/protocol/saml/descriptor`. Test code: three regular
 * expressions, no XML parser.
 */
export async function keycloakSaml(
  issuer: string,
): Promise<{ entityId: string; ssoUrl: string; certificate: string }> {
  const url = `${issuer}/protocol/saml/descriptor`;
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  const xml = await r.text();
  const entityId = xml.match(/\bentityID="([^"]+)"/)?.[1];
  // Attribute order is the serializer's, so find the element, then its Location.
  const ssoUrl = xml
    .match(
      /<(?:\w+:)?SingleSignOnService\b[^>]*"urn:oasis:names:tc:SAML:2\.0:bindings:HTTP-Redirect"[^>]*>/,
    )?.[0]
    .match(/\bLocation="([^"]+)"/)?.[1];
  const base64 = xml
    .match(/<(?:\w+:)?X509Certificate>([^<]+)</)?.[1]
    ?.replace(/\s+/g, "");
  if (!entityId || !ssoUrl || !base64) {
    throw new Error(
      `${url} lacks an entity ID, a redirect sign-in address or a certificate`,
    );
  }
  const lines = base64.match(/.{1,64}/g) ?? [];
  return {
    entityId,
    ssoUrl,
    certificate: `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`,
  };
}

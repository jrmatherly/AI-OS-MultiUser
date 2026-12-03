import { X509Certificate } from "node:crypto";
import { TEST_CERTIFICATE } from "@aios/core/testing";
import { afterEach, expect, it, vi } from "vitest";
import { keycloakSaml } from "./descriptor";

const issuer = "http://127.0.0.1:8180/realms/aios";
const base64 = TEST_CERTIFICATE.replace(/-----[A-Z ]+-----|\s/g, "");

// Shaped as Keycloak 26.8.2 writes it (IDPMetadataDescriptor.getIDPDescriptor):
// the certificate on one line, POST before Redirect.
const descriptor = `<md:EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${issuer}">
<md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:KeyName>kid</ds:KeyName><ds:X509Data><ds:X509Certificate>${base64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${issuer}/protocol/saml/post"/>
<md:SingleSignOnService Location="${issuer}/protocol/saml" Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"/>
</md:IDPSSODescriptor>
</md:EntityDescriptor>`;

afterEach(() => vi.unstubAllGlobals());

it("reads the entity ID, the redirect sign-in address and a PEM certificate Node can read", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(descriptor)),
  );
  const saml = await keycloakSaml(issuer);
  expect(saml.entityId).toBe(issuer);
  expect(saml.ssoUrl).toBe(`${issuer}/protocol/saml`);
  expect(new X509Certificate(saml.certificate).raw).toEqual(
    new X509Certificate(TEST_CERTIFICATE).raw,
  );
});

it("a descriptor without a certificate throws", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          descriptor.replace(/<md:KeyDescriptor.*KeyDescriptor>/, ""),
        ),
    ),
  );
  await expect(keycloakSaml(issuer)).rejects.toThrow(/certificate/);
});

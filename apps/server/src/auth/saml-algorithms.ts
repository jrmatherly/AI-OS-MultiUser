import { DOMParser } from "@xmldom/xmldom";

const DSIG = "http://www.w3.org/2000/09/xmldsig#";

const SIGNATURE_METHODS = new Set([
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha384",
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha512",
  "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256",
  "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384",
  "http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha512",
]);

const DIGEST_METHODS = new Set([
  "http://www.w3.org/2001/04/xmlenc#sha256",
  "http://www.w3.org/2001/04/xmldsig-more#sha384",
  "http://www.w3.org/2001/04/xmlenc#sha512",
]);

/**
 * Whether every signature in a SAML response uses SHA-256 or stronger, and
 * there is at least one. Reads the document as the plugin does, through a
 * DOM, so a character reference cannot hide an algorithm from the check.
 */
export function samlAlgorithmsAllowed(xml: string): boolean {
  try {
    const doc = new DOMParser({
      onError: (_level, message) => {
        throw new Error(message);
      },
    }).parseFromString(xml, "text/xml");
    const all = (name: string) =>
      Array.from(doc.getElementsByTagNameNS(DSIG, name));
    const signatures = all("SignatureMethod");
    return (
      signatures.length > 0 &&
      signatures.every((e) =>
        SIGNATURE_METHODS.has(e.getAttribute("Algorithm") ?? ""),
      ) &&
      all("DigestMethod").every((e) =>
        DIGEST_METHODS.has(e.getAttribute("Algorithm") ?? ""),
      )
    );
  } catch {
    return false;
  }
}

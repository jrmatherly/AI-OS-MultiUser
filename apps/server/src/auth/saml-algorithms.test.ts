import { expect, it } from "vitest";
import { samlAlgorithmsAllowed } from "./saml-algorithms.js";

const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";
const RSA_SHA1 = "http://www.w3.org/2000/09/xmldsig#rsa-sha1";
const SHA1 = "http://www.w3.org/2000/09/xmldsig#sha1";

const signature = (method: string | null, digest: string | null) =>
  `<ds:Signature><ds:SignedInfo><ds:SignatureMethod${method === null ? "" : ` Algorithm="${method}"`}/><ds:Reference><ds:DigestMethod${digest === null ? "" : ` Algorithm="${digest}"`}/></ds:Reference></ds:SignedInfo></ds:Signature>`;

const response = (...signatures: string[]) =>
  `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signatures.join("")}</samlp:Response>`;

it("a SHA-256 signature is allowed", () => {
  expect(samlAlgorithmsAllowed(response(signature(RSA_SHA256, SHA256)))).toBe(
    true,
  );
});

it("a SHA-1 signature method is refused", () => {
  expect(samlAlgorithmsAllowed(response(signature(RSA_SHA1, SHA256)))).toBe(
    false,
  );
});

it("a SHA-1 digest under a SHA-256 signature method is refused", () => {
  expect(samlAlgorithmsAllowed(response(signature(RSA_SHA256, SHA1)))).toBe(
    false,
  );
});

it("a SHA-1 algorithm written with a character reference is refused", () => {
  const hidden = RSA_SHA1.replace("sha1", "&#x73;ha1");
  expect(samlAlgorithmsAllowed(response(signature(hidden, SHA256)))).toBe(
    false,
  );
});

it("every signature is checked, not only the first", () => {
  expect(
    samlAlgorithmsAllowed(
      response(signature(RSA_SHA256, SHA256), signature(RSA_SHA1, SHA1)),
    ),
  ).toBe(false);
});

it("a response with no signature method is refused", () => {
  expect(samlAlgorithmsAllowed(response())).toBe(false);
});

it("a missing Algorithm is refused", () => {
  expect(samlAlgorithmsAllowed(response(signature(null, SHA256)))).toBe(false);
  expect(samlAlgorithmsAllowed(response(signature(RSA_SHA256, null)))).toBe(
    false,
  );
});

it("a signature outside the signature namespace does not count", () => {
  expect(
    samlAlgorithmsAllowed(
      `<Response><SignatureMethod Algorithm="${RSA_SHA256}"/></Response>`,
    ),
  ).toBe(false);
});

it("a response that is not XML is refused", () => {
  expect(samlAlgorithmsAllowed("not xml")).toBe(false);
  expect(
    samlAlgorithmsAllowed(`${response(signature(RSA_SHA256, SHA256))}<`),
  ).toBe(false);
});

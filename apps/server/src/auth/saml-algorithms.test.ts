import { expect, it } from "vitest";
import {
  samlAlgorithmsAllowed,
  samlResponseAllowed,
} from "./saml-algorithms.js";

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

it("a SHA-1 method in another namespace beside a SHA-256 one is refused", () => {
  expect(
    samlAlgorithmsAllowed(
      response(
        signature(RSA_SHA256, SHA256),
        `<x:SignatureMethod xmlns:x="urn:example:other" Algorithm="${RSA_SHA1}"/>`,
      ),
    ),
  ).toBe(false);
});

it("a response that is not XML is refused", () => {
  expect(samlAlgorithmsAllowed("not xml")).toBe(false);
  expect(
    samlAlgorithmsAllowed(`${response(signature(RSA_SHA256, SHA256))}<`),
  ).toBe(false);
});

const encoded = (xml: string) => Buffer.from(xml).toString("base64");

it("a posted answer is decoded, and one that is not text is refused", () => {
  const good = response(signature(RSA_SHA256, SHA256));
  expect(samlResponseAllowed(encoded(good))).toBe(true);
  expect(samlResponseAllowed(undefined)).toBe(false);
  expect(samlResponseAllowed(["x"])).toBe(false);
});

it("an answer over the plugin's 262144 bytes is refused before it is parsed", () => {
  const good = response(signature(RSA_SHA256, SHA256));
  const padded = (n: number) => {
    const b64 = encoded(good);
    return b64 + " ".repeat(n - b64.length);
  };
  expect(samlResponseAllowed(padded(262_144))).toBe(true);
  expect(samlResponseAllowed(padded(262_145))).toBe(false);
});

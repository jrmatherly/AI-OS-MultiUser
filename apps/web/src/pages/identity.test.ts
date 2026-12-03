import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import {
  actionsOf,
  oursLine,
  type Provider,
  providerLine,
  refusal,
} from "./Identity";

const NOW = Date.parse("2026-12-02T12:00:00Z");

const saml = (p: Partial<Provider>): Provider => ({
  id: "s-1",
  label: "Example",
  kind: "saml",
  source: "stored",
  domains: ["example.com"],
  join: "auto",
  defaultRole: "member",
  entityId: "https://idp.example.com/saml",
  ssoUrl: "https://idp.example.com/sso",
  certificateExpires: ["2027-01-01T00:00:00.000Z"],
  ...p,
});

describe("providerLine", () => {
  it("marks a certificate already past as expired, and only that one", () => {
    const line = providerLine(
      saml({
        certificateExpires: [
          "2026-12-01T00:00:00.000Z",
          "2027-01-01T00:00:00.000Z",
        ],
      }),
      NOW,
    );
    expect(line.match(/certificate valid until/g)).toHaveLength(2);
    expect(line.match(/\(expired\)/g)).toHaveLength(1);
    expect(line).toMatch(/until [^,]+ \(expired\), certificate valid until/);
  });

  it("says a deployment's provider is set by the deployment", () => {
    expect(providerLine(saml({ source: "deployment" }), NOW)).toContain(
      "set by the deployment",
    );
    expect(providerLine(saml({}), NOW)).not.toContain("set by the deployment");
  });

  it("says an invalid provider admits nobody", () => {
    expect(
      providerLine(
        { ...saml({ invalid: true }), certificateExpires: undefined },
        NOW,
      ),
    ).toBe("example.com, not valid: it admits nobody. Remove it.");
  });
});

describe("oursLine", () => {
  it("names our three addresses", () => {
    expect(
      oursLine({
        entityId: "https://aios.example.com/saml/s-1",
        acsUrl: "https://aios.example.com/acs/s-1",
        metadataUrl: "https://aios.example.com/metadata?providerId=s-1",
      }),
    ).toBe(
      "Give the provider: our entity ID https://aios.example.com/saml/s-1, our ACS address https://aios.example.com/acs/s-1, our metadata address https://aios.example.com/metadata?providerId=s-1",
    );
  });
});

describe("actionsOf", () => {
  it("offers nothing for a deployment's, Remove alone for an invalid one, both otherwise", () => {
    expect(actionsOf(saml({ source: "deployment" }))).toEqual([]);
    expect(actionsOf(saml({ invalid: true }))).toEqual(["Remove"]);
    expect(actionsOf(saml({}))).toEqual(["Change", "Remove"]);
  });
});

describe("refusal", () => {
  const refused = (code: string, field?: string) =>
    new ApiError(400, code, "The provider's settings are not valid", {
      error: { code, message: "The provider's settings are not valid", field },
    });
  const message = (e: unknown) => (e as Error).message;

  it("reads the certificate field as the brief's sentence", () => {
    expect(message(refusal(refused("INVALID", "certificate")))).toBe(
      "That is not a certificate. Paste the PEM text, from BEGIN CERTIFICATE to END CERTIFICATE.",
    );
  });

  it("names the trust box for the trusted field", () => {
    expect(message(refusal(refused("INVALID", "trusted")))).toMatch(
      /^Tick the box that says: Whoever controls this provider/,
    );
  });

  it("explains IN_USE", () => {
    expect(message(refusal(refused("IN_USE")))).toBe(
      "People sign in through this provider, so its entity ID and sign-in URL cannot change.",
    );
  });

  it("says how many owners or administrators a removal would lock out", () => {
    const e = new ApiError(409, "ONLY_WAY_IN", "server's", {
      error: { code: "ONLY_WAY_IN", message: "server's", count: 2 },
    });
    expect(message(refusal(e))).toBe(
      '2 owners or administrators sign in only through this provider and would be locked out. Another owner must first change each of them to member: see "Removing a provider" in deploy/IDENTITY.md.',
    );
    const one = new ApiError(409, "ONLY_WAY_IN", "server's", {
      error: { code: "ONLY_WAY_IN", message: "server's", count: 1 },
    });
    expect(message(refusal(one))).toMatch(
      /^1 owner or administrator signs in /,
    );
  });

  it("keeps a field it has no sentence for, and leaves other errors alone", () => {
    expect(message(refusal(refused("INVALID", "label")))).toBe(
      "The provider's settings are not valid: check label.",
    );
    const other = new Error("network");
    expect(refusal(other)).toBe(other);
  });
});

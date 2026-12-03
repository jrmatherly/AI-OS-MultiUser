import { describe, expect, it } from "vitest";
import { continuesAuthorize, providerCallbackURL } from "./sign-in-flow";

const QUERY = "response_type=code&client_id=c&sig=s";
const DESKTOP = "client_id=electron&code_challenge=x&state=y";

describe("providerCallbackURL", () => {
  it("an app's authorize request comes back to this page with it", () => {
    expect(providerCallbackURL(null, QUERY)).toBe(`/sign-in?${QUERY}`);
  });

  it("a plain sign-in goes home, and the desktop app's to its approval page", () => {
    expect(providerCallbackURL(null, undefined)).toBe("/");
    expect(providerCallbackURL(DESKTOP, undefined)).toBe(
      `/desktop-approve?${DESKTOP}`,
    );
  });
});

describe("continuesAuthorize", () => {
  it("continues only an app's request, never the desktop app's", () => {
    expect(continuesAuthorize(null, QUERY)).toBe(true);
    expect(continuesAuthorize(null, undefined)).toBe(false);
    expect(continuesAuthorize(DESKTOP, QUERY)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { describeClient } from "./consent-details";

describe("describeClient", () => {
  it("names the document's host and a loopback return as local", () => {
    expect(
      describeClient(
        "https://claude.ai/oauth/claude-code-client-metadata",
        "http://localhost:51234/callback",
      ),
    ).toEqual({
      identifiesAs: "claude.ai",
      registered: false,
      returnsTo: "localhost",
      local: true,
    });
  });

  it("an https return to a web host is not local", () => {
    expect(
      describeClient(
        "https://chatgpt.com/x.json",
        "https://chatgpt.com/connector/oauth/abc",
      ).local,
    ).toBe(false);
  });

  it.each([
    "http://127.0.0.1:1/cb",
    "http://[::1]:1/cb",
    "http://127.0.0.2/cb",
    "https://localhost:1/cb",
    "com.example.app:/cb",
  ])("%s is local", (redirect) => {
    expect(describeClient("https://claude.ai/c.json", redirect).local).toBe(
      true,
    );
  });

  it("an app scheme names the scheme as an app on this computer", () => {
    const { returnsTo } = describeClient(
      "https://claude.ai/c.json",
      "com.example.app:/cb",
    );
    expect(returnsTo).toContain("com.example.app");
    expect(returnsTo).toContain("an app on this computer");
  });

  it("a client id that is not a URL is registered, and named by its id", () => {
    const d = describeClient("e2e-app", "http://127.0.0.1/callback");
    expect(d.registered).toBe(true);
    expect(d.identifiesAs).toBe("e2e-app");
  });
});

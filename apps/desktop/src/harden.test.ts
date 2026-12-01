import { describe, expect, it } from "vitest";
import { mayNavigate, mayOpenExternally } from "./harden.js";

describe("mayNavigate", () => {
  it("allows the window's own origin only", () => {
    expect(mayNavigate("app://aios/notes", "app://aios")).toBe(true);
    expect(mayNavigate("app://aios/", "app://aios/")).toBe(true);
    for (const url of [
      "app://shell/",
      "app://aios.evil/",
      "https://example.com/",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(mayNavigate(url, "app://aios"), url).toBe(false);
    }
  });
});

describe("mayOpenExternally", () => {
  const server = "https://notes.example.com";

  it("allows the server's https origin and this repository's releases", () => {
    expect(mayOpenExternally(`${server}/sign-in`, { server })).toBe(true);
    expect(
      mayOpenExternally(
        "https://github.com/jrmatherly/AI-OS-MultiUser/releases/tag/v1.0.0",
        {},
      ),
    ).toBe(true);
  });

  it("allows http on localhost, 127.0.0.1 or [::1] when that is the server", () => {
    expect(
      mayOpenExternally("http://[::1]:3000/x", { server: "http://[::1]:3000" }),
    ).toBe(true);
    expect(
      mayOpenExternally("http://localhost:3000/x", {
        server: "http://localhost:3000",
      }),
    ).toBe(true);
    expect(
      mayOpenExternally("http://127.0.0.1:3000/x", {
        server: "http://127.0.0.1:3000",
      }),
    ).toBe(true);
    expect(
      mayOpenExternally("http://notes.example.com/x", {
        server: "http://notes.example.com",
      }),
    ).toBe(false);
  });

  it("refuses everything else", () => {
    for (const url of [
      "https://evil.example.com/",
      "file:///x",
      "javascript:alert(1)",
      "aios:/auth/callback",
      "http://notes.example.com/sign-in",
      `${server}.evil.example/x`,
      `https://user@evil.example.com/${server}`,
      "https://github.com/jrmatherly/AI-OS-MultiUser/issues",
      "https://github.com/jrmatherly/AI-OS-MultiUser/releasesx",
      "https://github.com/other/repo/releases",
      "https://github.com/jrmatherly/AI-OS-MultiUser/releases/../../../other/repo",
    ]) {
      expect(mayOpenExternally(url, { server }), url).toBe(false);
    }
    expect(mayOpenExternally(`${server}/x`, {})).toBe(false);
  });
});

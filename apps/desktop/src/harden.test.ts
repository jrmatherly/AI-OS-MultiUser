import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";
import { mayNavigate, mayOpenExternally, menuTemplate } from "./harden.js";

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

describe("menuTemplate", () => {
  const roles = (items: MenuItemConstructorOptions[]): string[] =>
    items.flatMap((i) => [
      ...(i.role === undefined ? [] : [i.role]),
      ...(Array.isArray(i.submenu) ? roles(i.submenu) : []),
    ]);
  const settings = { label: "Settings…" };
  const vault = { label: "Vault…" };

  it("a packaged build has no reload and no developer tools", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const r = roles(menuTemplate(platform, true, settings, vault));
      for (const role of [
        "reload",
        "forceReload",
        "toggleDevTools",
        "viewMenu",
      ])
        expect(r, `${platform} ${role}`).not.toContain(role);
      expect(r).toContain("togglefullscreen");
      expect(r).toContain("zoomIn");
    }
  });

  it("an unpackaged build keeps the full View menu", () => {
    for (const platform of ["darwin", "win32"] as const)
      expect(roles(menuTemplate(platform, false, settings, vault))).toContain(
        "viewMenu",
      );
  });

  it("Settings… is in the app menu on macOS and in File elsewhere", () => {
    const [mac] = menuTemplate("darwin", true, settings, vault);
    const [win] = menuTemplate("win32", true, settings, vault);
    expect(mac?.role).toBe("appMenu");
    expect(mac?.submenu).toContain(settings);
    expect(win?.label).toBe("File");
    expect(win?.submenu).toContain(settings);
  });

  it("the update item sits above Settings… on both platforms, and is absent when not given", () => {
    const item = { label: "Update Available…" };
    const labels = (platform: NodeJS.Platform, withItem: boolean) =>
      (
        (menuTemplate(
          platform,
          true,
          settings,
          vault,
          withItem ? item : undefined,
        )[0]?.submenu ?? []) as MenuItemConstructorOptions[]
      )
        .map((i) => i.label)
        .filter((l) => l !== undefined);
    expect(labels("darwin", true)).toEqual([
      "Update Available…",
      "Settings…",
      "Vault…",
    ]);
    expect(labels("win32", true)).toEqual([
      "Update Available…",
      "Settings…",
      "Vault…",
    ]);
    expect(labels("darwin", false)).toEqual(["Settings…", "Vault…"]);
  });

  it("the menu has Vault under Settings", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const items = (menuTemplate(platform, true, settings, vault)[0]
        ?.submenu ?? []) as MenuItemConstructorOptions[];
      expect(items.indexOf(vault), platform).toBe(items.indexOf(settings) + 1);
    }
  });
});

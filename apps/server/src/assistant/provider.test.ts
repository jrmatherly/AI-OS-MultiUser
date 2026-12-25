import { inspect } from "node:util";
import {
  NetworkAccessPreset,
  NetworkEnforcementMode,
} from "@ai-openshell/sdk/raw";
import { describe, expect, it } from "vitest";
import { fakeProviders } from "../testing/providers.js";
import { deploymentId, meterProfile, registerProvider } from "./provider.js";

const CLAUDE =
  "/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe";
const p = {
  id: "aios-1",
  meterUrl: "https://aios.aios.svc.cluster.local:8788",
  meterKey: "meter-key",
};

function gateway() {
  const calls: { method: string; req: unknown }[] = [];
  let failing: { method: string; code: number } | undefined;
  const fake = fakeProviders((method, req, opts) => {
    calls.push({ method, req });
    // No call may wait for ever on a silent gateway.
    expect(opts).toEqual({ timeoutMs: 500 });
    if (failing?.method === method)
      throw Object.assign(new Error("refused"), { code: failing.code });
  });
  return {
    ...fake,
    calls,
    methods: () => calls.map((c) => c.method),
    fail: (method: string, code: number) => {
      failing = { method, code };
    },
  };
}

describe("registering the provider", () => {
  it("the first registration imports and creates", async () => {
    const g = gateway();
    await registerProvider(g.raw, p, 500);
    expect(g.methods()).toEqual(["importProviderProfiles", "createProvider"]);
    expect(g.profiles.get("aios-1")?.profile).toEqual(
      meterProfile("aios-1", p.meterUrl),
    );
    expect(g.providers.get("aios-1")).toEqual({
      metadata: { name: "aios-1" },
      type: "aios-1",
      profileWorkspace: "default",
      credentials: { ANTHROPIC_API_KEY: "meter-key" },
    });
    for (const { req } of g.calls)
      expect(req).toMatchObject({
        workspaceScope: { selection: { case: "workspace", value: "default" } },
      });
  });

  it("a second registration updates both with the version it read", async () => {
    const g = gateway();
    await registerProvider(g.raw, p, 500);
    // Once more, so that the version it must read is not the first.
    await registerProvider(g.raw, p, 500);
    g.calls.length = 0;
    const moved = { ...p, meterUrl: "https://new.example", meterKey: "new" };
    await registerProvider(g.raw, moved, 500);
    expect(g.methods()).toEqual([
      "importProviderProfiles",
      "getProviderProfile",
      "updateProviderProfiles",
      "createProvider",
      "updateProvider",
    ]);
    expect(g.profiles.get("aios-1")).toEqual({
      profile: meterProfile("aios-1", "https://new.example"),
      version: 3n,
    });
    expect(g.providers.get("aios-1")).toMatchObject({
      credentials: { ANTHROPIC_API_KEY: "new" },
    });
  });

  it("a profile the gateway calls invalid is an error, not a retry", async () => {
    const g = gateway();
    g.invalid.on = true;
    await expect(registerProvider(g.raw, p, 500)).rejects.toThrow();
    expect(g.methods()).toEqual([
      "importProviderProfiles",
      "getProviderProfile",
    ]);
  });

  it("an update the gateway calls invalid is an error, and no provider is written", async () => {
    const g = gateway();
    await registerProvider(g.raw, p, 500);
    g.calls.length = 0;
    g.invalid.on = true;
    await expect(registerProvider(g.raw, p, 500)).rejects.toThrow();
    expect(g.methods().at(-1)).toBe("updateProviderProfiles");
  });

  it("a create that fails for another reason is not followed by an update", async () => {
    const g = gateway();
    g.fail("createProvider", 7); // PermissionDenied
    await expect(registerProvider(g.raw, p, 500)).rejects.toThrow();
    expect(g.methods().at(-1)).toBe("createProvider");
  });
});

describe("a failed registration's error", () => {
  const failure = (g: ReturnType<typeof gateway>) =>
    registerProvider(g.raw, p, 500).then(
      () => "none",
      (e: Error) => e.message,
    );
  /** As the raw client throws it: `cause` is set when the error is its own, not the gateway's answer. */
  const thrown = (code: number, cause?: Error) =>
    Object.assign(new Error("bad key: meter-key", { cause }), { code });

  it.each([
    ["a refused profile", "importProviderProfiles", 7, "profile (gRPC 7)"],
    ["a refused provider", "createProvider", 7, "provider (gRPC 7)"],
    ["a gateway that is away", "importProviderProfiles", 14, "reach (gRPC 14)"],
    ["a silent gateway", "createProvider", 4, "reach (gRPC 4)"],
    ["a refused certificate", "importProviderProfiles", 1, "reach (gRPC 1)"],
  ])("names the step and the code: %s", async (_, method, code, message) => {
    const g = gateway();
    g.fail(method, code);
    expect(await failure(g)).toBe(message);
  });

  it("an error of the client's own is a failure to reach the gateway, whatever its code", async () => {
    const g = gateway();
    const raw = {
      ...g.raw,
      importProviderProfiles: () =>
        Promise.reject(thrown(13, new Error("self-signed certificate"))),
    };
    await expect(registerProvider(raw, p, 500)).rejects.toThrow(
      /^reach \(gRPC 13\)$/,
    );
  });

  it("holds the step alone when there is no code, and never the gateway's text", async () => {
    const g = gateway();
    await registerProvider(g.raw, p, 500);
    g.invalid.on = true;
    expect(await failure(g)).toBe("profile");
    const raw = {
      ...g.raw,
      importProviderProfiles: () => Promise.reject(thrown(7)),
    };
    const e = await registerProvider(raw, p, 500).catch((e: unknown) => e);
    expect(inspect(e, { depth: null })).not.toContain("meter-key");
  });
});

describe("the meter's profile", () => {
  const endpoint = (url: string) => meterProfile("aios-1", url).endpoints?.[0];

  it("an https meter with no port is 443, and http is 80", () => {
    expect(endpoint("https://meter.example")?.port).toBe(443);
    expect(endpoint("http://localhost")?.port).toBe(80);
    expect(endpoint("https://meter.example:8788")?.port).toBe(8788);
  });

  it("the endpoint is the meter's exact host, with rest, read-write and enforce, for the real claude path alone", () => {
    const profile = meterProfile("aios-1", p.meterUrl);
    expect(profile.endpoints).toEqual([
      {
        host: "aios.aios.svc.cluster.local",
        port: 8788,
        protocol: "rest",
        access: NetworkAccessPreset.READ_WRITE,
        enforcement: NetworkEnforcementMode.ENFORCE,
      },
    ]);
    expect(profile.binaries).toEqual([{ path: CLAUDE }]);
  });
});

it("two deployments get different names", () => {
  const id = deploymentId("https://a.example");
  expect(id).toMatch(/^[0-9a-f]{14}$/);
  expect(deploymentId("https://a.example")).toBe(id);
  expect(deploymentId("https://b.example")).not.toBe(id);
});

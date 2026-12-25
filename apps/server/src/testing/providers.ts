import type { ProviderApi } from "../assistant/provider.js";

/** An error as the raw client throws it: `code` is the gRPC status. */
const refusal = (code: number) => Object.assign(new Error("refused"), { code });
const NOT_FOUND = 5;
const ALREADY_EXISTS = 6;
const ABORTED = 10;

/**
 * A gateway's profiles and providers, with the versions it checks. `onCall`
 * sees each call first, and a throw from it is the call's answer.
 */
export function fakeProviders(
  onCall: (method: string, req: unknown, opts: unknown) => void,
) {
  const profiles = new Map<string, { profile: unknown; version: bigint }>();
  const providers = new Map<string, unknown>();
  /** Set, the gateway calls every profile invalid. */
  const invalid = { on: false };
  type Item = { profile: { id: string } };
  type Provider = { provider: { metadata: { name: string } } };
  const raw = {
    async importProviderProfiles(req: { profiles: [Item] }, opts: unknown) {
      onCall("importProviderProfiles", req, opts);
      const { profile } = req.profiles[0];
      if (invalid.on || profiles.has(profile.id)) return { imported: false };
      profiles.set(profile.id, { profile, version: 1n });
      return { imported: true };
    },
    async getProviderProfile(req: { id: string }, opts: unknown) {
      onCall("getProviderProfile", req, opts);
      const found = profiles.get(req.id);
      if (found === undefined) throw refusal(NOT_FOUND);
      return { profile: { resourceVersion: found.version } };
    },
    async updateProviderProfiles(
      req: { id: string; profile: Item; expectedResourceVersion: bigint },
      opts: unknown,
    ) {
      onCall("updateProviderProfiles", req, opts);
      if (invalid.on || !req.expectedResourceVersion) return { updated: false };
      const version = profiles.get(req.id)?.version;
      if (version !== req.expectedResourceVersion) throw refusal(ABORTED);
      profiles.set(req.id, {
        profile: req.profile.profile,
        version: version + 1n,
      });
      return { updated: true };
    },
    async createProvider(req: Provider, opts: unknown) {
      onCall("createProvider", req, opts);
      const { name } = req.provider.metadata;
      if (providers.has(name)) throw refusal(ALREADY_EXISTS);
      providers.set(name, req.provider);
      return {};
    },
    async updateProvider(req: Provider, opts: unknown) {
      onCall("updateProvider", req, opts);
      const { name } = req.provider.metadata;
      if (!providers.has(name)) throw refusal(NOT_FOUND);
      providers.set(name, req.provider);
      return {};
    },
  };
  return {
    raw: raw as unknown as ProviderApi,
    profiles,
    providers,
    invalid,
  };
}

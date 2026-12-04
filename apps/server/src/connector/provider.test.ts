import { type Db, sql, withSystem, withUser } from "@aios/core";
import { forEachEngine } from "@aios/core/testing";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { expect, it } from "vitest";
import { createAuth } from "../auth/auth.js";
import {
  authMigrationsFor,
  authStatements,
  migrateAll,
} from "../migrate-all.js";
import { forEachServerEngine, schemaConfig } from "../testing/kit.js";
import { RESERVED_SCOPE, SCOPES } from "./resource.js";

const PROVIDER_TABLES = [
  'auth."oauthClient"',
  'auth."oauthRefreshToken"',
  'auth."oauthAccessToken"',
  'auth."oauthConsent"',
  'auth."oauthResource"',
  'auth."oauthClientResource"',
  'auth."oauthClientAssertion"',
  "auth.jwks",
];

const PHASE_2_PLUGINS = new Set(["jwt", "oauth-provider", "cimd"]);

/** The auth instance with the phase 2 plugins taken out: phase 1's schema. */
function phase1Auth(db: Db) {
  const { options } = createAuth({
    config: schemaConfig,
    db,
    keyBus: { dropSession() {}, dropUser() {} },
    audit: async () => {},
    onAccessChange: () => {},
  });
  return betterAuth({
    ...options,
    plugins: options.plugins.filter((p) => !PHASE_2_PLUGINS.has(p.id)),
  });
}

async function missingTables(db: Db): Promise<string[]> {
  const missing: string[] = [];
  for (const table of PROVIDER_TABLES) {
    const r = await withSystem(db, (trx) =>
      sql<{
        found: boolean;
      }>`select to_regclass(${table}) is not null as found`.execute(trx),
    );
    if (r.rows[0]?.found !== true) missing.push(table);
  }
  return missing;
}

forEachEngine(
  "the auth migrations run on a fresh database",
  (ctx) => {
    it("creates the provider's tables, and a second run changes nothing", async () => {
      await expect(migrateAll(ctx.config)).resolves.toBeUndefined();
      expect(await missingTables(ctx.db)).toEqual([]);
    });
  },
  { authMigrations: authMigrationsFor(schemaConfig) },
);

forEachEngine(
  "the auth migrations run on a database that already holds phase 1 data",
  (ctx) => {
    it("adds the provider's tables and keeps the user", async () => {
      expect(await missingTables(ctx.db)).toEqual(PROVIDER_TABLES);
      const { user } = await phase1Auth(ctx.db).api.createUser({
        body: {
          email: "before@example.com",
          password: "before-secret-1",
          name: "before",
        },
      });

      await expect(migrateAll(ctx.config)).resolves.toBeUndefined();

      expect(await missingTables(ctx.db)).toEqual([]);
      const adapter = (await phase1Auth(ctx.db).$context).adapter;
      const found = await adapter.findOne<{ email: string }>({
        model: "user",
        where: [{ field: "id", value: user.id }],
      });
      expect(found?.email).toBe("before@example.com");
    });
  },
  {
    authMigrations: async (db) => {
      const { compileMigrations } = await getMigrations(phase1Auth(db).options);
      return authStatements(await compileMigrations());
    },
  },
);

forEachServerEngine("the OAuth provider", (kit) => {
  it("aios_app cannot read grants", async () => {
    const { db } = kit().deps;
    await expect(
      withUser(db, kit().users.alice.id, (trx) =>
        sql`select * from auth."oauthRefreshToken"`.execute(trx),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("discovery advertises metadata documents", async () => {
    const { auth, deps } = kit();
    const r = await auth.handler(
      new Request(
        `${deps.config.publicUrl}/.well-known/oauth-authorization-server/api/auth`,
      ),
    );
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, unknown>;
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(body.token_endpoint_auth_methods_supported).toContain("none");
    expect(body).not.toHaveProperty("registration_endpoint");
    expect(body.scopes_supported).toEqual([...SCOPES]);
    expect(body.scopes_supported).not.toContain(RESERVED_SCOPE);
  });

  it("the session token route is gone", async () => {
    const { auth, deps } = kit();
    const r = await auth.handler(
      new Request(`${deps.config.publicUrl}/api/auth/token`, {
        headers: kit().users.alice.headers,
      }),
    );
    expect(r.status).toBe(404);
  });
});

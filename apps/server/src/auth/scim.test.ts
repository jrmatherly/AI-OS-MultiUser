import type { Db, SamlProvider } from "@aios/core";
import { sql, withSystem, withUser } from "@aios/core";
import { forEachEngine, TEST_CERTIFICATE } from "@aios/core/testing";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { expect, it } from "vitest";
import { authStatements, migrateAll } from "../migrate-all.js";
import {
  countUsersWithEmail,
  forEachServerEngine,
  type Kit,
  schemaConfig,
} from "../testing/kit.js";
import { createAuth } from "./auth.js";

// 150 requests in a row outlast the default 5 seconds on PostgreSQL under the whole suite.
const LONG = 60_000;

const TOKENS = ["1".repeat(64), "2".repeat(64)];
const WRONG = "9".repeat(64);

const idp: SamlProvider = {
  id: "idp",
  label: "idp",
  domains: ["example.com"],
  join: "auto",
  defaultRole: "member",
  trusted: true,
  entityId: "https://idp.example.com/entity",
  ssoUrl: "https://idp.example.com/sso",
  certificates: [TEST_CERTIFICATE],
  emailAttribute: "email",
  nameAttribute: "displayName",
};

let addressSeq = 0;
const newAddress = () => {
  addressSeq += 1;
  return `198.51.100.${addressSeq}`;
};

/** Through the app as a directory sends it: no Origin, no cookie. */
async function scimRequest(
  kit: Kit,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; address?: string } = {},
): Promise<Response> {
  const headers = new Headers({ "x-real-ip": opts.address ?? newAddress() });
  if (opts.token !== undefined) {
    headers.set("authorization", `Bearer ${opts.token}`);
  }
  if (opts.body !== undefined) {
    headers.set("content-type", "application/scim+json");
  }
  return kit.app.request(
    `${kit.deps.config.publicUrl}/api/auth/scim/v2${path}`,
    {
      method,
      headers,
      ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    },
  );
}

let userSeq = 0;
const scimUser = () => {
  userSeq += 1;
  const email = `pushed-${userSeq}@example.com`;
  return {
    email,
    body: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: email,
      externalId: `ext-${userSeq}`,
      emails: [{ value: email, primary: true }],
      active: true,
    },
  };
};

forEachServerEngine(
  "the SCIM endpoint",
  (get) => {
    it("without a token the list is refused", async () => {
      const r = await scimRequest(get(), "GET", "/Users");
      expect(r.status).toBe(401);
    });

    it("a wrong token is refused", async () => {
      const r = await scimRequest(get(), "GET", "/Users", { token: WRONG });
      expect(r.status).toBe(401);
    });

    it("a refused token is logged without the token", async () => {
      const kit = get();
      await scimRequest(kit, "GET", "/Users", { token: WRONG });
      const text = kit.log.text();
      expect(text).toContain("refused for its token");
      expect(text).not.toContain(WRONG);
    });

    it("each configured token lists users", async () => {
      for (const token of TOKENS) {
        const r = await scimRequest(get(), "GET", "/Users", { token });
        expect(r.status).toBe(200);
        expect(
          ((await r.json()) as { totalResults: number }).totalResults,
        ).toBe(0);
      }
    });

    it("a create through the app makes a user", async () => {
      const kit = get();
      const { email, body } = scimUser();
      const r = await scimRequest(kit, "POST", "/Users", {
        token: TOKENS[0],
        body,
      });
      expect(r.status).toBe(201);
      expect(await countUsersWithEmail(kit, email)).toBe(1);
    });

    it("the token cannot write groups and can list them", async () => {
      const kit = get();
      const write = await scimRequest(kit, "POST", "/Groups", {
        token: TOKENS[1],
        body: {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
          displayName: "Engineering",
        },
      });
      expect(write.status).toBe(403);
      const list = await scimRequest(kit, "GET", "/Groups", {
        token: TOKENS[1],
      });
      expect(list.status).toBe(200);
    });

    it("discovery answers without a token", async () => {
      const r = await scimRequest(get(), "GET", "/ServiceProviderConfig");
      expect(r.status).toBe(200);
    });

    it(
      "150 creates in a row from one address are not rate limited",
      async () => {
        const kit = get();
        const address = newAddress();
        const statuses: number[] = [];
        for (let i = 0; i < 150; i++) {
          const r = await scimRequest(kit, "POST", "/Users", {
            token: TOKENS[0],
            body: scimUser().body,
            address,
          });
          statuses.push(r.status);
        }
        expect(statuses).not.toContain(429);
      },
      LONG,
    );

    it(
      "150 reads of one person from one address are not rate limited",
      async () => {
        const kit = get();
        const made = await scimRequest(kit, "POST", "/Users", {
          token: TOKENS[0],
          body: scimUser().body,
        });
        const { id } = (await made.json()) as { id: string };
        const address = newAddress();
        const statuses: number[] = [];
        for (let i = 0; i < 150; i++) {
          const r = await scimRequest(kit, "GET", `/Users/${id}`, {
            token: TOKENS[0],
            address,
          });
          statuses.push(r.status);
        }
        expect(statuses).not.toContain(429);
        expect(statuses[0]).toBe(200);
      },
      LONG,
    );

    it("no token reaches the log", async () => {
      const kit = get();
      for (const token of TOKENS) {
        await scimRequest(kit, "GET", "/Users", { token });
        await scimRequest(kit, "POST", "/Users", {
          token,
          body: scimUser().body,
        });
      }
      const text = kit.log.text();
      for (const token of TOKENS) expect(text).not.toContain(token);
    });
  },
  {
    config: {
      samlProviders: [idp],
      scim: { tokens: TOKENS, providerId: "idp" },
    },
  },
);

forEachServerEngine("the SCIM endpoint with SCIM off", (get) => {
  it("with SCIM off every SCIM path answers 404", async () => {
    const kit = get();
    for (const [method, path, body] of [
      ["GET", "/ServiceProviderConfig", undefined],
      ["GET", "/Users", undefined],
      ["POST", "/Users", scimUser().body],
    ] as const) {
      const r = await scimRequest(kit, method, path, {
        token: TOKENS[0],
        body,
      });
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({
        error: { code: "NOT_FOUND", message: "Not found" },
      });
    }
  });
});

const SCIM_TABLES = [
  "scimConnectionBinding",
  "scimIdentityTombstone",
  "scimSubject",
  "scimUser",
  "scimProjectionGrant",
  "scimGroup",
  "scimGroupMember",
];

/** The auth instance with the SCIM plugin taken out: phase 3's schema. */
function phase3Auth(db: Db) {
  const { options } = createAuth({
    config: schemaConfig,
    db,
    keyBus: { dropSession() {}, dropUser() {} },
    audit: async () => {},
  });
  // cimd registered itself with the provider when the first instance was
  // built, and a second build would register it again. It owns no table.
  return betterAuth({
    ...options,
    plugins: options.plugins.filter((p) => p.id !== "scim" && p.id !== "cimd"),
  });
}

async function missingTables(db: Db): Promise<string[]> {
  const missing: string[] = [];
  for (const table of SCIM_TABLES) {
    const r = await withSystem(db, (trx) =>
      sql<{
        found: boolean;
      }>`select to_regclass(${`auth."${table}"`}) is not null as found`.execute(
        trx,
      ),
    );
    if (r.rows[0]?.found !== true) missing.push(table);
  }
  return missing;
}

forEachEngine(
  "the auth migrations run on a database that already holds phase 3 data",
  (ctx) => {
    it("adds the SCIM tables and keeps the user", async () => {
      expect(await missingTables(ctx.db)).toEqual(SCIM_TABLES);
      const { user } = await phase3Auth(ctx.db).api.createUser({
        body: {
          email: "before@example.com",
          password: "before-secret-1",
          name: "before",
        },
      });

      await expect(migrateAll(ctx.config)).resolves.toBeUndefined();

      expect(await missingTables(ctx.db)).toEqual([]);
      const adapter = (await phase3Auth(ctx.db).$context).adapter;
      const found = await adapter.findOne<{ email: string }>({
        model: "user",
        where: [{ field: "id", value: user.id }],
      });
      expect(found?.email).toBe("before@example.com");
    });
  },
  {
    authMigrations: async (db) => {
      const { compileMigrations } = await getMigrations(phase3Auth(db).options);
      return authStatements(await compileMigrations());
    },
  },
);

forEachServerEngine("the SCIM tables", (get) => {
  it("aios_app cannot read SCIM rows", async () => {
    const kit = get();
    await expect(
      withUser(kit.deps.db, kit.users.alice.id, (trx) =>
        sql`select * from auth."scimUser"`.execute(trx),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

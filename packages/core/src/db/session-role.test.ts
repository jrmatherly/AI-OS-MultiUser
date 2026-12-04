import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../config/config.js";
import { stubAuthTables } from "../testing/index.js";
import { type Db, openDatabase } from "./connect.js";
import { migrate } from "./migrate.js";
import { asBareApp, asOwner, sql } from "./tx.js";

// PGlite only: PostgreSQL's pools already connect as the roles.
describe("the PGlite session role", () => {
  let dir: string;
  let config: Config;
  let db: Db;
  const opts = { authMigrations: stubAuthTables };
  const currentUser = async () =>
    (await asBareApp(db, sql<{ u: string }>`select current_user as u`)).rows[0]
      ?.u;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "aios-session-role-"));
    config = {
      publicUrl: "http://localhost:8787",
      engine: "pglite",
      pgliteDir: dir,
      authSecrets: "1:test-only-secret-not-for-deployment-0123456789",
      passwordLogin: true,
      oidcProviders: [],
      samlProviders: [],
      personalKeyPepper: Buffer.alloc(32),
      personalIdleSeconds: 900,
      clientIpHeader: "x-real-ip",
      clientIpTrustedProxies: [],
      oauthClientHosts: [],
      oauthClients: [],
      desktopSignIn: true,
      passkeys: false,
      vault: true,
      recovery: { mode: "codes", modeSet: false, threshold: 2, custodians: [] },
      connectTimeoutMs: 10_000,
    };
    // Opened first, so migrate shares this instance.
    db = await openDatabase(config);
    await migrate(config, opts);
  });

  afterAll(async () => {
    await db?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("after migrate the session is aios_embedded", async () => {
    expect(await currentUser()).toBe("aios_embedded");
  });

  it("the role is not a superuser, has no BYPASSRLS, and is a member of exactly aios_app and aios_auth", async () => {
    const r = await asOwner(
      db,
      sql`
        select r.rolsuper, r.rolbypassrls,
          array(select g.rolname::text from pg_auth_members a
                join pg_roles g on g.oid = a.roleid
                where a.member = r.oid order by 1) as member_of
        from pg_roles r where r.rolname = 'aios_embedded'`,
    );
    expect(r.rows).toEqual([
      {
        rolsuper: false,
        rolbypassrls: false,
        member_of: ["aios_app", "aios_auth"],
      },
    ]);
  });

  it("migrate runs a second time on a restricted database", async () => {
    await expect(migrate(config, opts)).resolves.toBeUndefined();
    expect(await currentUser()).toBe("aios_embedded");
  });

  it("a reopened folder starts restricted", async () => {
    await db.close();
    db = await openDatabase(config);
    expect(await currentUser()).toBe("aios_embedded");
  });

  it("asOwner still works", async () => {
    const r = await asOwner(db, sql<{ u: string }>`select current_user as u`);
    expect(r.rows).toEqual([{ u: "aios_owner" }]);
  });
});
